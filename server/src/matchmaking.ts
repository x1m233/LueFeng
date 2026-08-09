// 匹配服务 — 在线玩家注册表 + 房间管理 + 快速匹配 (1v1/2v2 分池) + 断线重连认领
// 当前版协议 (对齐 Rust lobby.rs): welcome/players_update/room_*/queue*/match_start...
// 后台任务: 1s 失联扫描 (对局 6s 判掉线, 15s 宽限重连) + 10s 服务器 ping
import { WebSocket } from 'ws';
import { Room, GRACE_MS, type RoomPlayer } from './room';
import type { HeroId } from '../../src/core/types';
import type { MapId } from '../../src/core/MapDef';
import type { C2S, PlayerInfo, S2C } from '../../src/net/protocol';

const PING_MS = 10_000;       // 服务器 ping 间隔
const SCAN_MS = 1_000;        // 失联/宽限扫描粒度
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
  /** 连接已断开, 对局宽限期内等待重连 (保留记录供认领) */
  disconnected: boolean;
  disconnectAt: number;
  /** 当前房间引用 (入房后记录, 重连用) */
  room?: { room: Room; slot: number };
}

interface Queued {
  playerId: number;
  heroId: HeroId;
  mapId: MapId;
  mode: '1v1' | '2v2';
}

const HERO_IDS: readonly HeroId[] = ['wuxiaojun', 'zhangxuanhao', 'huyufan', 'wanghaozhe'];

export class Matchmaking {
  /** 在线连接 (players map: ws → player) */
  private players = new Map<WebSocket, Player>();
  /** 全部玩家记录 (含对局中掉线待重连), 以 id 索引, 供 reconnect 认领 */
  private byId = new Map<number, Player>();
  private rooms = new Map<string, Room>();
  /** playerId → 所在房间槽位 (重连认领用) */
  private session = new Map<number, { roomId: string; slot: number }>();
  /** 快速匹配队列 (1v1/2v2 分池) */
  private queue: Queued[] = [];
  private nextPlayerId = 1;
  private nextRoomId = 1;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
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
      disconnected: false,
      disconnectAt: 0,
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

