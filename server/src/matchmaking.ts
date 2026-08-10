// 匹配服务 — 在线玩家注册表 + 房间管理 + 快速匹配 (1v1/2v2 分池)
// v0.75.0 删除重连机制: 任一方断开/退出 → 立即判负; 无宽限保留
// 后台任务: 1s 失联扫描 (对局 6s 判掉线 → 立即判负) + 10s 服务器 ping
import { WebSocket } from 'ws';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { Room, type RoomPlayer } from './room';
import { ALL_HERO_IDS } from '../../src/core/types';
import type { HeroId } from '../../src/core/types';
import { normalizeMapId } from '../../src/core/MapDef';
import type { MapId } from '../../src/core/MapDef';
import type { C2S, PlayerInfo, S2C } from '../../src/net/protocol';

const PING_MS = 10_000;       // 服务器 ping 间隔
const SCAN_MS = 1_000;        // 失联/宽限扫描粒度

/** v0.94.9-diag: 匹配池日志 (同步写盘, 超 5MB 截断) — 定位「4 人匹配不进」 */
function mlog(msg: string): void {
  try {
    const f = 'C:/wwwroot/game60/server/diag.log';
    try { if (statSync(f).size > 5 * 1024 * 1024) writeFileSync(f, ''); } catch { /* 不存在 */ }
    appendFileSync(f, `[${new Date().toISOString()}] ${msg}\n`);
  } catch { /* ignore */ }
}
const LOBBY_IDLE_MS = 25_000; // 大厅态失联: 清理 (无宽限)
const GAME_IDLE_MS = 6_000;   // 对局态断线判定: 进宽限

type PlayerState = 'idle' | 'queue' | 'room' | 'game';
/** C2S input 消息 */
type NetInputMsg = Extract<C2S, { type: 'input' }>;

interface Player {
  ws: WebSocket;
  id: number;
  name: string;
  /** 最后活跃时刻 (收到任何消息更新, 失联/断线判定用) */
  lastActive: number;
  /** 当前房间引用 */
  room?: { room: Room; slot: number };
}

interface Queued {
  playerId: number;
  heroId: HeroId;
  mapId: MapId;
  mode: '1v1' | '2v2';
}

export class Matchmaking {
  private players = new Map<WebSocket, Player>();
  /** 全部玩家记录, 以 id 索引 */
  private byId = new Map<number, Player>();
  private rooms = new Map<string, Room>();
  /** playerId → 所在房间槽位 */
  private session = new Map<number, { roomId: string; slot: number }>();
  /** 快速匹配队列 (1v1/2v2 分池) */
  private queue: Queued[] = [];
  private nextPlayerId = 1;
  private nextRoomId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;
  private pingSeq = 0;

  /** 新连接注册 (gateway 调用); 身份由 join 消息确认 (welcome 在 join 时下发) */
  register(ws: WebSocket): void {
    const id = this.nextPlayerId++;
    const p: Player = {
      ws,
      id,
      name: `玩家${1000 + id}`,
      lastActive: Date.now(),
    };
    this.byId.set(id, p);
    this.players.set(ws, p);
    this.startTimers();
  }

  /** 记录玩家最后活跃时刻 (gateway 收到任何消息时调用) */
  touch(ws: WebSocket): void {
    const p = this.players.get(ws);
    if (p) p.lastActive = Date.now();
  }

  /** join: 进入大厅 (改名) */
  handleJoin(ws: WebSocket, name: string, _playerId: number | null, _roomId: string | null): void {
    const p = this.players.get(ws);
    if (!p) return;
    const n = (name || '').trim().slice(0, 12);
    if (n) p.name = n;
    this.send(ws, { type: 'welcome', playerId: p.id, name: p.name });
    this.broadcastPlayers();
  }

  /** 创建房间 (房主为槽 0 蓝方; mode 由房主决定 1v1/2v2) */
  createRoom(ws: WebSocket, mapId: string, heroId: string, mode: '1v1' | '2v2' = '1v1'): void {
    const p = this.players.get(ws);
    if (!p) return;
    const hero = this.parseHero(heroId);
    if (!hero) {
      this.send(ws, { type: 'error', code: 'bad_hero', message: '英雄无效' });
      return;
    }
    this.leaveRoomIfAny(p.id);
    this.createRoomFor(p, normalizeMapId(mapId), hero, mode === '2v2' ? '2v2' : '1v1');
  }

