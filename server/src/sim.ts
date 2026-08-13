// 对局模拟 — 服务器权威 (TS 实现, 单机/在线共用核心)
// 1v1: MatchSim (复用客户端 main.ts 逻辑编排)
// 2v2: TeamSim (共享核心 src/core/TeamSim.ts, 工单-战役模式核心-AI3-20260810 上提)
// 复用共享内核 Hero / SkillExecutor / Match / MapDef / PickupManager (ADR-0001)
// 纯逻辑: 无渲染、无 DOM; 事件统一输出 NetEvent (随 state 广播)

import { Hero, type DamageKind } from '../../src/core/Hero';
import { SkillExecutor } from '../../src/core/Skills';
import type { SkillContext } from '../../src/core/Skills';
import { Match } from '../../src/core/Match';
import { createStandardMap, createRingArenaMap, createEpochRiftMap, clampRingPosition, clampObstacles, segmentBlockedByObstacle } from '../../src/core/MapDef';
import type { MapId, MapDef } from '../../src/core/MapDef';
import { PickupManager } from '../../src/core/Pickups';
import { HEROES } from '../../src/config/heroes';
import type { HeroId } from '../../src/core/types';
import type { NetEvent } from '../../src/net/protocol';
// 2v2 共享核心 (上提): TeamSim/TeamMatch/heroSnapshot/事件辅助/输入类型
import { pushPickupEvents, pushSkillEvent, INTRO_END } from '../../src/core/TeamSim';
import type { NetInput } from '../../src/core/TeamSim';
import { SummonManager, type SummonCreateOpts } from '../../src/core/Summons';

// re-export 共享 2v2 核心 — room.ts 等服务器模块继续从 './sim' 引入 (行为零变化)
export { TeamSim, TeamMatch, emptyInput, heroSnapshot, INTRO_END, type NetInput, type TeamKill } from '../../src/core/TeamSim';

/** 权威 1v1 对局模拟器: 每 tick 用双方最新输入推进 (对齐客户端 main.ts 逻辑编排) */
export class MatchSim {
  readonly blue: Hero;
  readonly red: Hero;
  readonly match = new Match(3); // 1v1: 先 3 杀获胜
  /** 本 tick 产生的协议事件 (由 room 随快照广播) */
  readonly events: NetEvent[] = [];
  /** 召唤物 (刘泽中幻术 v0.95.0: 分身/假身; 事件写入 events) */
  readonly summons = new SummonManager<NetEvent>(this.events);

  private blueUltHeld = false;
  private redUltHeld = false;
  private introTimer = 0;
  private hitStop = 0;
  private readonly map: MapDef;
  private readonly pickups: PickupManager;
  /** 断线宽限冻结剩余 (秒): >0 时 step 冻结, 时间/战斗/击杀全部暂停 */
  private graceRemaining = 0;

