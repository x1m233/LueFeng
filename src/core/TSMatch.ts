// 单机 TS 本地模拟 (v0.73 移植) — 还原 60 版 node 架构手感
// 模拟在浏览器本地直接推进 (Hero.tick + SkillExecutor + SimpleAI + PickupManager + Match),
// 零 wasm 调用、零跨边界开销、零序列化 — 与 60 版 node 单机完全一致的手感链路
// 与 NetMatch 同实现 SimDriver 语义 (step/事件), 渲染层零改动

import { Hero } from './Hero';
import { HEROES } from '@config/heroes';
import { randomEnemyHeroId } from './AI';
import { TeamAI } from './TeamAI';
import { SkillExecutor } from './Skills';
import type { SkillEffectData } from './Skills';
import { PickupManager, HEAL_AMOUNT, SUPER_HEAL_AMOUNT } from './Pickups';
import { Match, TIME_LIMIT } from './Match';
import { createMapById, clampRingPosition, clampObstacles, segmentBlockedByObstacle } from './MapDef';
import type { MapDef } from './MapDef';
import type { MapId } from './MapDef';
import type { HeroId } from './types';
import type { AIDifficulty } from './AIState';
import type { WasmInput, WasmEvent } from './SimTypes';
import { SummonManager, type SummonCreateOpts } from './Summons';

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

  private ai: TeamAI | null;
  private match: Match;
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
  /** 普攻来源标记: 由 attackTarget 包装置位, onDamaged 消费 (训练统计区分普攻/技能命中) */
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
  private pickupMgr: PickupManager;
  private map: MapDef;
  private prevUltHeld = false;
  /** 本帧待发事件 (onDamaged/onAttack/技能/击杀/血包 统一收集, step 末尾 flush) */
  private pending: WasmEvent[] = [];
  /** 召唤物 (刘泽中幻术 v0.95.0: 分身/假身; 事件写入 pending) */
  private summons = new SummonManager<WasmEvent>(this.pending);

  constructor(opts: TSMatchOptions, player: Hero) {
    this.player = player;
    this.map = createMapById(opts.mapId);
    this.trainingMode = !!opts.trainingCamp;
    this.trainingDummy = !!opts.trainingDummy;
    this.trainingKillGoal = opts.trainingKillGoal ?? 3;
    this.trainingInfinite = !!opts.trainingInfiniteCooldown;
    // 训练营无胜负语义: 屏蔽击杀胜负 (killToWin 退避 MAX) 与超时胜负 (Match 超时判定仍会置 winner)
    this.match = this.trainingMode ? new Match(Number.MAX_SAFE_INTEGER) : new Match(3);
    this.enemyHeroId = opts.enemyHeroId ?? randomEnemyHeroId(opts.playerId);
    this.enemy = new Hero(HEROES[this.enemyHeroId], 'red', this.map.redSpawn);
    // 木桩无 AI (站桩目标); AI 陪练正常构建 (可变目标: 玩家或召唤物, 假身可骗 AI)
    this.ai = this.trainingDummy ? null : new TeamAI(this.enemy, opts.difficulty);
    this.pickupMgr = new PickupManager(this.map);

    // v0.75.0 掩体 LOS: 普攻被掩体截断则命中失败 (双端同逻辑)
    const los = (ax: number, ay: number, bx: number, by: number): boolean =>
      segmentBlockedByObstacle(this.map, ax, ay, bx, by);
    this.player.losBlocked = los;
    this.enemy.losBlocked = los;

    // 攻击目标互指 (60 版机制: 渲染层指示器 + 普攻/追击判定共用; takeDamage 即模拟伤害)
    // 普攻来源标记: 训练统计区分"普攻命中"与"技能命中" (普攻走 attackTarget 包装, 技能直连 takeDamage)
    this.player.attackTarget = {
      pos: this.enemy.pos,
      takeDamage: (d) => {
        this.lastHitIsBasic = true;
        this.enemy.takeDamage(d);
      },
    };
    this.enemy.attackTarget = { pos: this.player.pos, takeDamage: (d) => this.player.takeDamage(d) };

    // 受击/出手事件钩子 (60 版 main.ts 同款, 转 WasmEvent 供渲染层消费)
    this.player.onDamaged = (dmg, kind) => {
      this.pending.push({ type: 'popup', pos: { x: this.player.pos.x, y: this.player.pos.y }, dmg, kind, team: 'blue' });
    };
    this.enemy.onDamaged = (dmg, kind) => {
      this.pending.push({ type: 'popup', pos: { x: this.enemy.pos.x, y: this.enemy.pos.y }, dmg, kind, team: 'red' });
      // 训练统计: 完整反馈命中 (普攻+技能) 计入伤害/命中; 灼烧 dot 不算
      // 普攻命中由 attackTarget 包装置标记区分 (只计实际造成伤害的普攻, 免疫/死亡不触发 onDamaged)
      if (this.trainingMode && kind === 'hit' && dmg > 0) {
        this.trainingDamage += dmg;
        this.trainingHits++;
        if (this.lastHitIsBasic) {
          this.trainingBasicHits++;
          this.lastHitIsBasic = false;
        }
      }
    };
    this.player.onAttack = (empowered) => {
      this.pending.push(empowered ? { type: 'attack', side: 'player', empowered: true } : { type: 'attack', side: 'player' });
    };
    this.enemy.onAttack = () => this.pending.push({ type: 'attack', side: 'enemy' });
  }

  /** 推进一帧: 玩家技能 → tick → AI → 被动 → 边界 → 血包 → 击杀 → flush 事件 */
  step(dt: number, input: WasmInput, onEvent: (e: WasmEvent) => void): void {
    this.pending.length = 0;

    // 玩家技能 (60 版: 按下即放, 冷却由 SkillExecutor 管理)
    // 训练统计: 技能施放前置位清除普攻来源标记 (防"普攻免疫未命中残留"把技能命中误计为普攻)
    if (this.trainingMode) this.lastHitIsBasic = false;
    const playerCtx = {
      caster: this.player,
      target: this.enemy,
      emitEffect: (eff: SkillEffectData) => this.pushSkillEvent(eff),
      emitSummon: (o: SummonCreateOpts) => this.summons.create(this.player, o),
      escapeDir: { x: input.moveX, y: input.moveY }, // v0.97.3 刘泽中二技能逃跑方向=摇杆方向
    };
    if (input.skill1) SkillExecutor.cast(0, playerCtx);
    if (input.skill2) SkillExecutor.cast(1, playerCtx);
    const ultDef = this.player.def.skills[2];
    if (ultDef?.directional) {
      // 方向型大招: 按住瞄准、松开释放 (60 版机制)
      this.player.aimingUlt = input.skillUlt;
      if (this.prevUltHeld && !input.skillUlt) SkillExecutor.cast(2, playerCtx);
      this.prevUltHeld = input.skillUlt;
    } else if (input.skillUlt) {
      SkillExecutor.cast(2, playerCtx);
    }

    // 玩家英雄 tick (移动/普攻/受击/冷却 — 60 版逻辑, 本地直接推进)
    this.player.tick(dt, input);

    // 训练营: 玩家技能无限冷却 (ADR-0008 Q11 — 仅我方, AI/木桩正常规则)
    if (this.trainingMode && this.trainingInfinite) {
      this.player.skillCooldowns = [0, 0, 0];
      // 刘泽中二技能充能制 (v0.97.6 不走 CD): 训练营同样无限 — 保持充能满格
      if (this.player.id === 'liuzezhong') this.player._lzzCharges = 3;
    }

    // 敌人目标选择 (刘泽中幻术: 玩家真身 + 玩家召唤物最近者 — 假身可骗掉敌人攻击/AI 走位)
    const cands: Hero[] = [this.player, ...this.summons.byTeam('blue').map((s) => s.hero)];
    let bestTarget: Hero | null = null;
    let bestDist = Infinity;
    for (const c of cands) {
      if (c.state !== 'alive') continue;
      const d = Math.hypot(c.pos.x - this.enemy.pos.x, c.pos.y - this.enemy.pos.y);
      if (d < bestDist) { bestDist = d; bestTarget = c; }
    }
    this.enemy.attackTarget = bestTarget
      ? { pos: bestTarget.pos, takeDamage: (dmg: number) => bestTarget.takeDamage(dmg) }
      : null;
    // 被动幻心 (刘泽中): 召唤物在场本体伤害 +12% (双方同规则; 此前只给 player 算, 敌方刘泽中永远 0)
    this.player._summonBonus = this.summons.hasActive(this.player) ? 0.12 : 0;
    this.enemy._summonBonus = this.summons.hasActive(this.enemy) ? 0.12 : 0;
    // 敌方 AI (可变目标: 玩家或召唤物最近者, 让假身能骗 AI 走位; 木桩无 AI 站桩空输入)
    let aiInput = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
    if (!this.trainingDummy) {
      this.ai!.setTarget(bestTarget);
      this.ai!.setPickups(
        this.pickupMgr.pickups.filter((p) => !p.consumed).map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: !!p.isSuper })),
      );
      aiInput = this.ai!.getInput(dt);
    }
    const enemyCtx = {
      caster: this.enemy,
      target: bestTarget,
      emitEffect: (eff: SkillEffectData) => this.pushSkillEvent(eff),
      emitSummon: (o: SummonCreateOpts) => this.summons.create(this.enemy, o),
    };
    if (aiInput.skill1) SkillExecutor.cast(0, enemyCtx);
    if (aiInput.skill2) SkillExecutor.cast(1, enemyCtx);
    if (aiInput.skillUlt) SkillExecutor.cast(2, enemyCtx);
    this.enemy.tick(dt, aiInput);

    // 技能系统被动/持续效果
    SkillExecutor.tickPassives(this.player, dt);
    SkillExecutor.tickPassives(this.enemy, dt);

    // 边界限制 (环形地图额外限制: 环形跑道/岛/桥 地形碰撞; v0.75.0 掩体碰撞)
    for (const hero of [this.player, this.enemy, ...this.summons.list.map((s) => s.hero)]) {
      if (this.map.id === 'ring') {
        clampRingPosition(this.map, hero.pos);
      } else {
        hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
        hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
      }
      clampObstacles(this.map, hero.pos);
    }

    // 召唤物推进 (分身追击攻击 / 假身站桩 / 生命倒计时 / 受击计数)
    this.summons.tick(dt);

    // v0.83.0 修复: 死亡复活 (此前只递减 respawnTimer 无人调用 respawn — AI/玩家死后永不复活)
    // 对齐服务器 sim.ts 逻辑: 倒计时归零 → 回出生点满血复活
    if (this.player.state === 'dead' && this.player.respawnTimer <= 0) this.player.respawn(this.map.blueSpawn);
    // 木桩不走死亡倒计时复活 — 由 Match.tick 击杀检测后原地重置 (见下)
    if (!this.trainingDummy && this.enemy.state === 'dead' && this.enemy.respawnTimer <= 0) this.enemy.respawn(this.map.redSpawn);

    // 血包系统 (拾取 → 治疗特效 + 绿色飘字)
    this.pickupMgr.tick([this.player, this.enemy], (hero, eff) => {
      this.pending.push({
        type: 'skill',
        kind: 'heal',
        pos: { x: eff.pos.x, y: eff.pos.y },
        color: eff.color,
        team: hero.team,
        duration: eff.duration,
      });
      this.pending.push({
        type: 'popup',
        pos: { x: eff.pos.x, y: eff.pos.y },
        dmg: eff.type === 'super-heal-pickup' ? SUPER_HEAL_AMOUNT : HEAL_AMOUNT,
        heal: true,
        team: hero.team,
      });
    }, dt);

    // 击杀检测 + 胜负判定 (须在 hero.tick 之后)
    this.match.tick(this.player, this.enemy, (e) => {
      this.pending.push({
        type: 'kill',
        killerSide: e.killer,
        killerName: e.killerHero.def.name,
        victimName: e.victim.def.name,
      });
    }, dt);
    // 训练营无胜负语义: 屏蔽击杀胜负 (killToWin=MAX) 与超时胜负 — 超时后击杀检测会被 Match 提前 return 冻结,
    // 故把 elapsedTime 封顶在 TIME_LIMIT 之下 (永不触发超时分支, 目标击杀持续可达成; 时长统计仍接近真实)
    if (this.trainingMode) {
      if (this.match.elapsedTime >= TIME_LIMIT) this.match.elapsedTime = TIME_LIMIT - 1;
      this.match.winner = null;
    }

    // 训练营木桩: 被击杀原地满血重置 (练习不中断; 满血且不无敌, 避免打断连招)
    if (this.trainingDummy && this.enemy.state === 'dead') {
      this.enemy.state = 'alive';
      this.enemy.hp = this.enemy.maxHp;
      this.enemy.shield = 0;
      this.enemy.slowTimer = 0;
      this.enemy.slowFactor = 1;
      this.enemy.speedBuffTimer = 0;
      this.enemy.speedBuffFactor = 1;
      this.enemy.attackSpeedBuffTimer = 0;
      this.enemy.attackSpeedBuffFactor = 1;
      this.enemy.invincible = false;
      this.enemy.invisible = false;
      this.enemy._burn = null;
      this.enemy._healOverTime = null;
      this.enemy._empoweredAttack = false;
      this.enemy.aimingUlt = false;
      this.enemy.attackIntent = false;
      this.enemy._passiveDirty = true;
    }

    // 同步公开字段 (渲染层读)
    this.playerKills = this.match.playerKills;
    this.enemyKills = this.match.enemyKills;
    this.timeLeft = this.match.remainingTime;
    this.winner = this.match.winner;
    this.pickups = this.pickupMgr.pickups
      .filter((p) => !p.consumed)
      .map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: !!p.isSuper }));

    // flush 事件
    for (const e of this.pending) onEvent(e);
  }

  /** 技能特效 → WasmEvent (与 wasm 链路 toRenderEffect 兼容的字段格式) */
  private pushSkillEvent(eff: SkillEffectData): void {
    const e: WasmEvent = {
      type: 'skill',
      kind: eff.type,
      pos: eff.pos,
      color: eff.color,
      team: eff.team,
      duration: eff.duration,
    };
    if (eff.radius !== undefined) e.radius = eff.radius;
    if (eff.direction) e.direction = eff.direction;
    if (eff.skillId) e.skillId = eff.skillId;
    this.pending.push(e);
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

