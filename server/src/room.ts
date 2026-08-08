// 对局房间 — 管理一局在线对战 (1v1 / 2v2)
// 收集输入 → 64Hz 权威模拟 (MatchSim/TeamSim) → 32Hz 快照广播 (seq 递增) → 胜负判定
// 断线宽限 (GRACE_MS=15s): 掉线进入冻结, peer_left 通知对方, 期满判负 (重连恢复)
// 对齐 Rust room.rs: 1v1 Duel / 2v2 Team 双会话, mode 分支并存
import { WebSocket } from 'ws';
import { MatchSim, TeamSim, emptyInput, heroSnapshot } from './sim';
import type { NetInput } from './sim';
import type { HeroId } from '../../src/core/types';
import type { MapId } from '../../src/core/MapDef';
import type { NetEvent, NetGameSnap, NetMatchHero, NetRoomPlayer, NetSnap2v2, S2C } from '../../src/net/protocol';

const TICK_MS = 1000 / 64; // 64Hz 权威模拟
/** 快照广播: 每 N tick 一次 (64Hz → 32Hz) */
const SNAPSHOT_EVERY_TICKS = 2;

/** 断线重连宽限期 (ms): 从服务器判定掉线起算, 期满判负 */
export const GRACE_MS = 15_000;

export interface RoomPlayer {
  id: number;
  ws: WebSocket;
  name: string;
  heroId: HeroId;
  slot: number;
  lastSeen: number;
  disconnected: boolean;
}

/** 1v1 快照按红方视角翻转事件 (对齐 Rust flip_event: 名字互换 + team/side 翻转; pickup 不变) */
function flipEvent(e: NetEvent): NetEvent {
  switch (e.type) {
    case 'skill':
    case 'popup':
      return { ...e, team: e.team === 'blue' ? 'red' : 'blue' };
    case 'kill':
      return {
        ...e,
        killerSide: e.killerSide === 'player' ? 'enemy' : 'player',
        killerName: e.victimName,
        victimName: e.killerName,
      };
    case 'attack':
      return { ...e, side: e.side === 'player' ? 'enemy' : 'player' };
    default:
      return e;
  }
}

export class Room {
  readonly id: string;
  readonly mode: '1v1' | '2v2';
  readonly mapId: MapId;
  /** 槽位: 1v1 [蓝,红]; 2v2 [蓝0,蓝1,红0,红1] */
  players: (RoomPlayer | null)[] = [null, null, null, null];

