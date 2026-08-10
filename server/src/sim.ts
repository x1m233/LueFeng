// 对局模拟 — 服务器权威 (TS 实现, 单机/在线共用核心)
// 1v1: MatchSim (复用客户端 main.ts 逻辑编排)
// 2v2: TeamSim (对齐 Rust TeamSession: 目标锁定/切目标/队伍 10 分制)
// 复用共享内核 Hero / SkillExecutor / Match / MapDef / PickupManager (ADR-0001)
// 纯逻辑: 无渲染、无 DOM; 事件统一输出 NetEvent (随 state 广播)

import { Hero, type DamageKind } from '../../src/core/Hero';
import { SkillExecutor } from '../../src/core/Skills';
import type { SkillContext, SkillEffectData } from '../../src/core/Skills';
import { Match, TIME_LIMIT } from '../../src/core/Match';
import { createStandardMap, createRingArenaMap, createEpochRiftMap, clampRingPosition, clampObstacles, segmentBlockedByObstacle } from '../../src/core/MapDef';
import type { MapId, MapDef } from '../../src/core/MapDef';
import { PickupManager, HEAL_AMOUNT, SUPER_HEAL_AMOUNT } from '../../src/core/Pickups';
import type { PickupEffectData } from '../../src/core/Pickups';
import { HEROES } from '../../src/config/heroes';
import type { HeroId } from '../../src/core/types';
import type { NetEvent, NetHeroSnap } from '../../src/net/protocol';

/** 入场冻结时长 (秒) — 与客户端入场动画对齐 */
export const INTRO_END = 3.1;

/** 玩家输入 (对齐 C2S input; switchTarget 仅 2v2 使用) */
export interface NetInput {
  moveX: number;
  moveY: number;
  skill1: boolean;
  skill2: boolean;
  skillUlt: boolean;
  attack: boolean;
  switchTarget?: boolean;
}

