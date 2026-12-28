// 匹配服务 — 在线玩家注册表 + 房间管理 + 快速匹配 (1v1/2v2 分池)
// v0.75.0 删除重连机制: 任一方断开/退出 → 立即判负; 无宽限保留
// 后台任务: 1s 失联扫描 (对局 6s 判掉线 → 立即判负) + 10s 服务器 ping
// v0.99.0 (AI-05 修复):
//   + 连接上限 (总量 + 每 IP) — 此前任何客户端可无限开连接
//   + welcome 带协议版本 (PROTOCOL_VERSION 协商)
//   + 队列带时间戳: 半开幽灵 75s 清理 + 等待 180s 超时通知 (此前永久滞留污染匹配池)
//   + input 每连接限流 (此前可无限刷包)
//   + 移除玩家时主动关闭 WS (此前大厅僵尸连接残留)
//   + 发送背压检查 (慢客户端积压保护)
//   + 房间号防撞 (此前 9000 局循环复用)
//   + 诊断日志 G60_DIAG 开关 (默认关, 此前同步写盘常开阻塞事件循环)
import { WebSocket } from 'ws';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { Room, type RoomPlayer } from './room';
import { ALL_HERO_IDS } from '../../src/core/types';
import type { HeroId } from '../../src/core/types';
import { normalizeMapId } from '../../src/core/MapDef';
import type { MapId } from '../../src/core/MapDef';
import { PROTOCOL_VERSION } from '../../src/net/protocol';
import type { C2S, PlayerInfo, S2C } from '../../src/net/protocol';
import type { AuthService } from './auth';
import type { AuthDb } from './db';

const PING_MS = 10_000;       // 服务器 ping 间隔
const SCAN_MS = 1_000;        // 失联/宽限扫描粒度

/** 资源上限 (v0.99.0): 总量 + 每 IP 连接频控, 防连接耗尽 */
const MAX_CONNS = 128;
const MAX_PER_IP = 8;
/** 队列治理 (v0.99.0): 客户端 2s 心跳保活 → 75s 无消息=半开幽灵; 180s 无配对=超时通知 */
const QUEUE_GHOST_IDLE_MS = 75_000;
const QUEUE_TIMEOUT_MS = 180_000;
/** input 限流: 正常 60Hz 上报, 上限 120/s 防刷包 (v0.99.0) */
const MAX_INPUT_PER_SEC = 120;
/** 发送背压: 慢客户端积压超 512KB 丢弃非关键消息 (v0.99.0) */
const MAX_BUFFERED = 512 * 1024;

/** v0.94.9-diag: 匹配池诊断日志 — G60_DIAG=1 才启用 (默认关, 生产不再同步写盘阻塞事件循环) */
const DIAG_ENABLED = process.env.G60_DIAG === '1';
function mlog(msg: string): void {
  if (!DIAG_ENABLED) return;
  try {
    const f = 'C:/wwwroot/game60/server/diag.log';
    try { if (statSync(f).size > 5 * 1024 * 1024) writeFileSync(f, ''); } catch { /* 不存在 */ }
    appendFileSync(f, `[${new Date().toISOString()}] ${msg}\n`);
  } catch { /* ignore */ }
}
const LOBBY_IDLE_MS = 25_000; // 大厅态失联: 清理 (无宽限)
const GAME_IDLE_MS = 6_000;   // 对局态断线判定: 立即判负 (v0.75.0 无宽限)

type PlayerState = 'idle' | 'queue' | 'room' | 'game';
/** C2S input 消息 */
type NetInputMsg = Extract<C2S, { type: 'input' }>;

interface Player {
  ws: WebSocket;
  id: number;
  name: string;
  /** 最后活跃时刻 (收到任何消息更新, 失联/断线判定用) */
  lastActive: number;
  /** input 限流计数窗口 (v0.99.0) */
  inputWinStart: number;
  inputCount: number;
  /** 当前房间引用 */
  room?: { room: Room; slot: number };
}

