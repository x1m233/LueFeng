// 单机战役模拟 — 本地权威 (第 1 章垂直切片, 工单-战役模式核心-AI3-20260810)
// 多英雄小队 (我方 allies + 波次敌人/Boss) + 切换操控 + 队友 AI + 波次推进 + Boss 狂暴
// 复用共享核心 Hero/SkillExecutor/PickupManager/MapDef/SimpleAI + TeamSim 事件辅助 (ADR-0001)
// 纯逻辑: 事件输出 CampaignEvent (NetEvent 战斗事件 + 战役语义事件), 渲染层消费; 不动在线协议

import { Hero } from './Hero';
import type { HeroDef } from './types';
import {
  createStandardMap,
  createRingArenaMap,
  createEpochRiftMap,
  createCampaignMap,
  createBossArenaMap,
  clampRingPosition,
  segmentBlockedByObstacle,
} from './MapDef';
import type { MapId, MapDef } from './MapDef';
import { PickupManager } from './Pickups';
import { SkillExecutor } from './Skills';
import type { SkillContext } from './Skills';
import { pushSkillEvent, pushPickupEvents } from './TeamSim';
import type { NetInput } from './TeamSim';
import type { NetEvent } from '../net/protocol';
import type { PickupInfo } from './AI';
import type { AIDifficulty } from './AIState';
import { TeamAI } from './TeamAI';

/** Boss 模板 id — 狂暴机制识别 (血量 <50% 触发一次) */
export const CAMPAIGN_BOSS_ID = 'campaign-boss';

/** 战役专用事件 (NetEvent 战斗事件 + 战役语义; 不扩展在线协议 NetEvent) */
export type CampaignEvent =
  | NetEvent
  | { type: 'wave-start'; wave: number; total: number }
  | { type: 'boss-rage' }
  | { type: 'switch'; toName: string };

/** 单波敌人 */
export interface CampaignWave {
  enemies: HeroDef[];
}

/** 战役战斗定义 (一个战斗节点) */
export interface CampaignBattleDef {
  mapId: MapId;
  /** 我方队伍 (顺序 = 操控方向序, 按剧情渐进加入) */
  allies: HeroDef[];
  /** 波次 (按序生成; 最后波可含 Boss: 敌人 id = CAMPAIGN_BOSS_ID) */
  waves: CampaignWave[];
  /** 初始操控下标 (默认 0) */
  activeAlly?: number;
  /** 敌人 AI 难度 */
  difficulty?: AIDifficulty;
}

/**
 * 战役战斗模拟器: 我方小队 vs 波次敌人
 * - 切换操控: activeAllyIndex 指定玩家操控英雄, 其余由 TeamAI 驱动
 * - 波次: 当前波全灭 → 下一波; 全波清空 → victory; 我方全灭 → defeat
 * - Boss 狂暴: 血量 <50% 触发一次 (攻速/移速 ×1.5 + boss-rage 事件)
 * - 敌人一次性 (不复活); 我方战斗内复活 (blueSpawn)
 */
export class CampaignSim {
  readonly allies: Hero[] = [];
  /** 当前波次敌人 (含 Boss; 波次切换时整体替换) */
  readonly enemies: Hero[] = [];
  /** 当前玩家操控的英雄下标 */
  activeAllyIndex: number;
  currentWave = 0;
  /** 本 tick 战役事件 (渲染层消费) */
  readonly events: CampaignEvent[] = [];
  /** 战斗结果: 全波清空=victory / 我方全灭=defeat */
  result: 'victory' | 'defeat' | null = null;

  private readonly battle: CampaignBattleDef;
  private readonly map: MapDef;
  private readonly pickups: PickupManager;
  private readonly allyAI: TeamAI[] = [];
  private readonly enemyAI: TeamAI[] = [];
  /** 玩家操控者手动锁定的敌人下标 (null=自动最近) */
  private playerLock: number | null = null;
  /** victim Hero → killer 全局英雄下标 (最后一击归属) */
  private lastAttacker = new Map<Hero, number>();
  /** 击杀边缘检测 (本帧是否已计) */
  private wasDead = new Set<Hero>();
  /** 大招按住状态 (方向型: 按住瞄准, 松开释放) */
  private prevUltHeld = new Set<Hero>();
  private rageTriggered = false;
  private hitStop = 0;