  /** 加入房间 (槽位按 mode 交替; 满员即开局) */
  joinRoom(ws: WebSocket, roomId: string, heroId: string): void {
    const p = this.players.get(ws);
    if (!p) return;
    const hero = this.parseHero(heroId);
    if (!hero) {
      this.send(ws, { type: 'error', code: 'bad_hero', message: '英雄无效' });
      return;
    }
    this.leaveRoomIfAny(p.id);
    const room = this.rooms.get(roomId);
    if (!room || room.started || room.ended) {
      this.send(ws, { type: 'room_not_found' });
      return;
    }
    const rp: RoomPlayer = { id: p.id, ws, name: p.name, heroId: hero, slot: 0, lastSeen: Date.now() };
    const slot = room.addPlayer(rp);
    if (slot === null) {
      this.send(ws, { type: 'room_full' });
      return;
    }
    this.session.set(p.id, { roomId, slot });
    p.room = { room, slot };
    this.send(ws, { type: 'room_joined', roomId, playerIndex: slot, mode: room.mode });
    if (!room.isFull()) {
      // 未满员 → 2v2 广播成员列表更新
      if (room.mode === '2v2') this.broadcastRoomUpdate(roomId);
      this.broadcastPlayers();
      return;
    }
    // 满员 → 开局
    room.start();
    // v0.94.5-fix: 开局重置保活 (扫描读 Player.lastActive; 入队等待>6s 的玩家开局即被误判掉线)
    for (const p of room.players) if (p) { const pl = this.byId.get(p.id); if (pl) pl.lastActive = Date.now(); }
    this.broadcastPlayers();
  }

  /** leave_room (主动离开; 开局中 = 标记掉线进宽限) */
  leaveRoomByWs(ws: WebSocket): void {
    const p = this.players.get(ws);
    if (!p) return;
    this.leaveRoom(p.id);
    this.broadcastPlayers();
  }

  /** 快速匹配: 入队 → 按 mode 凑满 (1v1=2 / 2v2=4) 自动配对开局 */
  enqueue(ws: WebSocket, heroId: string, mapId: string, mode: '1v1' | '2v2' = '1v1'): void {
    const p = this.players.get(ws);
    if (!p) return;
    const hero = this.parseHero(heroId);
    if (!hero) {
      this.send(ws, { type: 'error', code: 'bad_hero', message: '英雄无效' });
      return;
    }
    this.leaveRoomIfAny(p.id);
    this.queue = this.queue.filter((q) => q.playerId !== p.id);
    this.queue.push({
      playerId: p.id,
      heroId: hero,
      mapId: normalizeMapId(mapId),
      mode: mode === '2v2' ? '2v2' : '1v1',
    });
    mlog(`ENQ player=${p.id}(${p.name}) mode=${mode} pool1v1=${this.queue.filter((q) => q.mode === '1v1').length} pool2v2=${this.queue.filter((q) => q.mode === '2v2').length} total=${this.queue.length}`);
    this.send(ws, { type: 'queueing' });
    this.broadcastPlayers();
    this.tryMatch();
    this.broadcastPlayers(); // 配对可能建房开局, 状态二次广播
  }

  /** 取消快速匹配 */
  cancelQueue(ws: WebSocket): void {
    const p = this.players.get(ws);
    this.queue = this.queue.filter((q) => q.playerId !== p?.id);
    if (p) {
      this.send(ws, { type: 'queue_cancelled' });
      this.broadcastPlayers();
    }
  }

  /** 转发对局输入 (2v2 时 switchTarget 切换锁定目标) */
  forwardInput(ws: WebSocket, msg: NetInputMsg): void {
    const p = this.players.get(ws);
    if (!p) return;
    const sess = this.session.get(p.id);
    if (!sess) return;
    const room = this.rooms.get(sess.roomId);
    if (room && room.started && !room.ended) {
      room.setInput(sess.slot, {
        moveX: msg.moveX,
        moveY: msg.moveY,
        skill1: msg.skill1,
        skill2: msg.skill2,
        skillUlt: msg.skillUlt,
        attack: msg.attack,
        switchTarget: msg.switchTarget ?? false,
      });
    }
  }

  /** 客户端 ping → pong (保活由 touch 记录) */
  handlePing(ws: WebSocket, seq: number): void {
    this.send(ws, { type: 'pong', seq });
  }

  /** 连接断开: 队列/房间清理; 对局中断线 → 立即判负 (退出方判负, 存活方胜) */
  disconnect(ws: WebSocket): void {
    const p = this.players.get(ws);
    if (!p) return;
    this.queue = this.queue.filter((q) => q.playerId !== p.id);
    const sess = this.session.get(p.id);
    if (sess) {
      const room = this.rooms.get(sess.roomId);
      if (room && room.started && !room.ended) {
        // v0.75.0: 立即判负, 无重连宽限
        room.onPlayerDisconnect(sess.slot);
      }
    }
    this.leaveRoom(p.id);
    this.removePlayer(p);
  }

