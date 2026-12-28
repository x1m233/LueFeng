// 1v1 对局编排 (共享核心) — 单机/训练 (TSMatch) 与联机权威 (MatchSim) 共用同一份
// 2026-12-28 统一: 原 server/src/sim.ts MatchSim 的 step 编排上提至此; 差异只通过策略注入, 不再有第二套编排。
//
// 逐帧顺序 (两端完全一致):
//   事件清空 → 命中顿帧 → 目标选择(对方真身+对方召唤物)与幻心加成 → 入场冻结 → 双方施法 → 红方输入
//   → 双方 tick → 被动/持续 → 召唤物 → 地形/掩体夹取 → 死亡复活 → 血包 → 击杀/胜负 → 模式钩子
//
// 模式差异 (全部显式传入, 见 Match1v1Options):
//   introEnd   入场冻结时长 (联机 INTRO_END=3.1s; 单机/训练 0)
//   hitStop    命中顿帧 (联机开: ≥70 → 0.06s, 否则 0.035s; 单机/训练关)
//   redRespawn 红方是否走复活倒计时 (单机木桩 false → 由 afterMatchTick 复位)
//   onPickup   血包事件风格 (联机 pickup 事件; 单机 skill(heal)+popup(heal))
//   redInput   红方输入源 (联机=网络帧; 单机=TeamAI / 木桩空输入)
//   onBlueBasicHit / onHeroDamaged / afterHeroTick / afterMatchTick → 训练营统计与规则扩展点
//
// 纯逻辑: 无渲染、无 DOM; 事件写入构造时传入的共享数组 (本类每帧开头清空)。

import { Hero, type DamageKind } from './Hero';
import { SkillExecutor } from './Skills';
import type { SkillContext, SkillEffectData } from './Skills';
import { Match } from './Match';
import { clampRingPosition, clampObstacles, segmentBlockedByObstacle } from './MapDef';
import type { MapDef } from './MapDef';
import { PickupManager } from './Pickups';
import type { PickupEffectData } from './Pickups';
import { SummonManager, type SummonCreateOpts } from './Summons';
import { pushSkillEvent } from './TeamSim';
import type { WasmEvent, WasmInput } from './SimTypes';

/** 红方每帧输入来源 (联机=直接传输入; 单机=AI/木桩按帧计算) */
export type RedInputSource =
  | WasmInput
  | ((dt: number, ctx: { target: Hero | null; pickups: { x: number; y: number; isSuper: boolean }[] }) => WasmInput);

export interface Match1v1Options {
  map: MapDef;
  /** 蓝方 (单机=玩家渲染镜像, 联机=新建) */
  blue: Hero;
  red: Hero;
  /** 事件输出数组 (本类持有引用: 每帧开头清空; 与 adapter 共享) */
  events: WasmEvent[];
  /** 入场冻结时长 (秒), 0 = 无 */
  introEnd?: number;
  /** 是否启用命中顿帧 (仅 hit; 灼烧 dot / 静默 silent 不触发) */
  hitStop?: boolean;
  /** 先到 N 杀获胜 (默认 3; 训练营传 MAX_SAFE_INTEGER) */
  killToWin?: number;
  /** 红方是否走死亡倒计时复活 (默认 true; 木桩传 false) */
  redRespawn?: boolean;
  /** 血包拾取事件 (两端事件格式不同, 由 adapter 注入) */
  onPickup: (hero: Hero, eff: PickupEffectData) => void;
  /** 蓝方普攻实际结算伤害前回调 (训练统计区分普攻命中) */
  onBlueBasicHit?: (victim: Hero) => void;
  /** 任意英雄 onDamaged 之后回调 (训练统计) */
  onHeroDamaged?: (hero: Hero, dmg: number, kind: DamageKind) => void;
  /** 双方 tick 之后、被动之前回调 (训练营无限冷却) */
  afterHeroTick?: () => void;
  /** Match.tick 之后回调 (训练营封顶计时/清 winner/木桩复位) */
  afterMatchTick?: (match: Match) => void;
}

export class Match1v1 {
  readonly map: MapDef;
  readonly blue: Hero;
  readonly red: Hero;
  readonly match: Match;
  /** 事件输出数组 (与 adapter 共享引用; 每帧开头清空) */
  readonly events: WasmEvent[];
  /** 召唤物 (刘泽中幻术: 分身/假身; 事件写入 events) */
  readonly summons: SummonManager<WasmEvent>;

  /** 剩余命中顿帧 (秒) — adapter 可读/清零 (测试归一化/诊断) */
  hitStopLeft = 0;

  private readonly pickups: PickupManager;
  private readonly introEnd: number;
  private readonly hitStopEnabled: boolean;
  private readonly redRespawn: boolean;
  private readonly onPickup: (hero: Hero, eff: PickupEffectData) => void;
  private readonly onBlueBasicHit?: (victim: Hero) => void;
  private readonly onHeroDamaged?: (hero: Hero, dmg: number, kind: DamageKind) => void;
  private readonly afterHeroTick?: () => void;
  private readonly afterMatchTick?: (match: Match) => void;

