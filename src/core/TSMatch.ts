// 单机 TS 本地模拟 (v0.73 移植) — 还原 60 版 node 架构手感
// 模拟在浏览器本地直接推进 (Hero.tick + SkillExecutor + SimpleAI + PickupManager + Match),
// 零 wasm 调用、零跨边界开销、零序列化 — 与 60 版 node 单机完全一致的手感链路
// 与 NetMatch 同实现 SimDriver 语义 (step/事件), 渲染层零改动

import { Hero } from './Hero';
import { HEROES } from '@config/heroes';
import { SimpleAI, randomEnemyHeroId } from './AI';
import { SkillExecutor } from './Skills';
import type { SkillEffectData } from './Skills';
import { PickupManager, HEAL_AMOUNT, SUPER_HEAL_AMOUNT } from './Pickups';
import { Match } from './Match';
import { createStandardMap, createRingArenaMap, createEpochRiftMap, clampRingPosition, clampObstacles, segmentBlockedByObstacle } from './MapDef';
import type { MapDef } from './MapDef';
import type { MapId } from './MapDef';
import type { HeroId } from './types';
import type { AIDifficulty } from './AIState';
import type { WasmInput, WasmEvent } from './SimTypes';

export interface TSMatchOptions {
  playerId: HeroId;
  mapId: MapId;
  difficulty: AIDifficulty;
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

  private ai: SimpleAI;
  private match = new Match(3); // 先杀 3 次获胜
  private pickupMgr: PickupManager;
  private map: MapDef;
  private prevUltHeld = false;
  /** 本帧待发事件 (onDamaged/onAttack/技能/击杀/血包 统一收集, step 末尾 flush) */
  private pending: WasmEvent[] = [];

  constructor(opts: TSMatchOptions, player: Hero) {
    this.player = player;
    this.map = opts.mapId === 'ring' ? createRingArenaMap() : opts.mapId === 'epoch' ? createEpochRiftMap() : createStandardMap();
    this.enemyHeroId = randomEnemyHeroId(opts.playerId);
    this.enemy = new Hero(HEROES[this.enemyHeroId], 'red', this.map.redSpawn);
    this.ai = new SimpleAI(this.enemy, this.player, opts.difficulty);
    this.pickupMgr = new PickupManager(this.map);

    // v0.75.0 掩体 LOS: 普攻被掩体截断则命中失败 (双端同逻辑)
    const los = (ax: number, ay: number, bx: number, by: number): boolean =>
      segmentBlockedByObstacle(this.map, ax, ay, bx, by);
    this.player.losBlocked = los;
    this.enemy.losBlocked = los;

    // 攻击目标互指 (60 版机制: 渲染层指示器 + 普攻/追击判定共用; takeDamage 即模拟伤害)
    this.player.attackTarget = { pos: this.enemy.pos, takeDamage: (d) => this.enemy.takeDamage(d) };
    this.enemy.attackTarget = { pos: this.player.pos, takeDamage: (d) => this.player.takeDamage(d) };

    // 受击/出手事件钩子 (60 版 main.ts 同款, 转 WasmEvent 供渲染层消费)
    this.player.onDamaged = (dmg, kind) => {
      this.pending.push({ type: 'popup', pos: { x: this.player.pos.x, y: this.player.pos.y }, dmg, kind, team: 'blue' });
    };
    this.enemy.onDamaged = (dmg, kind) => {
      this.pending.push({ type: 'popup', pos: { x: this.enemy.pos.x, y: this.enemy.pos.y }, dmg, kind, team: 'red' });
    };
    this.player.onAttack = () => this.pending.push({ type: 'attack', side: 'player' });
    this.enemy.onAttack = () => this.pending.push({ type: 'attack', side: 'enemy' });
  }

  /** 推进一帧: 玩家技能 → tick → AI → 被动 → 边界 → 血包 → 击杀 → flush 事件 */
  step(dt: number, input: WasmInput, onEvent: (e: WasmEvent) => void): void {
    this.pending.length = 0;

    // 玩家技能 (60 版: 按下即放, 冷却由 SkillExecutor 管理)
    const playerCtx = {
      caster: this.player,
      target: this.enemy,
      emitEffect: (eff: SkillEffectData) => this.pushSkillEvent(eff),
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

    // 敌方 AI (血包快照喂入, 供抢包/守包/保命寻包决策)
    this.ai.setPickups(
      this.pickupMgr.pickups.filter((p) => !p.consumed).map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: !!p.isSuper })),
    );
    const aiInput = this.ai.getInput(dt);
    const enemyCtx = {
      caster: this.enemy,
      target: this.player,
      emitEffect: (eff: SkillEffectData) => this.pushSkillEvent(eff),
    };
    if (aiInput.skill1) SkillExecutor.cast(0, enemyCtx);
    if (aiInput.skill2) SkillExecutor.cast(1, enemyCtx);
    if (aiInput.skillUlt) SkillExecutor.cast(2, enemyCtx);
    this.enemy.tick(dt, aiInput);

    // 技能系统被动/持续效果
    SkillExecutor.tickPassives(this.player, dt);
    SkillExecutor.tickPassives(this.enemy, dt);

    // 边界限制 (环形地图额外限制: 环形跑道/岛/桥 地形碰撞; v0.75.0 掩体碰撞)
    for (const hero of [this.player, this.enemy]) {
      if (this.map.id === 'ring') {
        clampRingPosition(this.map, hero.pos);
      } else {
        hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
        hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
      }
      clampObstacles(this.map, hero.pos);
    }

    // v0.83.0 修复: 死亡复活 (此前只递减 respawnTimer 无人调用 respawn — AI/玩家死后永不复活)
    // 对齐服务器 sim.ts 逻辑: 倒计时归零 → 回出生点满血复活
    if (this.player.state === 'dead' && this.player.respawnTimer <= 0) this.player.respawn(this.map.blueSpawn);
    if (this.enemy.state === 'dead' && this.enemy.respawnTimer <= 0) this.enemy.respawn(this.map.redSpawn);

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
    this.pending.push(e);
  }

  destroy(): void {
    // TS 模拟无外部资源, 仅清引用
    this.player.attackTarget = null;
    this.enemy.attackTarget = null;
  }
}
