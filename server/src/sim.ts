// 对局模拟 — 服务器权威 (对齐客户端 main.ts 的逻辑编排)
// 复用共享内核 Hero / SkillExecutor / Match / MapDef，保证单机与在线规则一致 (ADR-0001)
// 纯逻辑: 无渲染、无音效、无 DOM

import { Hero } from '../../src/core/Hero';
import { SkillExecutor } from '../../src/core/Skills';
import type { SkillContext, SkillEffectData } from '../../src/core/Skills';
import { Match } from '../../src/core/Match';
import { createStandardMap } from '../../src/core/MapDef';
import { HEROES } from '../../src/config/heroes';
import type { HeroId } from '../../src/core/types';
import type { NetInput } from '../../src/net/protocol';

/** 入场冻结时长 (秒) — 与客户端入场动画对齐 */
const INTRO_END = 3.1;
/** 先击杀 N 次获胜 */
const KILL_TO_WIN = 3;

export interface KillInfo {
  killerSide: 'blue' | 'red';
  killerName: string;
  victimName: string;
}

/** 权威对局模拟器: 每 tick 用双方最新输入推进 */
export class MatchSim {
  readonly blue: Hero;
  readonly red: Hero;
  readonly match = new Match(KILL_TO_WIN);

  private blueUltHeld = false;
  private redUltHeld = false;
  private introTimer = 0;
  private hitStop = 0;
  private readonly map = createStandardMap();

  /** 本 tick 产生的技能特效 (由 room 广播给客户端) */
  readonly effects: SkillEffectData[] = [];

  constructor(heroBlue: HeroId, heroRed: HeroId) {
    this.blue = new Hero(HEROES[heroBlue], 'blue', this.map.blueSpawn);
    this.red = new Hero(HEROES[heroRed], 'red', this.map.redSpawn);

    // 普攻目标互指
    this.blue.attackTarget = { pos: this.red.pos, takeDamage: (dmg: number) => this.red.takeDamage(dmg) };
    this.red.attackTarget = { pos: this.blue.pos, takeDamage: (dmg: number) => this.blue.takeDamage(dmg) };

    // 命中顿帧 (打击感, 对齐客户端 main.ts: 重击更长): 冻结推进, 客户端随快照静止
    const onDamaged = (dmg: number): void => {
      const big = dmg >= 70;
      this.hitStop = Math.max(this.hitStop, big ? 0.06 : 0.035);
    };
    this.blue.onDamaged = onDamaged;
    this.red.onDamaged = onDamaged;
  }

  /** 是否已产生胜者 */
  get done(): boolean { return this.match.winner !== null; }
  get winner(): 'blue' | 'red' | null {
    if (this.match.winner === 'player') return 'blue';
    if (this.match.winner === 'enemy') return 'red';
    return null;
  }

  /** 推进一个固定步长 (dt 秒) */
  step(dt: number, inputBlue: NetInput, inputRed: NetInput): KillInfo | null {
    // 命中顿帧: 冻结模拟推进 (打击感), 输入暂缓; 客户端随快照静止, 特效继续渲染
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      this.effects.length = 0;
      return null;
    }

    // 入场冻结: 双方冲刺进场阶段不推进战斗 (客户端同步播放入场动画)
    this.introTimer += dt;
    this.effects.length = 0;
    if (this.introTimer < INTRO_END) return null;

    let kill: KillInfo | null = null;

    // 大招方向型边沿处理 + 技能释放 (对齐 main.ts)
    this.castBlue(inputBlue);
    this.castRed(inputRed);

    // 英雄推进
    this.blue.tick(dt, inputBlue);
    this.red.tick(dt, inputRed);

    // 被动/持续效果 (灼烧/治疗/燃血)
    SkillExecutor.tickPassives(this.blue, dt);
    SkillExecutor.tickPassives(this.red, dt);

    // 边界限制
    for (const hero of [this.blue, this.red]) {
      hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
      hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
    }

    // 死亡复活
    if (this.blue.state === 'dead' && this.blue.respawnTimer <= 0) this.blue.respawn(this.map.blueSpawn);
    if (this.red.state === 'dead' && this.red.respawnTimer <= 0) this.red.respawn(this.map.redSpawn);

    // 击杀检测
    if (!this.match.winner) {
      this.match.tick(this.blue, this.red, (e: { killer: 'player' | 'enemy'; killerHero: Hero; victim: Hero }) => {
        kill = {
          killerSide: e.killer === 'player' ? 'blue' : 'red',
          killerName: e.killerHero.def.name,
          victimName: e.victim.def.name,
        };
      });
    }

    return kill;
  }

  /** 蓝色方 (玩家A) 大招/技能 */
  private castBlue(input: NetInput): void {
    const ctx: SkillContext = { caster: this.blue, target: this.red, emitEffect: (e) => this.effects.push(e) };
    if (input.skill1) SkillExecutor.cast(0, ctx);
    if (input.skill2) SkillExecutor.cast(1, ctx);
    this.handleUlt(this.blue, input, ctx, () => (this.blueUltHeld = input.skillUlt), () => this.blueUltHeld);
  }

  /** 红色方 (玩家B) 大招/技能 */
  private castRed(input: NetInput): void {
    const ctx: SkillContext = { caster: this.red, target: this.blue, emitEffect: (e) => this.effects.push(e) };
    if (input.skill1) SkillExecutor.cast(0, ctx);
    if (input.skill2) SkillExecutor.cast(1, ctx);
    this.handleUlt(this.red, input, ctx, () => (this.redUltHeld = input.skillUlt), () => this.redUltHeld);
  }

  /** 大招: 方向型=按住瞄准松开释放(用该 tick 的 ultDir); 非方向型=按下即释放 (对齐 main.ts) */
  private handleUlt(
    hero: Hero,
    input: NetInput,
    ctx: SkillContext,
    setHeld: () => void,
    held: () => boolean,
  ): void {
    const ultDef = hero.def.skills[2];
    if (ultDef?.directional) {
      hero.aimingUlt = input.skillUlt;
      if (held() && !input.skillUlt) {
        SkillExecutor.cast(2, ctx, input.ultDir ?? undefined);
      }
      setHeld();
    } else if (input.skillUlt) {
      SkillExecutor.cast(2, ctx);
    }
  }
}