  constructor(heroBlue: HeroId, heroRed: HeroId, mapId: MapId = 'standard') {
    this.map = mapId === 'ring' ? createRingArenaMap() : mapId === 'epoch' ? createEpochRiftMap() : createStandardMap();
    this.blue = new Hero(HEROES[heroBlue], 'blue', this.map.blueSpawn);
    this.red = new Hero(HEROES[heroRed], 'red', this.map.redSpawn);

    // v0.75.0 掩体 LOS: 普攻被掩体截断则命中失败 (双端同逻辑)
    const los = (ax: number, ay: number, bx: number, by: number): boolean =>
      segmentBlockedByObstacle(this.map, ax, ay, bx, by);
    this.blue.losBlocked = los;
    this.red.losBlocked = los;

    // 普攻目标互指
    this.blue.attackTarget = { pos: this.red.pos, takeDamage: (dmg: number) => this.red.takeDamage(dmg) };
    this.red.attackTarget = { pos: this.blue.pos, takeDamage: (dmg: number) => this.blue.takeDamage(dmg) };

    // 命中顿帧 (打击感, 对齐客户端 main.ts: 重击更长): 冻结推进, 客户端随快照静止
    // 只有瞬发 (hit) 触发顿帧; 灼烧数字 (dot)/静默 (silent) 不触发
    const onDamaged = (hero: Hero, team: 'blue' | 'red') => (dmg: number, kind: DamageKind): void => {
      if (kind === 'hit') {
        const big = dmg >= 70;
        this.hitStop = Math.max(this.hitStop, big ? 0.06 : 0.035);
      }
      // hit/dot 都广播伤害飘字 (hit 完整反馈, dot 仅数字)
      if (kind === 'hit' || kind === 'dot') {
        this.events.push({ type: 'popup', pos: { x: hero.pos.x, y: hero.pos.y }, dmg, kind, heal: false, team });
      }
    };
    this.blue.onDamaged = onDamaged(this.blue, 'blue');
    this.red.onDamaged = onDamaged(this.red, 'red');
    // 普攻命中 → attack 事件 (蓝方视角 side)
    this.blue.onAttack = (empowered) => this.events.push({ type: 'attack', side: 'player', empowered: !!empowered });
    this.red.onAttack = (empowered) => this.events.push({ type: 'attack', side: 'enemy', empowered: !!empowered });

    // 召唤物受击顿帧 (打击感补齐, 对齐 TeamSim 同规则): 仅 hit 触发, dot/silent 不触发
    this.summons.onSummonHit = (dmg, kind) => {
      if (kind === 'hit') {
        this.hitStop = Math.max(this.hitStop, dmg >= 70 ? 0.06 : 0.035);
      }
    };

    this.pickups = new PickupManager(this.map);
  }

  /** 是否已产生胜者 */
  get done(): boolean { return this.match.winner !== null; }
  /** 队伍视角胜者 (room 按玩家视角转换) */
  get winner(): 'blue' | 'red' | 'draw' | null {
    if (this.match.winner === 'player') return 'blue';
    if (this.match.winner === 'enemy') return 'red';
    if (this.match.winner === 'draw') return 'draw';
    return null;
  }
  get timeLeft(): number { return this.match.remainingTime; }
  /** 当前血包列表 (供快照广播) */
  get pickupList(): { pos: { x: number; y: number }; isSuper: boolean }[] {
    return this.pickups.pickups.filter((p) => !p.consumed).map((p) => ({ pos: { x: p.pos.x, y: p.pos.y }, isSuper: !!p.isSuper }));
  }

  /** 断线宽限冻结: seconds>0 冻结, 0 解冻 */
  setGrace(seconds: number): void { this.graceRemaining = seconds; }
  get inGrace(): boolean { return this.graceRemaining > 0; }

  /** 推进一个固定步长 (dt 秒); 事件写入 this.events */
  step(dt: number, inputBlue: NetInput, inputRed: NetInput): void {
    this.events.length = 0;
    // 断线宽限冻结: 不推进模拟/不累加时间/不判击杀, 事件清空不广播
    if (this.graceRemaining > 0) return;
    // 命中顿帧: 冻结模拟推进 (打击感), 输入暂缓
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      return;
    }
    // 攻击目标选择 (刘泽中幻术: 召唤物进候选 — 假身可骗掉对方普攻)
    const blueCands: Hero[] = [this.red, ...this.summons.byTeam('red').map((s) => s.hero)];
    const redCands: Hero[] = [this.blue, ...this.summons.byTeam('blue').map((s) => s.hero)];
    this.blue.attackTarget = this.nearestTarget(blueCands, this.blue);
    this.red.attackTarget = this.nearestTarget(redCands, this.red);
    // 被动幻心 (刘泽中): 召唤物在场本体伤害 +12%
    this.blue._summonBonus = this.summons.hasActive(this.blue) ? 0.12 : 0;
    this.red._summonBonus = this.summons.hasActive(this.red) ? 0.12 : 0;
    // 入场冻结: 双方冲刺进场阶段不推进战斗 (客户端同步播放入场动画)
    this.introTimer += dt;
    if (this.introTimer < INTRO_END) return;