interface Queued {
  playerId: number;
  heroId: HeroId;
  mapId: MapId;
  mode: '1v1' | '2v2';
  /** 入队时刻 (v0.99.0: 队列超时/幽灵判定) */
  queuedAt: number;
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
  /** v1.0.0 账号系统: 鉴权服务引用 (昵称变化 → 大厅名单同步) */
  private auth: AuthService;
  /** v5 战绩系统: 对局结束时落库 + 成就判定 */
  private db: AuthDb;

  constructor(auth: AuthService, db: AuthDb) {
    this.auth = auth;
    this.db = db;
    // 鉴权/登录/改昵称后同步大厅玩家名 + 广播
    auth.onNameChange = (ws, nickname) => {
      const p = this.players.get(ws);
      if (p) {
        p.name = nickname;
        this.broadcastPlayers();
      }
    };
  }

  /** v1.0.0: 供 auth 服务回包 (auth_ok/auth_fail 不经过玩家会话检查) */
  sendToWs(ws: WebSocket, msg: S2C): void {
    this.send(ws, msg);
  }

  /** 新连接注册 (gateway 调用); 身份由 join 消息确认 (welcome 在 join 时下发)
   *  v0.99.0: 超总量/每 IP 上限返回 false → gateway 拒绝连接 */
  register(ws: WebSocket): boolean {
    if (this.players.size >= MAX_CONNS) return false;
    const ra = ((ws as WebSocket & { _socket?: { remoteAddress?: string } })._socket?.remoteAddress) ?? '';
    let ipCount = 0;
    for (const p of this.players.values()) {
      const other = (p.ws as WebSocket & { _socket?: { remoteAddress?: string } })._socket?.remoteAddress ?? '';
      if (ra && other === ra) ipCount++;
    }
    if (ipCount >= MAX_PER_IP) return false;
    const id = this.nextPlayerId++;
    const p: Player = {
      ws,
      id,
      name: `玩家${1000 + id}`,
      lastActive: Date.now(),
      inputWinStart: Date.now(),
      inputCount: 0,
    };
    this.byId.set(id, p);
    this.players.set(ws, p);
    this.startTimers();
    return true;
  }

  /** 记录玩家最后活跃时刻 (gateway 收到任何消息时调用) */
  touch(ws: WebSocket): void {
    const p = this.players.get(ws);
    if (p) p.lastActive = Date.now();
  }