  // --- 内部 ---

  private parseHero(id: string): HeroId | null {
    return (ALL_HERO_IDS as readonly string[]).includes(id) ? (id as HeroId) : null;
  }

  /** 已在房间/对局 → 先离开 */
  private leaveRoomIfAny(playerId: number): void {
    if (this.session.has(playerId)) this.leaveRoom(playerId);
  }

  /** 离开房间 (内部): 未开局移除槽位/空房销毁; 开局中标记掉线 (peer_left 通知) */
  private leaveRoom(playerId: number): void {
    const sess = this.session.get(playerId);
    if (!sess) return;
    this.session.delete(playerId);
    const p = this.byId.get(playerId);
    if (p) p.room = undefined;
    const room = this.rooms.get(sess.roomId);
    if (!room) return;
    if (!room.started) {
      room.players[sess.slot] = null;
      if (room.mode === '2v2') this.broadcastRoomUpdate(room.id);
      if (room.players.filter((q) => q !== null).length === 0) this.rooms.delete(room.id);
    } else {
      room.onPlayerDisconnect(sess.slot);
    }
  }

  /** 建房 (房主入房 + room_created + 2v2 广播成员 + 玩家列表) */
  private createRoomFor(p: Player, mapId: MapId, heroId: HeroId, mode: '1v1' | '2v2'): void {
    const roomId = String(1000 + (this.nextRoomId++ % 9000));
    const host: RoomPlayer = { id: p.id, ws: p.ws, name: p.name, heroId, slot: 0, lastSeen: Date.now() };
    const room = new Room(roomId, mapId, host, mode);
    room.onEnd = (r) => this.onRoomEnd(r);
    this.rooms.set(roomId, room);
    this.session.set(p.id, { roomId, slot: 0 });
    p.room = { room, slot: 0 };
    this.send(p.ws, { type: 'room_created', roomId, mode: room.mode });
    if (mode === '2v2') this.broadcastRoomUpdate(roomId);
    this.broadcastPlayers();
  }

  /** 匹配池配对: 按 mode 分池 (1v1 取 2 人, 2v2 取 4 人)
   *  2v2 交替分队: 第 1、3 名蓝队 (槽 0,1), 第 2、4 名红队 (槽 2,3); 地图取第 1 名所选 */
  private tryMatch(): void {
    const modes: ('1v1' | '2v2')[] = ['1v1', '2v2'];
    for (const mode of modes) {
      const need = mode === '2v2' ? 4 : 2;
      // v0.94.6-fix: 只取「真人」入池 (byId 存在; 幽灵已被 removePlayer 清出 queue, 双保险过滤)
      const pool = this.queue.filter((q) => q.mode === mode && this.byId.has(q.playerId)).slice(0, need);
      mlog(`TRY mode=${mode} need=${need} pool=${pool.length} queueTotal=${this.queue.length}`);
      if (pool.length < need) continue;
      const pids = new Set(pool.map((q) => q.playerId));
      this.queue = this.queue.filter((q) => !pids.has(q.playerId));
      // 房主 a 建房 (自动下发 room_created), 其余按序加入 → 满员自动开局
      const a = this.byId.get(pool[0].playerId);
      if (!a) {
        // v0.94.6-fix: 房主异常 → 退回队列 (此前直接 continue 丢人)
        this.queue.push(...pool);
        continue;
      }
      this.createRoomFor(a, pool[0].mapId, pool[0].heroId, mode);
      const room = a.room?.room;
      if (!room) {
        this.queue.push(...pool); // 建房失败: 退回队列
        continue;
      }
      for (const q of pool.slice(1)) {
        const pl = this.byId.get(q.playerId);
        if (!pl) continue;
        const rp: RoomPlayer = { id: pl.id, ws: pl.ws, name: pl.name, heroId: q.heroId, slot: 0, lastSeen: Date.now() };
        const slot = room.addPlayer(rp);
        if (slot === null) continue;
        this.session.set(pl.id, { roomId: room.id, slot });
        pl.room = { room, slot };
        this.send(pl.ws, { type: 'room_joined', roomId: room.id, playerIndex: slot, mode: room.mode });
        if (!room.isFull() && room.mode === '2v2') this.broadcastRoomUpdate(room.id);
      }
      if (room.isFull() && !room.started) {
        room.start();
        // v0.94.5-fix: 开局重置保活 (防入队等待>6s 被误判掉线)
        for (const p of room.players) if (p) { const pl = this.byId.get(p.id); if (pl) pl.lastActive = Date.now(); }
        this.broadcastPlayers();
      }
    }
  }

