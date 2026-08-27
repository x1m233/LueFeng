// 对局房间 — 管理一局在线对战 (1v1 / 2v2)
// 收集输入 → 64Hz 权威模拟 (MatchSim/TeamSim) → 32Hz 快照广播 (seq 递增) → 胜负判定
// v0.75.0 删除重连机制: 任一方退出/掉线 → 立即判负 (退出方判负, 存活方胜)
// v0.99.0 (AI-05 修复):
//   + tick 整体 try/catch (模拟异常不再穿透 setInterval 打崩进程)
//   + 槽位回填: addPlayer 取第一个空槽 (此前房主离开后房间永不满员)
//   + 1v1 退出/掉线者收到 winner='enemy' (此前被告知"你赢了")
//   + 快照广播背压检查 (慢客户端积压保护)
//   + 诊断日志 G60_DIAG 开关 + 死代码清理 (broadcast)
import { WebSocket } from 'ws';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { MatchSim, TeamSim, emptyInput, heroSnapshot } from './sim';
import type { NetInput } from './sim';
import type { HeroId } from '../../src/core/types';
import type { MapId } from '../../src/core/MapDef';
import type { NetEvent, NetGameSnap, NetMatchHero, NetRoomPlayer, NetSnap2v2, S2C } from '../../src/net/protocol';

/** v5 战绩: 单玩家一局的落库数据 (Room.finish 计算, matchmaking.onRoomEnd 写入) */
export interface MatchRecord {
  userId: number | null;
  mode: '1v1' | '2v2';
  heroId: HeroId;
  result: 'win' | 'lose' | 'draw';
  kills: number;
  /** v1.2.7 K·D: 本局死亡数 */
  deaths: number;
}

const TICK_MS = 1000 / 64; // 64Hz 权威模拟
/** 快照广播: 每 N tick 一次 (64Hz → 32Hz) */
const SNAPSHOT_EVERY_TICKS = 2;
/** 发送背压: 慢客户端积压超 512KB 跳过本帧快照 (下一帧继续, v0.99.0) */
const MAX_BUFFERED = 512 * 1024;

/** v0.94.9-diag: 诊断日志 — G60_DIAG=1 才启用 (默认关, 生产不再同步写盘阻塞事件循环) */
const DIAG_ENABLED = process.env.G60_DIAG === '1';
function diag(msg: string): void {
  if (!DIAG_ENABLED) return;
  try {
    const f = 'C:/wwwroot/game60/server/diag.log';
    try { if (statSync(f).size > 5 * 1024 * 1024) writeFileSync(f, ''); } catch { /* 不存在/读不到 */ }
    appendFileSync(f, `[${new Date().toISOString()}] ${msg}\n`);
  } catch { /* ignore */ }
}

export interface RoomPlayer {
  id: number;
  ws: WebSocket;
  name: string;
  heroId: HeroId;
  slot: number;
  lastSeen: number;
  /** v5 战绩: users.id (未登录玩家为 null, 不计战绩) */
  userId: number | null;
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

  started = false;
  ended = false;
  /** 对局结束回调 (matchmaking 用于清理会话/广播玩家列表) */
  onEnd?: (room: Room) => void;
  /** v5 战绩: finish 时算好的每玩家落库记录 (供 onEnd 读取, 非登录玩家为 null userId) */
  lastRecords: MatchRecord[] = [];

  constructor(id: string, mapId: MapId, host: RoomPlayer, mode: '1v1' | '2v2') {
    this.id = id;
    this.mapId = mapId;
    this.mode = mode;
    host.slot = 0;
    this.players[0] = host;
  }

  capacity(): number { return this.mode === '2v2' ? 4 : 2; }