  private introTimer = 0;
  private blueUltHeld = false;
  private redUltHeld = false;

  constructor(o: Match1v1Options) {
    this.map = o.map;
    this.blue = o.blue;
    this.red = o.red;
    this.events = o.events;
    this.match = new Match(o.killToWin ?? 3);
    this.summons = new SummonManager<WasmEvent>(this.events);
    this.pickups = new PickupManager(this.map);
    this.introEnd = o.introEnd ?? 0;
    this.hitStopEnabled = !!o.hitStop;
    this.redRespawn = o.redRespawn ?? true;
    this.onPickup = o.onPickup;
    this.onBlueBasicHit = o.onBlueBasicHit;
    this.onHeroDamaged = o.onHeroDamaged;
    this.afterHeroTick = o.afterHeroTick;
    this.afterMatchTick = o.afterMatchTick;

    // 掩体 LOS: 普攻被掩体截断则命中失败 (双端同逻辑)
    const los = (ax: number, ay: number, bx: number, by: number): boolean =>
      segmentBlockedByObstacle(this.map, ax, ay, bx, by);
    this.blue.losBlocked = los;
    this.red.losBlocked = los;

    // 普攻目标互指 (首帧前占位; 每帧按最近存活目标刷新, 见 step)
    this.blue.attackTarget = this.wrapTarget(this.red, true);
    this.red.attackTarget = this.wrapTarget(this.blue, false);

    // 命中顿帧 (打击感, 仅联机开) + 伤害飘字 (hit/dot 都广播; Hero.takeDamage 已过滤 silent)
    const onDamaged = (hero: Hero, team: 'blue' | 'red') => (dmg: number, kind: DamageKind): void => {
      if (this.hitStopEnabled && kind === 'hit') {
        this.hitStopLeft = Math.max(this.hitStopLeft, dmg >= 70 ? 0.06 : 0.035);
      }
      if (kind === 'hit' || kind === 'dot') {
        this.events.push({ type: 'popup', pos: { x: hero.pos.x, y: hero.pos.y }, dmg, kind, heal: false, team });
      }
      this.onHeroDamaged?.(hero, dmg, kind);
    };
    this.blue.onDamaged = onDamaged(this.blue, 'blue');
    this.red.onDamaged = onDamaged(this.red, 'red');
    // 普攻命中 → attack 事件 (蓝方视角 side)
    this.blue.onAttack = (empowered) => this.events.push({ type: 'attack', side: 'player', empowered: !!empowered });
    this.red.onAttack = (empowered) => this.events.push({ type: 'attack', side: 'enemy', empowered: !!empowered });

    // 召唤物受击顿帧 (仅 hit 触发; 单机/训练关 → hitStopEnabled=false 时无操作)
    this.summons.onSummonHit = (dmg, kind) => {
      if (this.hitStopEnabled && kind === 'hit') {
        this.hitStopLeft = Math.max(this.hitStopLeft, dmg >= 70 ? 0.06 : 0.035);
      }
    };
  }

  /** 当前血包列表 (未消耗; 供快照/渲染读取) */
  get pickupList(): { pos: { x: number; y: number }; isSuper: boolean }[] {
    return this.pickups.pickups.filter((p) => !p.consumed).map((p) => ({ pos: { x: p.pos.x, y: p.pos.y }, isSuper: !!p.isSuper }));
  }