  /** 对局结束 (room 回调): 清理会话/房间引用 + 广播玩家列表 */
  private onRoomEnd(room: Room): void {
    for (const [pid, sess] of this.session) {
      if (sess.roomId !== room.id) continue;
      this.session.delete(pid);
      const p = this.byId.get(pid);
      if (p) p.room = undefined;
    }
    this.rooms.delete(room.id);
    this.broadcastPlayers();
  }

  /** 移除玩家记录 (队列/房间/身份) + 广播列表 */
  private removePlayer(p: Player): void {
    this.leaveRoom(p.id);
    p.room = undefined;
    // v0.94.6-fix: 移除时必须清匹配队列 (此前残留幽灵 → 池子被污染 → 配对拿幽灵当房主 → 4 人全丢)
    this.queue = this.queue.filter((q) => q.playerId !== p.id);
    this.byId.delete(p.id);
    this.players.delete(p.ws);
    this.broadcastPlayers();
  }

  /** 当前在线玩家快照 */
  private list(): PlayerInfo[] {
    const out: PlayerInfo[] = [];
    for (const p of this.players.values()) {
      out.push({ id: p.id, name: p.name, state: this.playerState(p) });
    }
    return out;
  }

  /** 玩家当前状态: idle=空闲 / queue=匹配中 / room=房间中 / game=对局中 (由会话结构推导) */
  private playerState(p: Player): PlayerState {
    if (this.queue.some((q) => q.playerId === p.id)) return 'queue';
    const sess = this.session.get(p.id);
    if (sess) {
      const room = this.rooms.get(sess.roomId);
      if (room && room.started) return 'game';
      if (room) return 'room';
    }
    return 'idle';
  }

  /** 全量广播在线玩家列表 (连接/改名/状态变化/离开时调用) */
  private broadcastPlayers(): void {
    const list = this.list();
    const msg: S2C = { type: 'players_update', players: list };
    for (const p of this.players.values()) this.send(p.ws, msg);
  }

  /** 广播房间成员列表 (2v2 建房等待期) */
  private broadcastRoomUpdate(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const msg: S2C = { type: 'room_update', roomId, mode: room.mode, players: room.roomPlayers() };
    for (const q of room.players) {
      if (q) this.send(q.ws, msg);
    }
  }

  /** 启动定时器: 10s 心跳 / 1s 失联扫描 (v0.75.0 无 30s 掉线残留清理 — 断开即移除) */
  private startTimers(): void {
    if (!this.pingTimer) this.pingTimer = setInterval(() => this.pingAll(), PING_MS);
    if (!this.scanTimer) this.scanTimer = setInterval(() => this.scan(), SCAN_MS);
  }

  /** 服务器协议层 ping (10s 保活) */
  private pingAll(): void {
    this.pingSeq++;
    const msg: S2C = { type: 'ping', seq: this.pingSeq };
    for (const p of this.players.values()) this.send(p.ws, msg);
  }

  /** 1s 失联扫描: 大厅 25s 清理, 对局 6s 判定掉线 → 立即判负 (v0.75.0 无宽限) */
  private scan(): void {
    const now = Date.now();
    for (const p of [...this.players.values()]) {
      const idle = now - p.lastActive;
      const sess = this.session.get(p.id);
      if (sess) {
        const room = this.rooms.get(sess.roomId);
        if (room && room.started && !room.ended && idle > GAME_IDLE_MS) {
          // 对局态失联 → 立即判负 (退出方判负, 存活方胜)
          room.onPlayerDisconnect(sess.slot);
          this.removePlayer(p);
        } else if (idle > LOBBY_IDLE_MS) {
          // 大厅态 (room 未开局) 失联 → 清理; v0.94.7-fix: 匹配队列中的玩家跳过 (等待匹配=有效状态, 否则 25s 凑不齐被踢)
          if (!this.queue.some((q) => q.playerId === p.id)) this.removePlayer(p);
        }
      } else if (idle > LOBBY_IDLE_MS) {
        // v0.94.7-fix: 匹配队列中的玩家不因失联清理被踢 (等待匹配 = 有效在线; 真离开由 ws close 处理)
        if (!this.queue.some((q) => q.playerId === p.id)) this.removePlayer(p);
      }
    }
  }

  private send(ws: WebSocket, msg: S2C): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}