  /** 加入玩家: 取第一个空槽 (v0.99.0 修复 — 此前固定 [2,1,3]/[1] 顺序, 房主(槽0)离开后房间永不满员);
   *  2v2 槽位语义: 槽 0,1=蓝队, 槽 2,3=红队; 满返回 null */
  addPlayer(p: RoomPlayer): number | null {
    for (let i = 0; i < this.capacity(); i++) {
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
    diag(`START room=${this.id} mode=${this.mode} players=${this.players.map((p) => (p ? p.name + '/' + p.slot + ':' + p.heroId : 'x')).join(',')}`);
    // 重置双方保活计时: 房主等待期可能已超 6s, 开局后从零计时 (否则开局即被扫描判掉线)
    for (const p of this.players) if (p) p.lastSeen = Date.now();
    // 每玩家视角: 1v1 个性化 (playerHeroId/enemyHeroId); 2v2 全量 heroes + me
    for (let i = 0; i < 4; i++) {
      if (this.players[i]) this.sendTo(i, this.buildStartMsg(i));
    }
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** 接收玩家输入 (由 matchmaking 转发; 数值已在 gateway 卫生层钳制 — v0.99.0) */
  setInput(slot: number, input: NetInput): void {
    if (slot < 0 || slot > 3 || !this.players[slot] || this.ended) return;
    this.inputs[slot] = { ...input };
    this.players[slot]!.lastSeen = Date.now();
    // v0.94.5-diag: 技能帧到达日志 (定位「点技能没反应」: 帧到没到服务器)
    if (input.skill1 || input.skill2 || input.skillUlt) {
      diag(`INPUT room=${this.id} slot=${slot} s1=${input.skill1 ? 1 : 0} s2=${input.skill2 ? 1 : 0} ult=${input.skillUlt ? 1 : 0} atk=${input.attack ? 1 : 0}`);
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

  /** 判定掉线/退出 (matchmaking 调用: WS 断开 / 6s 无消息 / 主动离开) — v0.75.0: 立即判负, 无重连宽限 */
  onPlayerDisconnect(slot: number): void {
    if (this.ended) return;
    this.finishForDisconnect(slot);
  }

  /** 64Hz 权威 tick (v0.99.0: 整体 try/catch — 模拟异常不再穿透 setInterval 打崩进程) */
  private tick(): void {
    if (this.ended || !this.sim) return;
    try {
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

      // v0.94.5-diag: 对局心跳日志 (每秒 2 次) — 定位「进对局定格 5:00」: 看 timeLeft/seq 是否推进
      if (this.tickCount % 32 === 0) {
        const tl = (this.sim as unknown as { timeLeft?: number }).timeLeft;
        const online = this.players.filter((p) => p && p.ws.readyState === 1).length;
        diag(`tick room=${this.id} mode=${this.mode} n=${this.tickCount} seq=${this.seq} tl=${tl ?? '?'} online=${online}/${this.players.filter(Boolean).length} evt=${this.pendingEvents.length}`);
      }

      // 胜负判定 (正常: 1v1 3 杀 / 2v2 队伍 10 分, 超时按击杀)
      if (this.sim.done) {
        const winnerTeam = this.mode === '2v2' ? (this.sim as TeamSim).winner ?? 'draw' : this.simWinner1v1();
        this.finish(winnerTeam);
      }
    } catch (e) {
      console.error(`[room] tick 异常 room=${this.id}`, e);
      this.finish('draw'); // 模拟异常 → 平局收场 (对局卡死也比全服崩溃好)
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
      this.lastRecords = [];
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p) continue;
        this.sendTo(i, msg);
        const team = i < 2 ? 'blue' : 'red';
        this.lastRecords.push({
          userId: p.userId,
          mode: '2v2',
          heroId: p.heroId,
          result: winnerTeam === 'draw' ? 'draw' : winnerTeam === team ? 'win' : 'lose',
          kills: sim.personalKills[i] ?? 0,
          deaths: sim.heroes[i]?.deaths ?? 0,
        });
      }
    } else {
      // 1v1: 按玩家视角个性化 (槽0 蓝=player 视角; 槽1 红=player 视角, 胜者/比分翻转)
      const sim = this.sim as MatchSim;
      const pk = sim.match.playerKills;
      const ek = sim.match.enemyKills;
      this.lastRecords = [];
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p || i >= 2) continue;
        const winner = i === 0
          ? (winnerTeam === 'blue' ? 'player' : winnerTeam === 'red' ? 'enemy' : 'draw')
          : (winnerTeam === 'blue' ? 'enemy' : winnerTeam === 'red' ? 'player' : 'draw');
        const playerKills = i === 0 ? pk : ek;
        const enemyKills = i === 0 ? ek : pk;
        this.sendTo(i, { type: 'match_end', mode: '1v1', winner, playerKills, enemyKills });
        this.lastRecords.push({
          userId: p.userId,
          mode: '1v1',
          heroId: p.heroId,
          result: winner === 'player' ? 'win' : winner === 'enemy' ? 'lose' : 'draw',
          kills: playerKills,
          deaths: i === 0 ? sim.blue.deaths : sim.red.deaths,
        });
      }
    }
    this.onEnd?.(this);
  }