  constructor(battle: CampaignBattleDef) {
    this.battle = battle;
    this.map = battle.mapId === 'ring' ? createRingArenaMap() : battle.mapId === 'epoch' ? createEpochRiftMap() : battle.mapId === 'bossarena' ? createBossArenaMap() : battle.mapId === 'campaign' ? createCampaignMap() : createStandardMap();
    this.activeAllyIndex = battle.activeAlly ?? 0;
    this.pickups = new PickupManager(this.map);

    // 我方队伍 (blue, 出生点并排; 剧情渐进加入)
    battle.allies.forEach((def, i) => {
      const hero = new Hero(def, 'blue', {
        x: this.map.blueSpawn.x - 120 + i * 240,
        y: this.map.blueSpawn.y,
      });
      this.setupHero(hero);
      this.allies.push(hero);
      this.allyAI.push(new TeamAI(hero, battle.difficulty));
    });
    // 敌人波次 0 (wave-start 事件由渲染层开局默认显示"波 1")
    this.spawnWave(0);
  }

  get done(): boolean { return this.result !== null; }
  /** 全部在场英雄 (allies 在前, enemies 在后) */
  get allHeroes(): Hero[] { return [...this.allies, ...this.enemies]; }
  get timeLeft(): number { return 300; } // 战役无倒计时语义 (波次/时长由渲染层展示)

  /** 全局英雄下标 (allies 在前) */
  private gIdx(hero: Hero): number {
    return this.allHeroes.indexOf(hero);
  }

  /** 公共英雄钩子: 掩体 LOS + 受击/出手事件 (hitStop/飘字/attack) */
  private setupHero(hero: Hero): void {
    hero.losBlocked = (ax: number, ay: number, bx: number, by: number): boolean =>
      segmentBlockedByObstacle(this.map, ax, ay, bx, by);
    hero.onDamaged = (dmg, kind) => {
      if (kind === 'hit') {
        const big = dmg >= 70;
        this.hitStop = Math.max(this.hitStop, big ? 0.06 : 0.035);
      }
      if (kind === 'hit' || kind === 'dot') {
        this.events.push({ type: 'popup', pos: { x: hero.pos.x, y: hero.pos.y }, dmg, kind, heal: false, team: hero.team });
      }
    };
    hero.onAttack = (empowered) =>
      this.events.push({ type: 'attack', side: hero.team === 'blue' ? 'player' : 'enemy', empowered: !!empowered });
  }

  /** 推进一帧: 切换信号 → 波次 → 目标锁定 → 技能/tick → Boss 狂暴 → 血包/复活 → 击杀 */
  step(dt: number, playerInput: NetInput, switchSignal: { direction: number | null }): void {
    this.events.length = 0;
    if (this.result) return;
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      return;
    }

    // 0. 切换操控 (松开轮盘选择方向, 4 方向映射队伍下标; 仅存活可切, 同人不切)
    const dir = switchSignal.direction;
    if (dir !== null) {
      const target = dir;
      if (
        target >= 0 && target < this.allies.length &&
        target !== this.activeAllyIndex &&
        this.allies[target].state === 'alive'
      ) {
        this.activeAllyIndex = target;
        this.events.push({ type: 'switch', toName: this.allies[target].def.name });
      }
    }
    const playerHero = this.allies[this.activeAllyIndex];

    // 1. 波次推进 (当前波全灭或为空 → 下一波 / 全清 victory; 空数组 every=true 防御空波)
    if (this.enemies.every((e) => e.state === 'dead')) {
      if (this.currentWave < this.battle.waves.length - 1) {
        this.currentWave++;
        this.spawnWave(this.currentWave);
      } else {
        this.result = 'victory';
        return;
      }
    }
    // 2. 我方全灭 = 失败 (仅当无人处于可复活状态; 已到复活点的队友先复活再战, 不短路复活机制)
    if (this.allies.every((a) => a.state === 'dead') && this.allies.every((a) => a.respawnTimer > 0)) {
      this.result = 'defeat';
      return;
    }

    // 3. 玩家操控者切目标信号 (手动锁定)
    if (playerInput.switchTarget) this.switchPlayerLock();

    // 4. 解析锁定目标: ally → enemy 下标 (玩家: 手动优先; 队友: 集火玩家锁定目标) / enemy → ally 下标 (最近)
    const allyLocks = this.allies.map((_, i) => this.resolveAllyTarget(i));
    const enemyLocks = this.enemies.map((_e) => this.nearestAlly(_e));
    const enemyAt = (lock: number | null): Hero | null =>
      lock !== null && lock >= 0 && lock < this.enemies.length ? this.enemies[lock] : null;
    const allyAt = (lock: number | null): Hero | null =>
      lock !== null && lock >= 0 && lock < this.allies.length ? this.allies[lock] : null;
    // 应用 attackTarget (携带最后一击归属记录)
    for (let i = 0; i < this.allies.length; i++) {
      this.applyTarget(this.allies[i], enemyAt(allyLocks[i]), this.gIdx(this.allies[i]));
    }
    for (let j = 0; j < this.enemies.length; j++) {
      this.applyTarget(this.enemies[j], allyAt(enemyLocks[j]), this.gIdx(this.enemies[j]));
    }

