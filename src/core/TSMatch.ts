// 单机 1v1 本地模拟 (TSMatch) — 单机/训练营适配层
// 2026-12-28 起编排与联机权威 MatchSim 共用 src/core/Match1v1 (差异全部走策略注入), 本文件只负责单机语义:
//   - 敌方来源: 指定/随机英雄; 木桩无 AI, 否则 TeamAI 作为红方输入源
//   - 训练营: killToWin=MAX、超时不计负封顶计时、无限冷却、木桩同帧满血复位、命中统计
//   - 单机血包事件风格: skill(kind=heal) + popup(heal) (联机为 pickup 事件)
//   - 单机不启用入场冻结(3.1s)与命中顿帧 (联机开)
// SimDriver 语义不变: step(dt, input, onEvent) — 渲染层零改动。

import { Hero } from './Hero';
import { HEROES } from '@config/heroes';
import { randomEnemyHeroId } from './AI';
import { TeamAI } from './TeamAI';
import { HEAL_AMOUNT, SUPER_HEAL_AMOUNT } from './Pickups';
import { TIME_LIMIT, type Match } from './Match';
import { createMapById } from './MapDef';
import type { MapId } from './MapDef';
import type { HeroId } from './types';
import type { AIDifficulty } from './AIState';
import type { WasmInput, WasmEvent } from './SimTypes';
import { Match1v1, type RedInputSource } from './Match1v1';
import type { SummonManager } from './Summons';

export interface TSMatchOptions {
  playerId: HeroId;
  mapId: MapId;
  difficulty: AIDifficulty;
  /** 训练营模式: 无胜负语义, killToWin 变为练习目标杀数 (ADR-0008) */
  trainingCamp?: boolean;
  /** 训练营: 对手为木桩 (无 AI、不移动不反击, 被击杀原地满血重置) */
  trainingDummy?: boolean;
  /** 训练营: 指定对手英雄 (默认随机, 排除玩家所选) */
  enemyHeroId?: HeroId;
  /** 训练营: 练习目标杀数 (默认 3; 达到触发结束, 无胜负判定) */
  trainingKillGoal?: number;
  /** 训练营: 玩家技能无限冷却 (小技能+大招, AI/木桩正常规则) */
  trainingInfiniteCooldown?: boolean;
}

/** 无 AI (木桩/无目标) 时的红方输入 */
const IDLE_INPUT: WasmInput = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };

export class TSMatch {
  /** 玩家英雄 (渲染镜像即模拟实体, 60 版机制) */
  player: Hero;
  /** 敌方英雄 (由模拟直接构造/推进) */
  enemy: Hero;
  /** 核心随机的敌方英雄 ID */
  enemyHeroId: HeroId;

  playerKills = 0;
  enemyKills = 0;
  timeLeft = 300;
  winner: 'player' | 'enemy' | 'draw' | null = null;
  pickups: { x: number; y: number; isSuper: boolean }[] = [];

  /** 训练营模式标记 (由选项推导, 供渲染层判断) */
  readonly trainingMode: boolean;
  /** 训练营: 木桩标记 (无 AI) */
  readonly trainingDummy: boolean;
  /** 训练营: 练习目标杀数 */
  readonly trainingKillGoal: number;
  /** 训练营: 玩家技能无限冷却 */
  private readonly trainingInfinite: boolean;
  /** 训练统计: 玩家对敌方总伤害 (仅完整反馈 hit, 不含灼烧) */
  trainingDamage = 0;
  /** 训练统计: 玩家命中次数 (普攻+技能) */
  trainingHits = 0;
  /** 训练统计: 玩家普攻命中次数 */
  trainingBasicHits = 0;
  /** 普攻来源标记: 由 onBlueBasicHit 置位, onHeroDamaged 消费 (训练统计区分普攻/技能命中) */
  private lastHitIsBasic = false;

  /** 训练营: 达到练习目标 (playerKills >= trainingKillGoal) — 渲染层据此触发结束 */
  get trainingGoalReached(): boolean {
    return this.trainingMode && this.playerKills >= this.trainingKillGoal;
  }
  /** 击杀获胜目标数 (= match.killToWin; 正常对局 3, 训练营为极大值 — 供 HUD 目标显示) */
  get killToWin(): number {
    return this.match.killToWin;
  }
  /** 训练统计: 对局已进行时长 (秒) */
  get trainingElapsed(): number {
    return TIME_LIMIT - this.timeLeft;
  }

  private readonly core: Match1v1;
  private readonly match: Match;
  /** 召唤物 (刘泽中幻术 v0.95.0; 挂在共享核心上, 事件写入 pending; 测试/旧代码按属性名访问) */
  private readonly summons: SummonManager<WasmEvent>;
  /** 本帧待发事件 (共享核心直接写入此数组, step 末尾 flush) */
  private readonly pending: WasmEvent[] = [];
  private readonly redInput: RedInputSource;