  /** 掉线/退出判负: 掉线者判负, 存活者胜 (2v2 掉线者队伍判负; v0.75.0 立即执行) */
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
      this.lastRecords = [];
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p) continue;
        this.sendTo(i, msg);
        const team = i < 2 ? 'blue' : 'red';
        this.lastRecords.push({
          userId: p.userId,
          mode: '2v2',
          heroId: p.heroId,
          result: winner === team ? 'win' : 'lose',
          kills: sim.personalKills[i] ?? 0,
          deaths: sim.heroes[i]?.deaths ?? 0,
        });
      }
    } else {
      // 1v1: 掉线/退出者判负 (winner='enemy' 为退出方视角), 存活者胜 (winner='player')
      const sim = this.sim as MatchSim;
      const pk = sim.match.playerKills;
      const ek = sim.match.enemyKills;
      this.lastRecords = [];
      for (let i = 0; i < 2; i++) {
        const p = this.players[i];
        if (!p) continue;
        const playerKills = i === 0 ? pk : ek;
        const enemyKills = i === 0 ? ek : pk;
        const winner: 'player' | 'enemy' = i === slot ? 'enemy' : 'player';
        this.sendTo(i, { type: 'match_end', mode: '1v1', winner, playerKills, enemyKills });
        this.lastRecords.push({
          userId: p.userId,
          mode: '1v1',
          heroId: p.heroId,
          result: winner === 'player' ? 'win' : 'lose',
          kills: playerKills,
          deaths: i === 0 ? sim.blue.deaths : sim.red.deaths,
        });
      }
    }
    this.onEnd?.(this);
  }

  /** 快照广播: 每人按自己视角个性化 (1v1 翻转 / 2v2 me), 事件随快照下发 */
  private broadcastState(): void {
    const events = this.pendingEvents;
    this.pendingEvents = [];
    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      if (!p) continue;
      // v0.99.0: 背压检查 — 慢客户端积压超限跳过本帧快照 (下一帧自愈)
      if (p.ws.bufferedAmount < MAX_BUFFERED) this.sendTo(i, this.buildStateMsg(i, events));
    }
  }

  /** 构造某玩家视角的 state 消息 (events 缺省 = 认领重发, 不附带事件) */
  private buildStateMsg(slot: number, events?: NetEvent[]): S2C {
    const seq = this.seq;
    if (this.mode === '2v2') {
      const sim = this.sim as TeamSim;
      const snap2v2: NetSnap2v2 = {
        heroes: sim.heroes.map((h) => heroSnapshot(h)),
        summons: sim.summons.list.map((s) => ({ ...heroSnapshot(s.hero), kind: s.kind })), // 刘泽中幻术召唤物 v0.95.0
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
        summons: sim.summons.list.map((s) => ({ ...heroSnapshot(s.hero), kind: s.kind })), // 刘泽中幻术召唤物 v0.95.0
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
      summons: sim.summons.list.map((s) => ({ ...heroSnapshot(s.hero), kind: s.kind })), // 刘泽中幻术召唤物 v0.95.0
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
    if (!p) return;
    if (p.ws.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify(msg));
  }
}