  /** join: 进入大厅 (改名) 或断线重连认领 (playerId + roomId) */
  handleJoin(ws: WebSocket, name: string, playerId: number | null, roomId: string | null): void {
    const p = this.players.get(ws);
    if (!p) return;
    if (playerId != null && roomId) {
      if (this.reclaim(playerId, p, roomId, name)) return;
    }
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
    this.createRoomFor(p, mapId === 'ring' ? 'ring' : mapId === 'epoch' ? 'epoch' : 'standard', hero, mode === '2v2' ? '2v2' : '1v1');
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
    const rp: RoomPlayer = { id: p.id, ws, name: p.name, heroId: hero, slot: 0, lastSeen: Date.now(), disconnected: false };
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
      mapId: mapId === 'ring' ? 'ring' : mapId === 'epoch' ? 'epoch' : 'standard',
      mode: mode === '2v2' ? '2v2' : '1v1',
    });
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

  /** 连接断开: 队列/房间清理; 对局中断线 → 宽限保留待重连 */
  disconnect(ws: WebSocket): void {
    const p = this.players.get(ws);
    if (!p) return;
    this.queue = this.queue.filter((q) => q.playerId !== p.id);
    const sess = this.session.get(p.id);
    if (sess) {
      const room = this.rooms.get(sess.roomId);
      if (room && room.started && !room.ended) {
        // 对局中断线: 标记掉线进宽限 (room 冻结 + 通知对方), 保留记录供认领
        room.onPlayerDisconnect(sess.slot);
        p.disconnected = true;
        p.disconnectAt = Date.now();
        this.players.delete(ws);
        this.broadcastPlayers();
        return;
      }
    }
    this.leaveRoom(p.id);
    this.removePlayer(p);
  }

  // --- 内部 ---

  private parseHero(id: string): HeroId | null {
    return (HERO_IDS as readonly string[]).includes(id) ? (id as HeroId) : null;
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
    const host: RoomPlayer = { id: p.id, ws: p.ws, name: p.name, heroId, slot: 0, lastSeen: Date.now(), disconnected: false };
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
      const pool = this.queue.filter((q) => q.mode === mode).slice(0, need);
      if (pool.length < need) continue;
      const pids = new Set(pool.map((q) => q.playerId));
      this.queue = this.queue.filter((q) => !pids.has(q.playerId));
      // 房主 a 建房 (自动下发 room_created), 其余按序加入 → 满员自动开局
      const a = this.byId.get(pool[0].playerId);
      if (!a) continue;
      this.createRoomFor(a, pool[0].mapId, pool[0].heroId, mode);
      const room = a.room?.room;
      if (!room) {
        this.queue.push(...pool); // 建房失败: 退回队列
        continue;
      }
      for (const q of pool.slice(1)) {
        const pl = this.byId.get(q.playerId);
        if (!pl) continue;
        const rp: RoomPlayer = { id: pl.id, ws: pl.ws, name: pl.name, heroId: q.heroId, slot: 0, lastSeen: Date.now(), disconnected: false };
        const slot = room.addPlayer(rp);
        if (slot === null) continue;
        this.session.set(pl.id, { roomId: room.id, slot });
        pl.room = { room, slot };
        this.send(pl.ws, { type: 'room_joined', roomId: room.id, playerIndex: slot, mode: room.mode });
        if (!room.isFull() && room.mode === '2v2') this.broadcastRoomUpdate(room.id);
      }
      if (room.isFull() && !room.started) {
        room.start();
        this.broadcastPlayers();
      }
    }
  }

  /** 断线重连认领: 原 playerId + roomId 匹配且槽位已掉线 → 重新绑定连接 + 恢复对局 */
  private reclaim(oldId: number, newP: Player, roomId: string, name: string): boolean {
    const room = this.rooms.get(roomId);
    if (!room || room.ended) return false;
    const slot = room.players.findIndex((q) => q !== null && q.id === oldId);
    if (slot < 0) return false;
    const rp = room.players[slot];
    if (!rp || !rp.disconnected) return false; // 必须已判定掉线 (断开时立即标记)
    const newWs = newP.ws;
    const n = (name || '').trim().slice(0, 12) || newP.name;
    // 重新绑定连接
    rp.ws = newWs;
    rp.id = newP.id;
    rp.name = n;
    rp.lastSeen = Date.now();
    rp.disconnected = false;
    // 会话迁移: oldId → newId
    this.session.delete(oldId);
    this.session.set(newP.id, { roomId, slot });
    newP.room = { room, slot };
    const old = this.byId.get(oldId);
    if (old) {
      old.room = undefined;
      if (this.players.get(old.ws) === old) this.players.delete(old.ws);
    }
    this.byId.delete(oldId);
    this.players.set(newWs, newP);
    // 解冻 + 重发对局信息 (match_start) 与全量快照 + 身份
    room.onPlayerReconnect(slot, newWs);
    this.send(newWs, { type: 'welcome', playerId: newP.id, name: n });
    this.broadcastPlayers();
    return true;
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
      if (q && !q.disconnected) this.send(q.ws, msg);
    }
  }

  /** 启动定时器: 30s 超时清理 / 10s 心跳 / 1s 失联扫描 */
  private startTimers(): void {
    if (!this.sweepTimer) this.sweepTimer = setInterval(() => this.sweep(), 30_000);
    if (!this.pingTimer) this.pingTimer = setInterval(() => this.pingAll(), PING_MS);
    if (!this.scanTimer) this.scanTimer = setInterval(() => this.scan(), SCAN_MS);
  }

  /** 服务器协议层 ping (10s 保活) */
  private pingAll(): void {
    this.pingSeq++;
    const msg: S2C = { type: 'ping', seq: this.pingSeq };
    for (const p of this.players.values()) this.send(p.ws, msg);
  }

  /** 1s 失联扫描: 大厅 25s 清理, 对局 6s 判定掉线进宽限 */
  private scan(): void {
    const now = Date.now();
    for (const p of [...this.players.values()]) {
      const idle = now - p.lastActive;
      const sess = this.session.get(p.id);
      if (sess && !p.disconnected) {
        const room = this.rooms.get(sess.roomId);
        if (room && room.started && !room.ended && idle > GAME_IDLE_MS) {
          // 对局态失联 → 判定掉线进宽限
          room.onPlayerDisconnect(sess.slot);
          p.disconnected = true;
          p.disconnectAt = now;
          this.players.delete(p.ws);
          this.broadcastPlayers();
        } else if (idle > LOBBY_IDLE_MS) {
          // 大厅态 (room 未开局) 失联 → 立即清理, 无宽限
          this.removePlayer(p);
        }
      } else if (!sess && idle > LOBBY_IDLE_MS) {
        this.removePlayer(p);
      }
    }
  }

  /** 30s 清理: 掉线待重连残留 (对局已结束或超时过久 → 无认领价值, 防 byId 泄漏) */
  private sweep(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, p] of this.byId) {
      if (!p.disconnected) continue;
      if (!p.room || p.room.room.ended || now - p.disconnectAt > GRACE_MS + 60_000) {
        this.byId.delete(id);
        this.players.delete(p.ws);
        changed = true;
      }
    }
    if (changed) this.broadcastPlayers();
  }

  private send(ws: WebSocket, msg: S2C): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}