    // 5. 收集输入 (操控者=玩家输入; 队友/敌人=AI)
    const allyInputs = this.allies.map((a, i) => {
      if (i === this.activeAllyIndex) return playerInput;
      const ai = this.allyAI[i];
      ai.setTarget(enemyAt(allyLocks[i]));
      ai.setPickups(this.pickupsForAlly(a, playerHero));
      return ai.getInput(dt);
    });
    const enemyInputs = this.enemies.map((_e, j) => {
      const ai = this.enemyAI[j];
      ai.setTarget(allyAt(enemyLocks[j]));
      ai.setPickups(this.pickupInfoList());
      return ai.getInput(dt);
    });

    // 6. 技能释放 + 英雄推进
    for (let i = 0; i < this.allies.length; i++) {
      this.castHero(this.allies[i], allyInputs[i], enemyAt(allyLocks[i]));
      this.allies[i].tick(dt, allyInputs[i]);
    }
    for (let j = 0; j < this.enemies.length; j++) {
      this.castHero(this.enemies[j], enemyInputs[j], allyAt(enemyLocks[j]));
      this.enemies[j].tick(dt, enemyInputs[j]);
    }

    // 7. 被动/持续效果 (灼烧/治疗/噬血)
    for (const h of this.allHeroes) SkillExecutor.tickPassives(h, dt);

    // 8. Boss 狂暴 (<50% 血触发一次: 攻速/移速 ×1.5)
    for (const e of this.enemies) {
      if (e.id === CAMPAIGN_BOSS_ID && !this.rageTriggered && e.state === 'alive' && e.hp / e.maxHp < 0.5) {
        this.rageTriggered = true;
        e.attackSpeedBuffFactor = 1.5;
        e.attackSpeedBuffTimer = 9999;
        e.speedBuffFactor = 1.5;
        e.speedBuffTimer = 9999;
        this.events.push({ type: 'boss-rage' });
      }
    }

    // 9. 边界限制
    for (const h of this.allHeroes) this.clampHero(h);

    // 10. 血包系统
    this.pickups.tick(this.allHeroes, (_h, eff) => pushPickupEvents(this.events, eff), dt);

    // 11. 我方复活 (敌人一次性不复活)
    this.allies.forEach((a, i) => {
      if (a.state === 'dead' && a.respawnTimer <= 0) {
        a.respawn({ x: this.map.blueSpawn.x - 120 + i * 240, y: this.map.blueSpawn.y });
      }
    });