  constructor(opts: TSMatchOptions, player: Hero) {
    this.player = player;
    const map = createMapById(opts.mapId);
    this.trainingMode = !!opts.trainingCamp;
    this.trainingDummy = !!opts.trainingDummy;
    this.trainingKillGoal = opts.trainingKillGoal ?? 3;
    this.trainingInfinite = !!opts.trainingInfiniteCooldown;
    this.enemyHeroId = opts.enemyHeroId ?? randomEnemyHeroId(opts.playerId);
    this.enemy = new Hero(HEROES[this.enemyHeroId], 'red', map.redSpawn);

    // 红方输入源: 木桩=空输入 (站桩目标); AI 陪练=TeamAI (可变目标: 玩家或召唤物, 假身可骗 AI 走位)
    const ai = this.trainingDummy ? null : new TeamAI(this.enemy, opts.difficulty);
    this.redInput = (dt, ctx): WasmInput => {
      if (!ai) return IDLE_INPUT;
      ai.setTarget(ctx.target);
      ai.setPickups(ctx.pickups);
      return ai.getInput(dt);
    };

    this.core = new Match1v1({
      map,
      blue: this.player,
      red: this.enemy,
      events: this.pending,
      introEnd: 0,
      hitStop: false,
      killToWin: this.trainingMode ? Number.MAX_SAFE_INTEGER : 3,
      redRespawn: !this.trainingDummy,
      // 单机血包事件: 治疗特效 (skill kind=heal) + 绿色治疗飘字 (对齐旧版 pending 输出)
      onPickup: (hero, eff) => {
        this.pending.push({ type: 'skill', kind: 'heal', pos: { x: eff.pos.x, y: eff.pos.y }, color: eff.color, team: hero.team, duration: eff.duration });
        this.pending.push({
          type: 'popup',
          pos: { x: eff.pos.x, y: eff.pos.y },
          dmg: eff.type === 'super-heal-pickup' ? SUPER_HEAL_AMOUNT : HEAL_AMOUNT,
          heal: true,
          team: hero.team,
        });
      },
      onBlueBasicHit: () => { this.lastHitIsBasic = true; },
      onHeroDamaged: (hero, dmg, kind) => {
        // 训练统计: 完整反馈命中 (普攻+技能) 计入伤害/命中; 灼烧 dot 不算
        // 普攻命中由 onBlueBasicHit 标记区分 (只计实际造成伤害的普攻, 免疫/死亡不触发 onDamaged)
        if (hero !== this.enemy) return;
        if (this.trainingMode && kind === 'hit' && dmg > 0) {
          this.trainingDamage += dmg;
          this.trainingHits++;
          if (this.lastHitIsBasic) {
            this.trainingBasicHits++;
            this.lastHitIsBasic = false;
          }
        }
      },
      afterHeroTick: () => {
        // 训练营: 玩家技能无限冷却 (ADR-0008 Q11 — 仅我方, AI/木桩正常规则)
        if (this.trainingMode && this.trainingInfinite) {
          this.player.skillCooldowns = [0, 0, 0];
          // 刘泽中二技能充能制 (v0.97.6 不走 CD): 训练营同样无限 — 保持充能满格
          if (this.player.id === 'liuzezhong') this.player._lzzCharges = 3;
        }
      },
      afterMatchTick: (match) => {
        // 训练营无胜负语义: 屏蔽击杀胜负 (killToWin=MAX) 与超时胜负 — 超时后击杀检测会被 Match 提前 return 冻结,
        // 故把 elapsedTime 封顶在 TIME_LIMIT 之下 (永不触发超时分支, 目标击杀持续可达成; 时长统计仍接近真实)
        if (this.trainingMode) {
          if (match.elapsedTime >= TIME_LIMIT) match.elapsedTime = TIME_LIMIT - 1;
          match.winner = null;
        }
        // 训练营木桩: 被击杀原地满血重置 (练习不中断; 满血且不无敌, 避免打断连招)
        if (this.trainingDummy && this.enemy.state === 'dead') {
          const e = this.enemy;
          e.state = 'alive';
          e.hp = e.maxHp;
          e.shield = 0;
          e.slowTimer = 0;
          e.slowFactor = 1;
          e.speedBuffTimer = 0;
          e.speedBuffFactor = 1;
          e.attackSpeedBuffTimer = 0;
          e.attackSpeedBuffFactor = 1;
          e.invincible = false;
          e.invisible = false;
          e._burn = null;
          e._healOverTime = null;
          e._empoweredAttack = false;
          e.aimingUlt = false;
          e.attackIntent = false;
          e._passiveDirty = true;
        }
      },
    });
    this.match = this.core.match;
    this.summons = this.core.summons;
    this.pickups = this.core.pickupList.map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: p.isSuper }));
  }

  /** 推进一帧: 共享编排见 Match1v1.step; 事件经 onEvent 回调 flush */
  step(dt: number, input: WasmInput, onEvent: (e: WasmEvent) => void): void {
    // 训练统计: 技能施放前置位清除普攻来源标记 (防"普攻免疫未命中残留"把技能命中误计为普攻)
    if (this.trainingMode) this.lastHitIsBasic = false;
    this.core.step(dt, input, this.redInput);
    // 同步公开字段 (渲染层读)
    this.playerKills = this.match.playerKills;
    this.enemyKills = this.match.enemyKills;
    this.timeLeft = this.match.remainingTime;
    this.winner = this.match.winner;
    this.pickups = this.core.pickupList.map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: p.isSuper }));
    // flush 事件
    for (const e of this.pending) onEvent(e);
  }

  destroy(): void {
    // TS 模拟无外部资源, 仅清引用
    this.player.attackTarget = null;
    this.enemy.attackTarget = null;
    this.summons.clear();
  }

  /** 训练统计: 技能命中次数 (命中总数 - 普攻命中数) */
  get trainingSkillHits(): number {
    return Math.max(0, this.trainingHits - this.trainingBasicHits);
  }
}