    // 技能释放 (大招方向型=按住瞄准松开释放, 无方向 — 武小钧大招已自动锁敌)
    this.castBlue(inputBlue);
    this.castRed(inputRed);

    // 英雄推进
    this.blue.tick(dt, inputBlue);
    this.red.tick(dt, inputRed);

    // 被动/持续效果 (灼烧/治疗/噬血)
    SkillExecutor.tickPassives(this.blue, dt);
    SkillExecutor.tickPassives(this.red, dt);
    // 召唤物推进 (分身追击攻击 / 假身站桩 / 生命倒计时 / 受击计数)
    this.summons.tick(dt);
    for (const s of this.summons.list) this.clampHero(s.hero);

    // 边界限制 + 环形地图地形碰撞
    this.clampHero(this.blue);
    this.clampHero(this.red);

    // 死亡复活
    if (this.blue.state === 'dead' && this.blue.respawnTimer <= 0) this.blue.respawn(this.map.blueSpawn);
    if (this.red.state === 'dead' && this.red.respawnTimer <= 0) this.red.respawn(this.map.redSpawn);

    // 血包系统: 刷新 + 拾取检测
    this.pickups.tick([this.blue, this.red], (_hero, eff) => pushPickupEvents(this.events, eff), dt);

    // 击杀检测
    if (!this.match.winner) {
      this.match.tick(this.blue, this.red, (e) => {
        this.events.push({ type: 'kill', killerSide: e.killer, killerName: e.killerHero.def.name, victimName: e.victim.def.name });
      }, dt);
    }
  }

  /** 蓝色方 (玩家A) 大招/技能 */
  private castBlue(input: NetInput): void {
    const ctx: SkillContext = { caster: this.blue, target: this.red, escapeDir: { x: input.moveX, y: input.moveY }, emitEffect: (e) => pushSkillEvent(this.events, e), emitSummon: (o: SummonCreateOpts) => this.summons.create(this.blue, o) };
    if (input.skill1) SkillExecutor.cast(0, ctx);
    if (input.skill2) SkillExecutor.cast(1, ctx);
    this.handleUlt(this.blue, input, ctx, () => (this.blueUltHeld = input.skillUlt), () => this.blueUltHeld);
  }

  /** 红色方 (玩家B) 大招/技能 */
  private castRed(input: NetInput): void {
    const ctx: SkillContext = { caster: this.red, target: this.blue, escapeDir: { x: input.moveX, y: input.moveY }, emitEffect: (e) => pushSkillEvent(this.events, e), emitSummon: (o: SummonCreateOpts) => this.summons.create(this.red, o) };
    if (input.skill1) SkillExecutor.cast(0, ctx);
    if (input.skill2) SkillExecutor.cast(1, ctx);
    this.handleUlt(this.red, input, ctx, () => (this.redUltHeld = input.skillUlt), () => this.redUltHeld);
  }

  /** 大招: 方向型=按住瞄准松开释放 (武小钧大招已自动锁敌, 无方向); 非方向型=按下即释放 */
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
        SkillExecutor.cast(2, ctx);
      }
      setHeld();
    } else if (input.skillUlt) {
      SkillExecutor.cast(2, ctx);
    }
  }

  /** 候选里最近的存活目标 (刘泽中幻术: 假身/分身可被锁定) */
  private nearestTarget(cands: Hero[], me: Hero): { pos: { x: number; y: number }; takeDamage: (dmg: number) => void } | null {
    let best: Hero | null = null;
    let bestD = Infinity;
    for (const c of cands) {
      if (c.state !== 'alive') continue;
      const d = Math.hypot(c.pos.x - me.pos.x, c.pos.y - me.pos.y);
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!best) return null;
    const victim = best;
    return { pos: victim.pos, takeDamage: (dmg: number) => victim.takeDamage(dmg) };
  }

  /** 地形边界夹取: 矩形边界 + 环形地图碰撞检测 + 掩体碰撞 (v0.75.0) */
  private clampHero(hero: Hero): void {
    hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
    hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
    clampRingPosition(this.map, hero.pos);
    clampObstacles(this.map, hero.pos);
  }
}