  private sim: MatchSim | TeamSim | null = null;
  private inputs: (NetInput | null)[] = [null, null, null, null];
  private seq = 0;
  private tickCount = 0;
  private pendingEvents: NetEvent[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 掉线宽限: slot → 掉线时刻 (ms); 冻结对局, 期满判负 */
  private grace = new Map<number, number>();

  started = false;
  ended = false;
  /** 对局结束回调 (matchmaking 用于清理会话/广播玩家列表) */
  onEnd?: (room: Room) => void;

  constructor(id: string, mapId: MapId, host: RoomPlayer, mode: '1v1' | '2v2') {
    this.id = id;
    this.mapId = mapId;
    this.mode = mode;
    host.slot = 0;
    this.players[0] = host;
  }

  capacity(): number { return this.mode === '2v2' ? 4 : 2; }

  /** 加入玩家 (1v1: 槽 1 红; 2v2 交替分队: 槽 2(红A) → 槽 1(蓝B) → 槽 3(红B)); 满返回 null */
  addPlayer(p: RoomPlayer): number | null {
    const order: number[] = this.mode === '2v2' ? [2, 1, 3] : [1];
    for (const i of order) {
      if (!this.players[i]) {
        p.slot = i;
        this.players[i] = p;
        return i;
      }
    }
    return null;
  }

  isFull(): boolean {
    return this.players.filter((p) => p !== null).length >= this.capacity();
  }

  /** 开局: 构造权威模拟 + 下发 match_start + 启动 64Hz tick */
  start(): void {
    if (this.started) return;
    if (this.mode === '2v2') {
      const ids = this.players.map((p) => (p ? p.heroId : ('wuxiaojun' as HeroId))) as [HeroId, HeroId, HeroId, HeroId];
      this.sim = new TeamSim(ids, this.mapId);
    } else {
      const h0 = this.players[0]?.heroId ?? 'wuxiaojun';
      const h1 = this.players[1]?.heroId ?? 'huyufan';
      this.sim = new MatchSim(h0, h1, this.mapId);
    }
    this.started = true;
    // 重置双方保活计时: 房主等待期可能已超 6s, 开局后从零计时 (否则开局即被扫描判掉线)
    for (const p of this.players) if (p) p.lastSeen = Date.now();
    // 每玩家视角: 1v1 个性化 (playerHeroId/enemyHeroId); 2v2 全量 heroes + me
    for (let i = 0; i < 4; i++) {
      if (this.players[i]) this.sendTo(i, this.buildStartMsg(i));
    }
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** 接收玩家输入 (由 matchmaking 转发; 掉线玩家输入置零) */
  setInput(slot: number, input: NetInput): void {
    if (slot < 0 || slot > 3 || !this.players[slot] || this.ended) return;
    this.inputs[slot] = { ...input };
    this.players[slot]!.lastSeen = Date.now();
  }

  /** 广播给在线玩家 */
  broadcast(msg: S2C): void {
    for (const p of this.players) {
      if (p && !p.disconnected) this.sendTo(p.slot, msg);
    }
  }

  /** 房间成员列表 (room_update 数据) */
  roomPlayers(): NetRoomPlayer[] {
    const out: NetRoomPlayer[] = [];
    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      if (p) out.push({ name: p.name, heroId: p.heroId, slot: i });
    }
    return out;
  }

  /** 判定掉线 → 进入宽限冻结 + 通知对方 (matchmaking 调用: WS 断开 / 6s 无消息) */
  onPlayerDisconnect(slot: number): void {
    if (this.ended || this.grace.has(slot)) return;
    this.grace.set(slot, Date.now());
    const p = this.players[slot];
    if (p) p.disconnected = true;
    this.notifyPeerLeft(slot);
  }

  /** 掉线方重连认领 → 解冻 + 重发 match_start 与全量快照 */
  onPlayerReconnect(slot: number, ws: WebSocket): void {
    const p = this.players[slot];
    if (!p) return;
    p.ws = ws;
    p.disconnected = false;
    this.grace.delete(slot);
    this.sendTo(slot, this.buildStartMsg(slot));
    this.sendTo(slot, this.buildStateMsg(slot));
  }

  /** 64Hz 权威 tick */
  private tick(): void {
    if (this.ended || !this.sim) return;

    // 断线宽限: 冻结对局 (状态停在掉线时刻), 向在线方继续广播快照 (活性信号)
    if (this.grace.size > 0) {
      const now = Date.now();
      // 全员掉线 → 直接平局 (无意义消耗资源)
      if (this.grace.size >= this.players.filter((p) => p !== null).length) {
        this.finish('draw');
        return;
      }
      // 单方掉线: 宽限期满判负 (掉线方判负, 比分保留)
      for (const [slot, at] of this.grace) {
        if (now - at > GRACE_MS) {
          this.finishForDisconnect(slot);
          return;
        }
      }
      // 冻结中: 继续向在线方广播快照 (活性信号, 防 3s watchdog 误判失联)
      this.broadcastState();
      return;
    }

    const dt = TICK_MS / 1000;
    if (this.mode === '2v2') {
      (this.sim as TeamSim).step(dt, this.inputs);
    } else {
      (this.sim as MatchSim).step(dt, this.inputs[0] ?? emptyInput(), this.inputs[1] ?? emptyInput());
    }
    this.seq++;
    this.tickCount++;
    this.pendingEvents.push(...this.sim.events);

    // 快照广播 (32Hz) + 本窗口事件
    if (this.tickCount % SNAPSHOT_EVERY_TICKS === 0) {
      this.broadcastState();
    }

    // 胜负判定 (正常: 1v1 3 杀 / 2v2 队伍 10 分, 超时按击杀)
    if (this.sim.done) {
      const winnerTeam = this.mode === '2v2' ? (this.sim as TeamSim).winner ?? 'draw' : this.simWinner1v1();
      this.finish(winnerTeam);
    }
  }

  private simWinner1v1(): 'blue' | 'red' | 'draw' {
    return (this.sim as MatchSim).winner ?? 'draw';
  }

  /** 对局结束统一出口: 广播 match_end + 停 tick + 通知 matchmaking */
  private finish(winnerTeam: 'blue' | 'red' | 'draw'): void {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.mode === '2v2') {
      const sim = this.sim as TeamSim;
      const msg: S2C = {
        type: 'match_end', mode: '2v2', winner: winnerTeam,
        teamScores: sim.teamScores,
        totalDamage: sim.totalDamage,
        kills: sim.personalKills,
      };
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p || p.disconnected) continue;
        this.sendTo(i, msg);
      }
    } else {
      // 1v1: 按玩家视角个性化 (槽0 蓝=player 视角; 槽1 红=player 视角, 胜者/比分翻转)
      const sim = this.sim as MatchSim;
      const pk = sim.match.playerKills;
      const ek = sim.match.enemyKills;
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p || p.disconnected || i >= 2) continue;
        const winner = i === 0
          ? (winnerTeam === 'blue' ? 'player' : winnerTeam === 'red' ? 'enemy' : 'draw')
          : (winnerTeam === 'blue' ? 'enemy' : winnerTeam === 'red' ? 'player' : 'draw');
        const playerKills = i === 0 ? pk : ek;
        const enemyKills = i === 0 ? ek : pk;
        this.sendTo(i, { type: 'match_end', mode: '1v1', winner, playerKills, enemyKills });
      }
    }
    this.onEnd?.(this);
  }

  /** 宽限期满判负: 掉线者判负, 存活者胜 (2v2 掉线者队伍判负) */
  private finishForDisconnect(slot: number): void {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.mode === '2v2') {
      // 掉线者队伍判负 → 对方队伍胜 (全量视角: 所有存活者收同一 winner)
      const loserTeam = slot < 2 ? 'blue' : 'red';
      const winner: 'blue' | 'red' = loserTeam === 'blue' ? 'red' : 'blue';
      const sim = this.sim as TeamSim;
      const msg: S2C = {
        type: 'match_end', mode: '2v2', winner,
        teamScores: sim.teamScores,
        totalDamage: sim.totalDamage,
        kills: sim.personalKills,
      };
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p || p.disconnected) continue;
        this.sendTo(i, msg);
      }
    } else {
      // 1v1: 存活者视角恒胜 (掉线者不通知)
      const sim = this.sim as MatchSim;
      const pk = sim.match.playerKills;
      const ek = sim.match.enemyKills;
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p || p.disconnected || i >= 2) continue;
        const playerKills = i === 0 ? pk : ek;
        const enemyKills = i === 0 ? ek : pk;
        this.sendTo(i, { type: 'match_end', mode: '1v1', winner: 'player', playerKills, enemyKills });
      }
    }
    this.onEnd?.(this);
  }

  /** 通知其余玩家对方掉线 (2v2 区分队友/对手措辞 + 槽位) */
  private notifyPeerLeft(slot: number): void {
    const leaver = this.players[slot];
    if (!leaver) return;
    if (this.mode === '2v2') {
      for (let j = 0; j < 4; j++) {
        const p = this.players[j];
        if (!p || p.disconnected || j === slot) continue;
        const role = (j < 2) === (slot < 2) ? '你的队友' : '对手';
        this.sendTo(j, { type: 'peer_left', message: `${role} ${leaver.name} 已离开对局，等待重连…`, slot });
      }
    } else {
      const other = 1 - slot;
      const p = this.players[other];
      if (p && !p.disconnected) {
        this.sendTo(other, { type: 'peer_left', message: `${leaver.name} 已离开对局，等待重连…` });
      }
    }
  }

  /** 快照广播: 每人按自己视角个性化 (1v1 翻转 / 2v2 me), 事件随快照下发 */
  private broadcastState(): void {
    const events = this.pendingEvents;
    this.pendingEvents = [];
    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      if (!p || p.disconnected) continue;
      this.sendTo(i, this.buildStateMsg(i, events));
    }
  }

  /** 构造某玩家视角的 state 消息 (events 缺省 = 认领重发, 不附带事件) */
  private buildStateMsg(slot: number, events?: NetEvent[]): S2C {
    const seq = this.seq;
    if (this.mode === '2v2') {
      const sim = this.sim as TeamSim;
      const snap2v2: NetSnap2v2 = {
        heroes: sim.heroes.map((h) => heroSnapshot(h)),
        me: slot,
        teamScores: sim.teamScores,
        totalDamage: sim.totalDamage,
        timeLeft: sim.timeLeft,
        winner: sim.winner,
        pickups: sim.pickupList,
      };
      // 2v2: 事件全量下发不翻转 (事件已带 team/side 语义)
      return { type: 'state', mode: '2v2', snap2v2, seq, events: events ?? [] };
    }
    const sim = this.sim as MatchSim;
    const blue = heroSnapshot(sim.blue);
    const red = heroSnapshot(sim.red);
    const winner0: 'player' | 'enemy' | 'draw' | null =
      sim.winner === 'blue' ? 'player' : sim.winner === 'red' ? 'enemy' : sim.winner;
    if (slot === 0) {
      const snapshot: NetGameSnap = {
        player: blue,
        enemy: red,
        playerKills: sim.match.playerKills,
        enemyKills: sim.match.enemyKills,
        timeLeft: sim.timeLeft,
        winner: winner0,
        pickups: sim.pickupList,
      };
      return { type: 'state', mode: '1v1', snapshot, seq, events: events ?? [] };
    }
    // 红方视角: player=对方, enemy=自己, 比分交换, 胜者/事件翻转
    const snapshot: NetGameSnap = {
      player: red,
      enemy: blue,
      playerKills: sim.match.enemyKills,
      enemyKills: sim.match.playerKills,
      timeLeft: sim.timeLeft,
      winner: winner0 === 'player' ? 'enemy' : winner0 === 'enemy' ? 'player' : winner0,
      pickups: sim.pickupList,
    };
    const flipped = events ? events.map(flipEvent) : [];
    return { type: 'state', mode: '1v1', snapshot, seq, events: flipped };
  }

  /** 构造某玩家视角的 match_start (1v1 个性化 / 2v2 全量 + me) */
  private buildStartMsg(slot: number): S2C {
    const mapId = this.mapId;
    if (this.mode === '2v2') {
      const heroes: NetMatchHero[] = [];
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (p) heroes.push({ playerId: p.id, name: p.name, heroId: p.heroId, team: i < 2 ? 'blue' : 'red', slot: i });
      }
      return { type: 'match_start', mapId, mode: '2v2', heroes, me: slot };
    }
    const me = this.players[slot];
    const foe = this.players[1 - slot];
    if (!me || !foe) return { type: 'match_start', mapId, mode: '1v1' };
    return { type: 'match_start', mapId, mode: '1v1', playerHeroId: me.heroId, enemyHeroId: foe.heroId, enemyName: foe.name };
  }

  private sendTo(slot: number, msg: S2C): void {
    const p = this.players[slot];
    if (!p || p.disconnected) return;
    if (p.ws.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify(msg));
  }
}