    // 12. 击杀检测 (边缘触发, 事件含归属)
    for (const h of this.allHeroes) {
      const dead = h.state === 'dead';
      if (dead && !this.wasDead.has(h)) {
        const killerIdx = this.lastAttacker.get(h) ?? -1;
        const all = this.allHeroes;
        const killerName = killerIdx >= 0 && killerIdx < all.length ? all[killerIdx].def.name : '环境';
        this.events.push({
          type: 'kill',
          killerSide: killerIdx >= 0 && killerIdx < this.allies.length ? 'player' : 'enemy',
          killerName,
          victimName: h.def.name,
        });
        this.wasDead.add(h);
      } else if (!dead) {
        this.wasDead.delete(h);
      }
    }
  }

  /** 生成波次敌人 (red, 红方出生点并排; 敌人 AI 重建; 空波防御 → enemies 空, step 自动推进/判胜) */
  private spawnWave(wave: number): void {
    this.enemies.length = 0;
    this.enemyAI.length = 0;
    const defs = this.battle.waves[wave]?.enemies ?? [];
    defs.forEach((def, i) => {
      const hero = new Hero(def, 'red', {
        x: this.map.redSpawn.x - 120 + i * 240,
        y: this.map.redSpawn.y,
      });
      this.setupHero(hero);
      this.enemies.push(hero);
      this.enemyAI.push(new TeamAI(hero, this.battle.difficulty));
    });
    if (wave > 0) this.events.push({ type: 'wave-start', wave: wave + 1, total: this.battle.waves.length });
  }

  /** 攻击目标接线 (携带 lastAttacker 归属; null=无目标) */
  private applyTarget(killer: Hero, victim: Hero | null, killerIdx: number): void {
    if (!victim) {
      killer.attackTarget = null;
      return;
    }
    killer.attackTarget = {
      pos: victim.pos,
      takeDamage: (dmg: number) => {
        this.lastAttacker.set(victim, killerIdx);
        victim.takeDamage(dmg);
      },
    };
  }

  /** ally 锁定目标: 玩家操控者=手动优先否则最近; 队友=集火玩家锁定目标否则跟随玩家当前目标 */
  private resolveAllyTarget(allyIdx: number): number | null {
    const me = this.allies[allyIdx];
    const lockAlive = (lock: number | null): lock is number =>
      lock !== null && lock >= 0 && lock < this.enemies.length && this.enemies[lock].state === 'alive';
    if (allyIdx === this.activeAllyIndex) {
      if (lockAlive(this.playerLock)) return this.playerLock;
      return this.nearestEnemy(me);
    }
    // 队友: 集火玩家手动锁定目标; 否则跟随玩家当前目标; 否则最近
    if (lockAlive(this.playerLock)) return this.playerLock;
    const playerTarget = this.resolveAllyTarget(this.activeAllyIndex);
    if (playerTarget !== null && this.enemies[playerTarget].state === 'alive') return playerTarget;
    return this.nearestEnemy(me);
  }

  /** 最近的存活敌人下标 */
  private nearestEnemy(ally: Hero): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    for (let j = 0; j < this.enemies.length; j++) {
      const e = this.enemies[j];
      if (e.state !== 'alive') continue;
      const d = Math.hypot(e.pos.x - ally.pos.x, e.pos.y - ally.pos.y);
      if (d < bestD) { bestD = d; best = j; }
    }
    return best;
  }

  /** 最近的存活 ally 下标 (敌人选目标) */
  private nearestAlly(enemy: Hero): number | null {
    let best: number | null = null;
    let bestD = Infinity;
    for (let i = 0; i < this.allies.length; i++) {
      const a = this.allies[i];
      if (a.state !== 'alive') continue;
      const d = Math.hypot(a.pos.x - enemy.pos.x, a.pos.y - enemy.pos.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  /** 玩家操控者: 切换到另一个存活敌人 (手动优先, 目标死亡回自动最近) */
  private switchPlayerLock(): void {
    const alive = this.enemies.map((e, j) => (e.state === 'alive' ? j : -1)).filter((j) => j >= 0);
    if (alive.length === 0) {
      this.playerLock = null;
      return;
    }
    const other = alive.find((j) => j !== this.playerLock);
    this.playerLock = other !== undefined ? other : alive[0];
  }

  /** 血包只读快照 */
  private pickupInfoList(): PickupInfo[] {
    return this.pickups.pickups.filter((p) => !p.consumed).map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: !!p.isSuper }));
  }

  /** 队友血包快照: 玩家操控者更近的血包让给玩家 (让包语义) */
  private pickupsForAlly(allyHero: Hero, playerHero: Hero): PickupInfo[] {
    const list = this.pickupInfoList();
    if (playerHero.state !== 'alive') return list;
    return list.filter((p) => {
      const dP = Math.hypot(p.x - playerHero.pos.x, p.y - playerHero.pos.y);
      const dA = Math.hypot(p.x - allyHero.pos.x, p.y - allyHero.pos.y);
      return dA <= dP; // 队友更近才抢, 玩家更近的让出
    });
  }

  /** 技能释放 (大招方向型=按住瞄准松开释放; 非方向型=按下即放); cast 成功记录归属 */
  private castHero(hero: Hero, input: NetInput, target: Hero | null): void {
    const markHit = (): void => { if (target) this.lastAttacker.set(target, this.gIdx(hero)); };
    const ctx: SkillContext = { caster: hero, target, emitEffect: (e) => pushSkillEvent(this.events, e) };
    if (input.skill1 && SkillExecutor.cast(0, ctx)) markHit();
    if (input.skill2 && SkillExecutor.cast(1, ctx)) markHit();
    const ultDef = hero.def.skills[2];
    if (ultDef?.directional) {
      hero.aimingUlt = input.skillUlt;
      const held = this.prevUltHeld.has(hero);
      if (held && !input.skillUlt) {
        if (SkillExecutor.cast(2, ctx)) markHit();
      }
      if (input.skillUlt) this.prevUltHeld.add(hero);
      else this.prevUltHeld.delete(hero);
    } else if (input.skillUlt) {
      if (SkillExecutor.cast(2, ctx)) markHit();
    }
  }

  /** 地形边界夹取 (矩形 + 环形地图地形) */
  private clampHero(hero: Hero): void {
    hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
    hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
    clampRingPosition(this.map, hero.pos);
  }

  destroy(): void {
    for (const h of this.allHeroes) h.attackTarget = null;
  }
}
