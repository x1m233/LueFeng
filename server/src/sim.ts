// 对局模拟 — 服务器权威 (TS 实现, 单机/在线共用核心)
// 1v1: MatchSim — 薄适配层: 调用共享核心 src/core/Match1v1 (2026-12-28 编排上提, 与 TSMatch 同一份)
//      策略注入: 入场冻结 INTRO_END / 命中顿帧 / 血包 pickup 事件 / 红方输入来自网络
// 2v2: TeamSim (共享核心 src/core/TeamSim.ts, 工单-战役模式核心-AI3-20260810 上提)
// 复用共享内核 Hero / SkillExecutor / Match / MapDef / PickupManager (ADR-0001)
// 纯逻辑: 无渲染、无 DOM; 事件统一输出 NetEvent (随 state 广播)

import { Hero } from '../../src/core/Hero';
import { Match1v1 } from '../../src/core/Match1v1';
import { Match } from '../../src/core/Match';
import { createMapById } from '../../src/core/MapDef';
import type { MapId, MapDef } from '../../src/core/MapDef';
import { HEROES } from '../../src/config/heroes';
import type { HeroId } from '../../src/core/types';
import type { NetEvent } from '../../src/net/protocol';
import type { WasmEvent } from '../../src/core/SimTypes';
import type { SummonManager } from '../../src/core/Summons';
// 2v2 共享核心 (上提): TeamSim/TeamMatch/heroSnapshot/事件辅助/输入类型
import { pushPickupEvents, INTRO_END } from '../../src/core/TeamSim';
import type { NetInput } from '../../src/core/TeamSim';

// re-export 共享 2v2 核心 — room.ts 等服务器模块继续从 './sim' 引入 (行为零变化)
export { TeamSim, TeamMatch, emptyInput, heroSnapshot, INTRO_END, type NetInput, type TeamKill } from '../../src/core/TeamSim';

/** 权威 1v1 对局模拟器: 每 tick 用双方最新输入推进 (编排见 src/core/Match1v1, 与单机 TSMatch 同源) */
export class MatchSim {
  readonly blue: Hero;
  readonly red: Hero;
  readonly match: Match; // 1v1: 先 3 杀获胜
  /** 本 tick 产生的协议事件 (由 room 随快照广播; 与共享核心共享引用, 每步开头清空) */
  readonly events: NetEvent[] = [];
  /** 召唤物 (刘泽中幻术 v0.95.0: 分身/假身; 事件写入 events) */
  readonly summons: SummonManager<WasmEvent>;

  private readonly core: Match1v1;
  private readonly map: MapDef;

  constructor(heroBlue: HeroId, heroRed: HeroId, mapId: MapId = 'standard') {
    // 4 图统一走 createMapById (standard/ring/epoch/canyon)
    this.map = createMapById(mapId);
    this.blue = new Hero(HEROES[heroBlue], 'blue', this.map.blueSpawn);
    this.red = new Hero(HEROES[heroRed], 'red', this.map.redSpawn);
    this.core = new Match1v1({
      map: this.map,
      blue: this.blue,
      red: this.red,
      events: this.events,
      introEnd: INTRO_END, // 入场冻结 3.1s (客户端同步播放入场动画)
      hitStop: true, // 命中顿帧: 重击 ≥70 → 0.06s, 否则 0.035s (客户端随快照静止)
      killToWin: 3,
      redRespawn: true,
      onPickup: (_hero, eff) => pushPickupEvents(this.events, eff),
    });
    this.match = this.core.match;
    this.summons = this.core.summons;
  }

  /** 剩余命中顿帧 (秒) — 测试归一化/诊断用 */
  get hitStop(): number { return this.core.hitStopLeft; }
  set hitStop(v: number) { this.core.hitStopLeft = v; }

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
    return this.core.pickupList;
  }

  /** 推进一个固定步长 (dt 秒); 事件写入 this.events */
  step(dt: number, inputBlue: NetInput, inputRed: NetInput): void {
    this.core.step(dt, inputBlue, inputRed);
  }
}