  /** 推进一个固定步长 (dt 秒); 事件写入共享 events 数组 */
  step(dt: number, blueInput: WasmInput, redInput: RedInputSource): void {
    this.events.length = 0;
    // 命中顿帧: 冻结模拟推进 (打击感), 输入暂缓
    if (this.hitStopLeft > 0) {
      this.hitStopLeft -= dt;
      return;
    }

    // 1. 目标选择 (刘泽中幻术: 召唤物进候选 — 假身可骗掉对方普攻/技能锁定); 双方同规则
    const blueTarget = this.nearestTarget([this.red, ...this.summons.byTeam('red').map((s) => s.hero)], this.blue);
    const redTarget = this.nearestTarget([this.blue, ...this.summons.byTeam('blue').map((s) => s.hero)], this.red);
    this.blue.attackTarget = blueTarget ? this.wrapTarget(blueTarget, true) : null;
    this.red.attackTarget = redTarget ? this.wrapTarget(redTarget, false) : null;
    // 2. 被动「幻心」(刘泽中): 召唤物在场本体伤害 +12% (双方同规则)
    this.blue._summonBonus = this.summons.hasActive(this.blue) ? 0.12 : 0;
    this.red._summonBonus = this.summons.hasActive(this.red) ? 0.12 : 0;

    // 3. 入场冻结: 双方冲刺进场阶段不推进战斗 (不计时也不刷血包; 客户端同步播放入场动画)
    if (this.introEnd > 0) {
      this.introTimer += dt;
      if (this.introTimer < this.introEnd) return;
    }

    // 4. 蓝方技能释放
    this.cast(this.blue, this.red, blueInput, this.blueUltHeld, (v) => { this.blueUltHeld = v; });
    // 5. 红方输入 (网络帧 / AI / 木桩空输入) + 红方技能释放
    const rIn: WasmInput = typeof redInput === 'function'
      ? redInput(dt, {
          target: redTarget,
          pickups: this.pickups.pickups.filter((p) => !p.consumed).map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: !!p.isSuper })),
        })
      : redInput;
    this.cast(this.red, this.blue, rIn, this.redUltHeld, (v) => { this.redUltHeld = v; });

    // 6. 英雄推进 (移动/普攻/受击/冷却)
    this.blue.tick(dt, blueInput);
    this.red.tick(dt, rIn);
    this.afterHeroTick?.();

    // 7. 被动/持续效果 (灼烧/治疗/噬血)
    SkillExecutor.tickPassives(this.blue, dt);
    SkillExecutor.tickPassives(this.red, dt);
    // 8. 召唤物推进 (分身追击攻击 / 假身站桩 / 生命倒计时 / 受击计数)
    this.summons.tick(dt);

    // 9. 地形边界夹取: 矩形边界 + 环形地图碰撞 + 掩体碰撞 (真身 + 召唤物)
    this.clampHero(this.blue);
    this.clampHero(this.red);
    for (const s of this.summons.list) this.clampHero(s.hero);

    // 10. 死亡复活 (倒计时归零 → 回出生点满血复活)
    if (this.blue.state === 'dead' && this.blue.respawnTimer <= 0) this.blue.respawn(this.map.blueSpawn);
    if (this.redRespawn && this.red.state === 'dead' && this.red.respawnTimer <= 0) this.red.respawn(this.map.redSpawn);

    // 11. 血包系统: 刷新 + 拾取检测
    this.pickups.tick([this.blue, this.red], this.onPickup, dt);

    // 12. 击杀检测 + 胜负判定
    if (!this.match.winner) {
      this.match.tick(this.blue, this.red, (e) => {
        this.events.push({ type: 'kill', killerSide: e.killer, killerName: e.killerHero.def.name, victimName: e.victim.def.name });
      }, dt);
    }
    // 13. 模式钩子 (训练营: 封顶计时/清 winner/木桩复位)
    this.afterMatchTick?.(this.match);
  }

  /** 技能释放: 大招方向型=按住瞄准松开释放 (武小钧大招), 非方向型=按下即释放 */
  private cast(hero: Hero, opponent: Hero, input: WasmInput, held: boolean, setHeld: (v: boolean) => void): void {
    const ctx: SkillContext = {
      caster: hero,
      target: opponent,
      escapeDir: { x: input.moveX, y: input.moveY }, // v0.97.3 刘泽中二技能逃跑方向=摇杆方向
      emitEffect: (e: SkillEffectData) => pushSkillEvent(this.events, e),
      emitSummon: (o: SummonCreateOpts) => this.summons.create(hero, o),
    };
    if (input.skill1) SkillExecutor.cast(0, ctx);
    if (input.skill2) SkillExecutor.cast(1, ctx);
    const ultDef = hero.def.skills[2];
    if (ultDef?.directional) {
      hero.aimingUlt = input.skillUlt;
      if (held && !input.skillUlt) SkillExecutor.cast(2, ctx);
      setHeld(input.skillUlt);
    } else if (input.skillUlt) {
      SkillExecutor.cast(2, ctx);
    }
  }

  /** 候选里最近的存活目标 (刘泽中幻术: 真身 + 召唤物) */
  private nearestTarget(cands: Hero[], me: Hero): Hero | null {
    let best: Hero | null = null;
    let bestD = Infinity;
    for (const c of cands) {
      if (c.state !== 'alive') continue;
      const d = Math.hypot(c.pos.x - me.pos.x, c.pos.y - me.pos.y);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  /** 普攻目标包装: 蓝方普攻先触发训练统计回调再结算伤害 */
  private wrapTarget(victim: Hero, blue: boolean): { pos: { x: number; y: number }; takeDamage: (dmg: number) => void } {
    return {
      pos: victim.pos,
      takeDamage: (dmg: number) => {
        if (blue) this.onBlueBasicHit?.(victim);
        victim.takeDamage(dmg);
      },
    };
  }

  /** 地形边界夹取: 矩形边界 + 环形地图碰撞 + 掩体碰撞 */
  private clampHero(hero: Hero): void {
    hero.pos.x = Math.max(20, Math.min(this.map.width - 20, hero.pos.x));
    hero.pos.y = Math.max(20, Math.min(this.map.height - 20, hero.pos.y));
    clampRingPosition(this.map, hero.pos);
    clampObstacles(this.map, hero.pos);
  }
}