  /** join: 进入大厅 (改名) — welcome 带协议版本供客户端协商校验
   *  v1.0.0: 已鉴权连接 join 带名 → 持久化到账号 (update_nickname 同链路); 未鉴权 (旧客户端) 维持匿名会话名 */
  handleJoin(ws: WebSocket, name: string): void {
    const p = this.players.get(ws);
    if (!p) return;
    const n = (name || '').trim().slice(0, 12);
    const st = this.auth.getState(ws);
    if (st) {
      if (n) this.auth.rename(ws, n); // 已鉴权: 改名持久化 (昵称同步由 onNameChange 广播)
      else if (st.nickname) p.name = st.nickname;
    }
    if (n) p.name = n;
    this.send(ws, { type: 'welcome', playerId: p.id, name: p.name, protocolVersion: PROTOCOL_VERSION });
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
    const rp: RoomPlayer = { id: p.id, ws, name: p.name, heroId: hero, slot: 0, lastSeen: Date.now(), userId: this.auth.getState(ws)?.userId ?? null };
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
      queuedAt: Date.now(),
    });
    mlog(`ENQ player=${p.id}(${p.name}) mode=${mode} pool1v1=${this.queue.filter((q) => q.mode === '1v1').length} pool2v2=${this.queue.filter((q) => q.mode === '2v2').length} total=${this.queue.length}`);
    this.send(ws, { type: 'queueing' });
    this.broadcastPlayers();
    this.tryMatch();
    this.broadcastPlayers(); // 配对可能建房开局, 状态二次广播
  }

  /** v1.2.9 在线用户集合: 遍历 ws 连接, 收集已鉴权用户 id (好友在线状态用) */
  onlineUserIds(): Set<number> {
    const set = new Set<number>();
    for (const p of this.players.values()) {
      const u = this.auth.getState(p.ws)?.userId;
      if (u != null) set.add(u);
    }
    return set;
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

  /** 转发对局输入 (2v2 时 switchTarget 切换锁定目标)
   *  v0.99.0: 每连接限流 (正常 60Hz, 上限 120/s, 超限丢弃 — 数值已由 gateway 卫生层钳制) */
  forwardInput(ws: WebSocket, msg: NetInputMsg): void {
    const p = this.players.get(ws);
    if (!p) return;
    const now = Date.now();
    if (now - p.inputWinStart >= 1000) {
      p.inputWinStart = now;
      p.inputCount = 0;
    }
    p.inputCount++;
    if (p.inputCount > MAX_INPUT_PER_SEC) return;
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
      // v0.99.0: 1v1 离开也广播 room_update (此前仅 2v2, 剩余玩家无从得知)
      this.broadcastRoomUpdate(room.id);
      if (room.players.filter((q) => q !== null).length === 0) this.rooms.delete(room.id);
    } else {
      room.onPlayerDisconnect(sess.slot);
    }
  }

  /** 建房 (房主入房 + room_created + 2v2 广播成员 + 玩家列表) */
  private createRoomFor(p: Player, mapId: MapId, heroId: HeroId, mode: '1v1' | '2v2'): void {
    // v0.99.0: 房间号防撞 (此前 9000 局循环复用可能撞存量房间)
    let roomId: string | null = null;
    for (let tries = 0; tries < 9000; tries++) {
      const cand = String(1000 + (this.nextRoomId++ % 9000));
      if (!this.rooms.has(cand)) { roomId = cand; break; }
    }
    if (!roomId) {
      this.send(p.ws, { type: 'error', code: 'rooms_full', message: '房间已满，请稍后再试' });
      return;
    }
    const host: RoomPlayer = { id: p.id, ws: p.ws, name: p.name, heroId, slot: 0, lastSeen: Date.now(), userId: this.auth.getState(p.ws)?.userId ?? null };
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
   *  2v2 按入队序分队: 第 1、2 名蓝队 (槽 0,1), 第 3、4 名红队 (槽 2,3); 地图取第 1 名所选 (v0.99.0 槽位顺序修复后) */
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
        const rp: RoomPlayer = { id: pl.id, ws: pl.ws, name: pl.name, heroId: q.heroId, slot: 0, lastSeen: Date.now(), userId: this.auth.getState(pl.ws)?.userId ?? null };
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
    // v5 战绩: 落库每玩家对局记录 + 判定成就 (仅登录玩家; 未登录跳过)
    for (const rec of room.lastRecords) {
      if (rec.userId == null) continue;
      try {
        this.db.recordMatch(rec.userId, { mode: rec.mode, heroId: rec.heroId, result: rec.result, kills: rec.kills, deaths: rec.deaths });
        this.db.rewardMatch(rec.userId, rec.result, rec.kills); // v1.3.3 对局资产掉落
        this.db.evaluateAchievements(rec.userId);
      } catch (e) {
        console.error(`[战绩] 落库失败 user=${rec.userId}`, e);
      }
    }
    // v1.2.4 天梯: ELO 更新 (按胜方/负方平均互为对手; 仅登录玩家且至少 2 人)
    const rated = room.lastRecords.filter((r) => r.userId != null);
    if (rated.length >= 2) {
      try {
        const teamAvg = (list: typeof rated): number =>
          list.length ? list.reduce((s, r) => s + this.db.getRating(r.userId!), 0) / list.length : 1000;
        const wins = rated.filter((r) => r.result === 'win');
        const losses = rated.filter((r) => r.result === 'lose');
        const draws = rated.filter((r) => r.result === 'draw');
        const winAvg = teamAvg(wins);
        const loseAvg = teamAvg(losses);
        const entries: { userId: number; oppAvg: number; score: number }[] = [];
        for (const r of wins) entries.push({ userId: r.userId!, oppAvg: loseAvg, score: 1 });
        for (const r of losses) entries.push({ userId: r.userId!, oppAvg: winAvg, score: 0 });
        for (const r of draws) entries.push({ userId: r.userId!, oppAvg: 1000, score: 0.5 });
        if (entries.length) this.db.applyRatings(entries);
      } catch (e) {
        console.error('[天梯] ELO 更新失败', e);
      }
    }
    this.rooms.delete(room.id);
    this.broadcastPlayers();
  }

  /** 移除玩家记录 (队列/房间/身份) + 广播列表 + 关闭连接 (v0.99.0: 防大厅僵尸连接残留) */
  private removePlayer(p: Player): void {
    this.leaveRoom(p.id);
    p.room = undefined;
    // v0.94.6-fix: 移除时必须清匹配队列 (此前残留幽灵 → 池子被污染 → 配对拿幽灵当房主 → 4 人全丢)
    this.queue = this.queue.filter((q) => q.playerId !== p.id);
    this.byId.delete(p.id);
    this.players.delete(p.ws);
    this.broadcastPlayers();
    try {
      if (p.ws.readyState === WebSocket.OPEN || p.ws.readyState === WebSocket.CONNECTING) {
        p.ws.close(1000, 'server cleanup');
      }
    } catch { /* ignore */ }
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

  /** 停止定时器 (服务器关闭 / 进程内测试收尾时调用, 避免定时器拖住事件循环) */
  dispose(): void {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.scanTimer) { clearInterval(this.scanTimer); this.scanTimer = null; }
  }

  /** 服务器协议层 ping (10s 保活) */
  private pingAll(): void {
    this.pingSeq++;
    const msg: S2C = { type: 'ping', seq: this.pingSeq };
    for (const p of this.players.values()) this.send(p.ws, msg);
  }

  /** 1s 失联扫描: 大厅 25s 清理, 对局 6s 判定掉线 → 立即判负 (v0.75.0 无宽限)
   *  v0.99.0 队列治理: 排队玩家心跳保活 (2s) → 75s 无消息=半开幽灵清理; 等待 180s=超时通知 */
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
          continue;
        }
        if (idle > LOBBY_IDLE_MS && !this.queue.some((q) => q.playerId === p.id)) {
          // 大厅态 (room 未开局) 失联 → 清理; 排队中玩家走下方队列分支
          this.removePlayer(p);
        }
        continue;
      }
      const q = this.queue.find((x) => x.playerId === p.id);
      if (q) {
        // 排队中: 客户端 2s 心跳保活 → 75s 无任何消息 = 半开幽灵 (真离开由 ws close 处理, 半开无 close)
        if (idle > QUEUE_GHOST_IDLE_MS) {
          this.removePlayer(p);
          continue;
        }
        // 等待超时: 180s 仍未配对 → 通知 + 出队 (此前可永久滞留)
        if (now - q.queuedAt > QUEUE_TIMEOUT_MS) {
          this.queue = this.queue.filter((x) => x.playerId !== p.id);
          this.send(p.ws, { type: 'queue_timeout' });
          this.broadcastPlayers();
        }
        continue;
      }
      if (idle > LOBBY_IDLE_MS) this.removePlayer(p);
    }
  }

  private send(ws: WebSocket, msg: S2C): void {
    // v0.99.0: 背压检查 — 慢客户端积压超限丢弃 (关键消息走 sendTo 不受限, 见 room.ts)
    if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_BUFFERED) {
      ws.send(JSON.stringify(msg));
    }
  }
}