export function emptyInput(): NetInput {
  return { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
}

/** 2v2 击杀信息 (全局英雄索引 0-3: [蓝0, 蓝1, 红0, 红1]; killerIdx=-1 无归属) */
export interface TeamKill {
  killerIdx: number;
  victimIdx: number;
}

/**
 * 2v2 对局比分: 队伍 10 分制 (击杀=1 分), 超时比队伍击杀 → 平局比队伍总伤害 (对齐 Rust TeamMatch)
 */
export class TeamMatch {
  readonly killToWin: number;
  blueKills = 0;
  redKills = 0;
  /** 个人击杀 (0-3 全局索引) */
  personalKills: number[] = [0, 0, 0, 0];
  winner: 'blue' | 'red' | 'draw' | null = null;
  elapsedTime = 0;
  private wasDead = [false, false, false, false];

  constructor(killToWin = 10) {
    this.killToWin = killToWin;
  }

  get remainingTime(): number {
    return Math.max(0, TIME_LIMIT - this.elapsedTime);
  }

  /**
   * 每帧检测击杀 (heroes = [蓝0,蓝1,红0,红1]; 必须在 hero.tick 之后调用)
   * 击杀归属 = 最后一击者 (lastAttacker); 超时比队伍击杀 → 平局比队伍总伤害
   */
  tick(heroes: Hero[], lastAttacker: number[], damageTaken: number[], onKill: (k: TeamKill) => void, dt: number): void {
    if (this.winner) return;
    this.elapsedTime += dt;
    // 超时 (带 1 tick 容差, 对齐 Rust v0.66 修复: 浮点累加导致 300s 永不触发)
    if (this.elapsedTime >= TIME_LIMIT - dt) {
      const blueDamage = damageTaken[2] + damageTaken[3];
      const redDamage = damageTaken[0] + damageTaken[1];
      this.winner = this.blueKills > this.redKills
        ? 'blue'
        : this.redKills > this.blueKills
          ? 'red'
          : blueDamage > redDamage
            ? 'blue'
            : redDamage > blueDamage
              ? 'red'
              : 'draw';
      return;
    }
    for (let i = 0; i < 4; i++) {
      const dead = heroes[i].state === 'dead';
      if (dead && !this.wasDead[i]) {
        const killerIdx = lastAttacker[i];
        // 队伍计分: 受害者红队 (2/3) → 蓝队得分; 蓝队 (0/1) → 红队得分
        if (i >= 2) this.blueKills++;
        else this.redKills++;
        if (killerIdx >= 0 && killerIdx < 4) this.personalKills[killerIdx]++;
        if (this.blueKills >= this.killToWin) {
          this.winner = 'blue';
        } else if (this.redKills >= this.killToWin) {
          this.winner = 'red';
        }
        onKill({ killerIdx, victimIdx: i });
        this.wasDead[i] = true;
      } else if (!dead) {
        this.wasDead[i] = false;
      }
    }
  }
}

/** 血包拾取 → 协议事件 (pickup 特效 + popup 治疗飘字, 对齐 Rust TeamSession tick 步骤 8) */
function pushPickupEvents(events: NetEvent[], eff: PickupEffectData): void {
  const amount = eff.type === 'super-heal-pickup' ? SUPER_HEAL_AMOUNT : HEAL_AMOUNT;
  events.push({ type: 'popup', pos: { ...eff.pos }, dmg: amount, kind: 'hit', heal: true, team: eff.team });
  events.push({ type: 'pickup', kind: eff.type, pos: { ...eff.pos }, color: eff.color, team: eff.team, duration: eff.duration });
}

/** 技能特效 → 协议事件 (kind 对齐 TS SkillEffectType kebab-case, 供 toRenderEffect 直转) */
function pushSkillEvent(events: NetEvent[], e: SkillEffectData): void {
  events.push({
    type: 'skill',
    kind: e.type,
    pos: { ...e.pos },
    radius: e.radius,
    color: e.color,
    team: e.team,
    duration: e.duration,
    direction: e.direction ? { ...e.direction } : undefined,
    skillId: e.skillId, // v0.94.0: 透传技能 id → 客户端专属特效/音效路由
  });
}

/** 权威 1v1 对局模拟器: 每 tick 用双方最新输入推进 (对齐客户端 main.ts 逻辑编排) */
export class MatchSim {
  readonly blue: Hero;
  readonly red: Hero;
  readonly match = new Match(3); // 1v1: 先 3 杀获胜
  /** 本 tick 产生的协议事件 (由 room 随快照广播) */
  readonly events: NetEvent[] = [];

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
    const ctx: SkillContext = { caster: this.blue, target: this.red, emitEffect: (e) => pushSkillEvent(this.events, e) };
    if (input.skill1) SkillExecutor.cast(0, ctx);
    if (input.skill2) SkillExecutor.cast(1, ctx);
    this.handleUlt(this.blue, input, ctx, () => (this.blueUltHeld = input.skillUlt), () => this.blueUltHeld);
  }

  /** 红色方 (玩家B) 大招/技能 */
  private castRed(input: NetInput): void {
    const ctx: SkillContext = { caster: this.red, target: this.blue, emitEffect: (e) => pushSkillEvent(this.events, e) };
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

  /** 地形边界夹取: 矩形边界 + 环形地图碰撞检测 + 掩体碰撞 (v0.75.0) */
  private clampHero(hero: Hero): void {
    hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
    hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
    clampRingPosition(this.map, hero.pos);
    clampObstacles(this.map, hero.pos);
  }
}

/**
 * 权威 2v2 对局模拟器: 4 英雄 (全局索引 0-3: [蓝0,蓝1,红0,红1]), 槽位序
 * 每 tick: 收集 4 输入 → 切目标信号 → 按锁定目标施放技能/普攻 → 队伍 10 分制击杀
 * 对齐 Rust TeamSession / TeamMatch
 */
export class TeamSim {
  readonly heroes: Hero[] = [];
  readonly match = new TeamMatch(10); // 2v2: 队伍先 10 分获胜
  /** 本 tick 产生的协议事件 (随快照广播; 2v2 全量视角不翻转) */
  readonly events: NetEvent[] = [];

  private readonly map: MapDef;
  private readonly pickups: PickupManager;
  /** 手动锁定的敌人索引 (null=自动最近; 对齐 Rust lock) */
  private lock: (number | null)[] = [null, null, null, null];
  private prevUltHeld: boolean[] = [false, false, false, false];
  /** 每英雄最后攻击者 (击杀归属=最后一击者) */
  private lastAttacker: number[] = [-1, -1, -1, -1];
  /** 每英雄累计实际承受伤害 (队伍总伤害统计, 跨复活累计) */
  private damageTaken: number[] = [0, 0, 0, 0];
  private introTimer = 0;
  private hitStop = 0;
  private graceRemaining = 0;

  constructor(heroIds: [HeroId, HeroId, HeroId, HeroId], mapId: MapId = 'standard') {
    this.map = mapId === 'ring' ? createRingArenaMap() : mapId === 'epoch' ? createEpochRiftMap() : createStandardMap();
    const teams: ('blue' | 'red')[] = ['blue', 'blue', 'red', 'red'];
    // 出生点: 同队并排, 蓝左红右 (对齐 Rust TeamSession::new spawns)
    const spawns = [
      { x: this.map.blueSpawn.x - 120, y: this.map.blueSpawn.y },
      { x: this.map.blueSpawn.x + 120, y: this.map.blueSpawn.y },
      { x: this.map.redSpawn.x - 120, y: this.map.redSpawn.y },
      { x: this.map.redSpawn.x + 120, y: this.map.redSpawn.y },
    ];
    for (let i = 0; i < 4; i++) {
      const hero = new Hero(HEROES[heroIds[i]], teams[i], spawns[i]);
      const idx = i;
      // v0.75.0 掩体 LOS (2v2 同 1v1 逻辑)
      hero.losBlocked = (ax: number, ay: number, bx: number, by: number): boolean =>
        segmentBlockedByObstacle(this.map, ax, ay, bx, by);
      hero.onDamaged = (dmg, kind) => {
        if (kind === 'hit') {
          const big = dmg >= 70;
          this.hitStop = Math.max(this.hitStop, big ? 0.06 : 0.035);
        }
        // hit/dot 都累计队伍总伤害 + 广播飘字 (team=受害者队伍, 全量视角不翻转)
        this.damageTaken[idx] += dmg;
        this.events.push({ type: 'popup', pos: { x: hero.pos.x, y: hero.pos.y }, dmg, kind, heal: false, team: hero.team });
      };
      // 普攻命中 → attack 事件 (蓝方=player, 红方=enemy)
      hero.onAttack = (empowered) => this.events.push({ type: 'attack', side: idx < 2 ? 'player' : 'enemy', empowered: !!empowered });
      this.heroes.push(hero);
    }
    this.pickups = new PickupManager(this.map);
  }

  get done(): boolean { return this.match.winner !== null; }
  get winner(): 'blue' | 'red' | 'draw' | null { return this.match.winner; }
  get timeLeft(): number { return this.match.remainingTime; }
  /** 队伍击杀 [蓝, 红] */
  get teamScores(): [number, number] { return [this.match.blueKills, this.match.redKills]; }
  /** 个人击杀 [槽0..3] */
  get personalKills(): number[] { return [...this.match.personalKills]; }
  /** 队伍总伤害 [蓝, 红]: 蓝队造成 = 红方两英雄承受之和 */
  get totalDamage(): [number, number] {
    return [this.damageTaken[2] + this.damageTaken[3], this.damageTaken[0] + this.damageTaken[1]];
  }
  get pickupList(): { pos: { x: number; y: number }; isSuper: boolean }[] {
    return this.pickups.pickups.filter((p) => !p.consumed).map((p) => ({ pos: { x: p.pos.x, y: p.pos.y }, isSuper: !!p.isSuper }));
  }

  setGrace(seconds: number): void { this.graceRemaining = seconds; }
  get inGrace(): boolean { return this.graceRemaining > 0; }

  /** 推进一个固定步长; inputs[i] = null → 输入置零 (掉线英雄原地冻结) */
  step(dt: number, inputs: (NetInput | null)[]): void {
    this.events.length = 0;
    if (this.graceRemaining > 0) return;
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      return;
    }
    this.introTimer += dt;
    if (this.introTimer < INTRO_END) return;

    // 1. 切目标信号 (更新手动锁定)
    for (let i = 0; i < 4; i++) {
      const inp = inputs[i];
      if (inp?.switchTarget) this.switchLock(i);
    }
    // 2. 解析本帧锁定目标 → 同步普攻目标 (attackTarget 携带锁定目标位置, 快照数据源)
    const locks = this.resolveAllLocks();
    for (let i = 0; i < 4; i++) {
      const t = locks[i];
      if (t !== null) {
        const victim = this.heroes[t];
        this.heroes[i].attackTarget = {
          pos: victim.pos,
          takeDamage: (dmg: number) => {
            this.lastAttacker[t] = i;
            victim.takeDamage(dmg);
          },
        };
      } else {
        this.heroes[i].attackTarget = null;
      }
    }
    // 3. 技能释放 + 英雄推进 (每个英雄按自己锁定目标施放)
    for (let i = 0; i < 4; i++) {
      const input = inputs[i] ?? emptyInput();
      const t = locks[i];
      const target = t !== null ? this.heroes[t] : null;
      const markHit = (): void => { if (t !== null) this.lastAttacker[t] = i; };
      const ctx: SkillContext = { caster: this.heroes[i], target, emitEffect: (e) => pushSkillEvent(this.events, e) };
      if (input.skill1 && SkillExecutor.cast(0, ctx)) markHit();
      if (input.skill2 && SkillExecutor.cast(1, ctx)) markHit();
      // 大招: 方向型=按住瞄准松开释放; 非方向型=按下即释放
      const ultDef = this.heroes[i].def.skills[2];
      if (ultDef?.directional) {
        this.heroes[i].aimingUlt = input.skillUlt;
        if (this.prevUltHeld[i] && !input.skillUlt) {
          if (SkillExecutor.cast(2, ctx)) markHit();
        }
        this.prevUltHeld[i] = input.skillUlt;
      } else if (input.skillUlt) {
        if (SkillExecutor.cast(2, ctx)) markHit();
      }
      this.heroes[i].tick(dt, input);
    }
    // 4. 被动/持续效果 (灼烧/治疗/噬血)
    for (let i = 0; i < 4; i++) SkillExecutor.tickPassives(this.heroes[i], dt);
    // 5. 边界限制
    for (let i = 0; i < 4; i++) this.clampHero(this.heroes[i]);
    // 6. 血包 (4 英雄)
    this.pickups.tick(this.heroes, (_hero, eff) => pushPickupEvents(this.events, eff), dt);
    // 7. 死亡复活
    for (let i = 0; i < 4; i++) {
      if (this.heroes[i].state === 'dead' && this.heroes[i].respawnTimer <= 0) {
        this.heroes[i].respawn(i < 2 ? this.map.blueSpawn : this.map.redSpawn);
      }
    }
    // 8. 击杀检测 + 队伍比分
    if (!this.match.winner) {
      this.match.tick(this.heroes, this.lastAttacker, this.damageTaken, (k) => {
        const killerSide = k.killerIdx >= 0 && k.killerIdx < 2 ? 'player' : 'enemy';
        const killerName = k.killerIdx >= 0 && k.killerIdx < 4 ? this.heroes[k.killerIdx].def.name : '敌方';
        const victimName = this.heroes[k.victimIdx].def.name;
        this.events.push({ type: 'kill', killerSide, killerName, victimName });
      }, dt);
    }
  }

  /** 解析全部英雄本帧锁定目标 (手动锁定存活则保持; 否则自动最近) */
  private resolveAllLocks(): (number | null)[] {
    const locks: (number | null)[] = [null, null, null, null];
    for (let i = 0; i < 4; i++) locks[i] = this.resolveTarget(i);
    return locks;
  }

  private resolveTarget(i: number): number | null {
    const lock = this.lock[i];
    if (lock !== null && lock >= 0 && lock < 4 && this.heroes[lock].state === 'alive') return lock;
    return this.nearestEnemy(i);
  }

  private nearestEnemy(i: number): number | null {
    const me = this.heroes[i];
    const enemies: number[] = i < 2 ? [2, 3] : [0, 1];
    let best: number | null = null;
    let bestD = Infinity;
    for (const e of enemies) {
      if (this.heroes[e].state !== 'alive') continue;
      const d = Math.hypot(this.heroes[e].pos.x - me.pos.x, this.heroes[e].pos.y - me.pos.y);
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }

  /** 切换锁定到另一个存活的敌方英雄 (手动优先; 目标死亡后回自动最近) */
  private switchLock(i: number): void {
    const enemies: number[] = i < 2 ? [2, 3] : [0, 1];
    const cur = this.lock[i];
    const alive = enemies.filter((e) => this.heroes[e].state === 'alive');
    if (alive.length === 0) {
      this.lock[i] = null;
      return;
    }
    const other = alive.find((e) => e !== cur);
    this.lock[i] = other !== undefined ? other : alive[0];
  }

  private clampHero(hero: Hero): void {
    hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
    hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
    clampRingPosition(this.map, hero.pos);
  }
}

/** Hero → NetHeroSnap (服务器快照构造, 对齐 Rust hero_snapshot) */
export function heroSnapshot(h: Hero): NetHeroSnap {
  return {
    id: h.id,
    name: h.def.name,
    pos: { x: h.pos.x, y: h.pos.y },
    facing: h.facing,
    hp: Math.round(h.hp),
    maxHp: h.maxHp,
    state: h.state,
    shield: Math.round(h.shield),
    shieldMax: h.shieldMax,
    skillCooldowns: [...h.skillCooldowns] as [number, number, number],
    aimingUlt: h.aimingUlt,
    attackIntent: h.attackIntent,
    empoweredAttack: h._empoweredAttack,
    invincible: h.invincible,
    invisible: h.invisible,
    attackTarget: h.attackTarget ? { x: h.attackTarget.pos.x, y: h.attackTarget.pos.y } : null,
  };
}
