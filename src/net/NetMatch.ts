// 在线对局宿主 — 服务器权威 (阶段5)
// 渲染镜像: TS Hero 保留渲染镜像, 权威模拟在 TS 服务器 (game-主线/server)
// 每帧: step(dt, input) → 发送输入 + 消费事件(特效/飘字/击杀) + 从最新快照同步镜像
// 服务器 32Hz 快照 (64Hz 模拟, 每 2 tick 广播) + 事件, 客户端 60Hz 渲染插值
// v0.99.0 (AI-05 修复): 心跳全程保活(welcome→destroy) + pong 应答 + 客户端 watchdog +
//   lastSeq 开局重置 + 2v2 插值缓冲只在快照到达时入列 + 输入变化检测(闲置 2Hz 重发保活)

import type { Hero } from '@core/Hero';
import type { HeroId } from '@core/types';
import { normalizeMapId, type MapId } from '@core/MapDef';
import { WsClient } from './WsClient';
import { serverUrl, PROTOCOL_VERSION, type C2S, type NetEvent, type NetGameSnap, type NetHeroSnap, type NetRoomPlayer, type NetSnap2v2, type PlayerInfo, type S2C } from './protocol';
import { ensureGuestId, getToken, setToken, clearToken, setSavedNickname, getSavedNickname, setAccount, setAvatar, setUid } from '@ui/account';

/** 对局开始信息 (服务器 MatchStart; 1v1 用 playerHeroId/enemyHeroId, 2v2 用 heroes/me) */
export interface NetMatchStart {
  mapId: MapId;
  mode: '1v1' | '2v2';
  playerHeroId: HeroId;
  enemyHeroId: HeroId;
  enemyName: string;
  /** 2v2: 全量 4 英雄 (槽位序 0-3, [蓝0,蓝1,红0,红1]) */
  heroes?: { playerId: number; name: string; heroId: string; team: 'blue' | 'red'; slot: number }[];
  /** 2v2: 接收者自己的槽位 */
  me?: number;
}

/** 大厅连接回调 (供大厅 UI 刷新状态) */
export interface NetMatchCallbacks {
  /** 房间变化: 房号 / 槽位 (0=蓝 1=红) / 自己是否房主 */
  onRoom?: (room: { roomId: string; index: number } | null) => void;
  /** 房间成员变化 (2v2 建房等待: room_update 到达) */
  onRoomUpdate?: (data: { roomId: string; mode: '1v1' | '2v2'; players: NetRoomPlayer[] }) => void;
  /** 已进入匹配队列 (UI 显示匹配中) */
  onQueueing?: () => void;
  /** 匹配已取消 */
  onQueueCancelled?: () => void;
  /** 匹配超时 (服务器 180s 未配对) */
  onQueueTimeout?: () => void;
  /** 连接意外断开 */
  onDisconnect?: () => void;
  /** 服务器错误 */
  onError?: (message: string) => void;
  /** 在线玩家列表更新 (全量广播) */
  onPlayers?: (players: PlayerInfo[]) => void;
  /** 对局结束 (服务器判定; 1v1 走此回调) */
  onEnd?: (winner: 'player' | 'enemy' | 'draw', playerKills: number, enemyKills: number) => void;
  /** 账号鉴权结果 (auth_ok/auth_fail; 大厅刷新账号状态角标) */
  onAuth?: (info: { authed: boolean; nickname: string | null; reason?: string }) => void;
  /** 2v2 对局结束 (服务器 match_end mode=2v2) */
  onEnd2v2?: (data: {
    myTeam: 'blue' | 'red';
    winner: 'blue' | 'red' | 'draw';
    teamScores: [number, number];
    totalDamage: [number, number];
    kills: number[];
    heroNames: string[];
    reason?: string;
  }) => void;
}

export class NetMatch {
  /** 渲染镜像 (服务器快照同步于此; setPlayer 在开局前调用) */
  player!: Hero;
  /** 敌方镜像 (matchStart 后 bindEnemy) */
  enemy: Hero | null = null;

  playerKills = 0;
  enemyKills = 0;
  timeLeft = 300;
  winner: 'player' | 'enemy' | 'draw' | null = null;
  /** 2v2: 渲染镜像数组 (槽位序 0-3, [蓝0,蓝1,红0,红1]; matchStart 2v2 后 bindTeam) */
  teamHeroes: Hero[] = [];
  /** 2v2: 自己槽位 */
  meIndex = 0;
  /** 2v2: 队伍比分 [蓝, 红] */
  teamScores: [number, number] = [0, 0];
  /** 2v2: 队伍总伤害 [蓝, 红] (超时判据展示) */
  totalDamage: [number, number] = [0, 0];
  /** 2v2: 个人击杀 [槽0..3] */
  personalKills: number[] = [0, 0, 0, 0];
  /** 2v2: 队伍胜者 (blue/red/draw; 结算画面数据源) */
  teamWinner: 'blue' | 'red' | 'draw' | null = null;
  /** 2v2: 4 英雄名字 (结算 MVP 用, 槽位序) */
  teamHeroNames: string[] = [];
  /** 当前对局模式 */
  mode: '1v1' | '2v2' = '1v1';
  pickups: { x: number; y: number; isSuper: boolean }[] = [];
  /** 2v2: 召唤物快照 (刘泽中幻术 v0.95.0: 分身/假身; 渲染镜像同步) */
  summonSnaps: NetHeroSnap[] = [];

  /** 服务器身份 */
  playerId: number | null = null;
  /** 1v1 敌方英雄 id (match_start 下发; 结算/终结演出立绘用 — v0.99.1 修复 'avatar' 崩溃) */
  enemyHeroId: HeroId = 'huyufan';
  /** 本机昵称 (connect 时注册; VS 结算展示) */
  playerName = '';
  /** 账号已登录 (auth_ok 到达) */
  authed = false;
  /** 账号持久昵称 (auth_ok.nickname; 全局昵称源, 优先于 localStorage 玩家名) */
  accountNickname: string | null = null;
  /** 最近一次鉴权错误 (auth_fail.reason) */
  authError: string | null = null;
  /** 登录/注册操作等待 (auth_ok/auth_fail 到达时 resolve) */
  private authOpResolvers: ((r: { ok: boolean; nickname?: string; reason?: string }) => void)[] = [];
  /** 连接鉴权等待 (connect 阶段; auth_ok/fail 到达时 resolve) */
  private authWaiters: (() => void)[] = [];
  /** 敌方昵称 (match_start 下发; VS 结算展示 — 缺省 '对手') */
  enemyName = '对手';
  /** 当前房间号 */
  roomId: string | null = null;
  /** 在线玩家列表 (服务器全量广播; 大厅 UI 渲染) */
  players: PlayerInfo[] = [];
  /** 对局是否已开始 */
  started = false;
  /** 对局开始信息 (等待 resolve) */
  private startInfo: NetMatchStart | null = null;
  private startResolvers: ((info: NetMatchStart) => void)[] = [];
  /** 身份确认等待 (welcome 到达时 resolve) */
  private welcomeResolvers: ((playerId: number) => void)[] = [];

  /** 传输层 (在线=WsClient / P2P=DataChannel 适配器), 统一 send/connected/close 接口 */
  private ws: { connected: boolean; send(msg: C2S): void; close(): void; connect?(): Promise<void> };
  private cb: NetMatchCallbacks;
  private destroyed = false;

  // 快照/事件缓冲
  private lastSnap: NetGameSnap | null = null;
  /** 2v2: 最新全量快照 (32Hz 广播) */
  private lastSnap2v2: NetSnap2v2 | null = null;
  /** 2v2 快照到达缓冲 (渲染延迟插值用, 消除走路 PPT; 仅在 state 到达时入列) */
  private snap2Buf: { snap: NetSnap2v2; t: number }[] = [];
  /** 快照到达缓冲 (渲染延迟插值用: 始终在两帧已知快照之间匀速补间, 消除顿挫) */
  private snapBuf: { snap: NetGameSnap; t: number }[] = [];
  /** 渲染延迟 (ms): 略滞后于最新快照, 保证插值窗口始终存在
   *  v0.99.1: 60→100 — 60ms 窗口扛不住移动网络抖动 (>60ms 间隙即冻结+恢复快进=走位瞬移) */
  private static readonly INTERP_LAG = 100;
  private lastSeq = 0;
  private eventQueue: NetEvent[] = [];
  /** 最近一次 RTT (ms, 性能侦测显示; -1=未测量/未连接) */
  rttMs = -1;
  private pingSeq = 0;
  /** 待回应的 RTT 测量 seq (-1=无) */
  private pingSentSeq = -1;
  private pingSentAt = 0;
  /** 输入变化检测: 上次已发送输入签名/时刻 (闲置 2Hz 重发保活, v0.99.0) */
  private lastInputSig = '';
  private lastInputSentAt = 0;
  /** 客户端看门狗: 最后收到服务器消息时刻 (v0.99.0, 档案 A4 遗留) */
  private lastMsgAt = 0;
  private watchdogTimer: number | null = null;

  /** 性能侦测: 发送一次 ping 测量延迟 (pong 到达时写入 rttMs) */
  measurePing(): void {
    if (!this.ws.connected) {
      this.rttMs = -1;
      return;
    }
    this.pingSeq++;
    this.pingSentSeq = this.pingSeq;
    this.pingSentAt = performance.now();
    this.ws.send({ type: 'ping', seq: this.pingSeq });
  }
  /** 设置暂停期间心跳 (防止服务器 6s 无消息判掉线) */
  private heartbeatTimer: number | null = null;
  private constructor(cb: NetMatchCallbacks, _name: string, transport?: { connected: boolean; send(msg: C2S): void; close(): void }) {
    this.cb = cb;
    // P2P 局域网模式: 外部注入 transport (DataChannel 适配器), 不建 WsClient
    if (transport) {
      this.ws = transport;
      return;
    }
    this.ws = new WsClient(serverUrl(), {
      onMessage: (msg) => this.handleMessage(msg),
      onClose: (ev) => this.handleClose(ev),
    });
  }

  /** P2P 局域网模式: 用外部 transport 构造 (不连正式服务器; 快照/事件由 P2P 数据通道注入) */
  static createP2P(name: string, cb: NetMatchCallbacks, transport: { connected: boolean; send(msg: C2S): void; close(): void }): NetMatch {
    const m = new NetMatch(cb, name, transport);
    m.playerName = name;
    return m;
  }

  /** P2P 数据源注入: 收到对端快照/事件消息时调用 (等效服务器 S2C) */
  ingestS2C(msg: S2C): void {
    if (this.destroyed) return;
    this.handleMessage(msg);
  }

  /** 改名: 通知服务器更新玩家列表中的名字 (服务器回广播 players_update) */
  rename(name: string): void {
    this.ws.send({ type: 'join', name });
  }

  /**
   * 独立鉴权连接 (v1.3.6 登录面板用): 未进大厅时建临时 ws 发 register/login, 等 auth_ok 落地凭证
   * 不 join 大厅, 用完即关; 成功即保存 token/账号/uid/昵称 (与大厅 connect 的 auth_ok 同一套落地)
   */
  static authStandalone(type: 'register' | 'login', account: string, password: string, nickname?: string): Promise<{ ok: boolean; nickname?: string; account?: string; reason?: string }> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (r: { ok: boolean; nickname?: string; account?: string; reason?: string }) => { if (!settled) { settled = true; clearTimeout(timer); try { ws.close(); } catch { /* 已关 */ } resolve(r); } };
      const ws = new WsClient(serverUrl(), {
        onMessage: (msg) => {
          const m = msg as { type?: string; token?: string; account?: string; avatar?: string; uid?: string; nickname?: string; reason?: string };
          if (m.type === 'auth_ok') {
            setToken(m.token ?? ''); setAccount(m.account ?? null); setAvatar(m.avatar ?? null); setUid(m.uid ?? null);
            if (m.nickname) setSavedNickname(m.nickname);
            done({ ok: true, nickname: m.nickname, account: m.account });
          } else if (m.type === 'auth_fail') {
            if (m.reason === 'bad_token') clearToken();
            done({ ok: false, reason: m.reason });
          }
        },
        onClose: () => done({ ok: false, reason: '未连接服务器' }),
      });
      const timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), 12000);
      void ws.connect()
        .then(() => ws.send({ type, account, password, nickname } as C2S))
        .catch(() => done({ ok: false, reason: '未连接服务器' }));
    });
  }

  /** 注册账号 (v1.1.0 账号=uid 合并: account 可空, 缺省系统生成合并 ID; 成功回 auth_ok) */
  register(account: string | undefined, password: string, nickname?: string): Promise<{ ok: boolean; nickname?: string; reason?: string }> {
    return this.authOp(() => this.ws.send({ type: 'register', account, password, nickname }));
  }

  /** 登录账号 (成功回 auth_ok, 失败回 auth_fail) */
  login(account: string, password: string): Promise<{ ok: boolean; nickname?: string; reason?: string }> {
    return this.authOp(() => this.ws.send({ type: 'login', account, password }));
  }

  /** 游客绑定账号 (protocol.bind: phone/account + password) */
  bindAccount(account: string, password: string): Promise<{ ok: boolean; nickname?: string; reason?: string }> {
    return this.authOp(() => this.ws.send({ type: 'bind', account, password }));
  }

  /** 修改昵称 (乐观更新本地, 服务器广播 players_update) */
  updateNickname(name: string): void {
    this.ws.send({ type: 'update_nickname', name });
    this.accountNickname = name;
    setSavedNickname(name);
  }

  /** 注册/登录/绑定统一: 发送动作并等待 auth_ok/auth_fail (10s 超时兜底) */
  private authOp(send: () => void): Promise<{ ok: boolean; nickname?: string; reason?: string }> {
    if (!this.ws.connected) return Promise.resolve({ ok: false, reason: '未连接服务器' });
    return new Promise<{ ok: boolean; nickname?: string; reason?: string }>((res) => {
      this.authOpResolvers.push(res);
      send();
      setTimeout(() => {
        const i = this.authOpResolvers.indexOf(res);
        if (i >= 0) {
          this.authOpResolvers.splice(i, 1);
          res({ ok: false, reason: '服务器响应超时，请重试' });
        }
      }, 10000);
    });
  }

  /** 绑定本机英雄渲染镜像 (由主流程在选人后构造) */
  setPlayer(player: Hero): void {
    this.player = player;
  }

  /** 连接服务器并注册身份 (v1.0.0: auth → join, 游客向后兼容) */
  static async connect(
    name: string,
    cb: NetMatchCallbacks,
  ): Promise<NetMatch> {
    const m = new NetMatch(cb, name);
    m.playerName = name;
    await m.ws.connect?.();
    // 账号鉴权: 发 auth (token 或 guestId) → 等 auth_ok/auth_fail (3s 超时兜底, 不阻塞大厅)
    m.ws.send({ type: 'auth', token: getToken(), guestId: ensureGuestId() });
    await m.waitForAuth(3000);
    // 加入大厅: 昵称优先用账号持久昵称 (auth_ok.nickname), 否则回落入参
    m.ws.send({ type: 'join', name: m.accountNickname || name });
    await m.waitForWelcome(); // 等身份确认 (welcome 带服务器分配的 playerId)
    return m;
  }

  /** 等待鉴权结果 (auth_ok/auth_fail 或超时; 游客回退不阻塞) */
  waitForAuth(timeoutMs: number): Promise<void> {
    if (this.authed || this.authError !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(), timeoutMs);
      this.authWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** 等待服务器身份确认 (connect 后自动调用; 大厅连接完成标志) */
  waitForWelcome(): Promise<number> {
    if (this.playerId !== null) return Promise.resolve(this.playerId);
    return new Promise((resolve) => this.welcomeResolvers.push(resolve));
  }

  /** 等待对局开始 (MatchStart 到达时 resolve) */
  waitForMatchStart(): Promise<NetMatchStart> {
    if (this.startInfo) return Promise.resolve(this.startInfo);
    return new Promise((resolve) => this.startResolvers.push(resolve));
  }

  /** 创建房间 (房主, 蓝方) */
  createRoom(mapId: string, heroId: string, mode: '1v1' | '2v2' = '1v1'): void {
    this.mode = mode;
    this.ws.send({ type: 'create_room', mapId, heroId, mode });
  }

  /** 加入房间 */
  joinRoom(roomId: string, heroId: string): void {
    this.ws.send({ type: 'join_room', roomId, heroId });
  }

  /** 快速匹配: 入队 (两人自动配对开局) */
  queue(heroId: string, mapId: string, mode: '1v1' | '2v2' = '1v1'): void {
    this.mode = mode;
    this.ws.send({ type: 'queue', heroId, mapId, mode });
  }

  /** 取消快速匹配 */
  cancelQueue(): void {
    this.ws.send({ type: 'cancel_queue' });
  }

  /** 离开房间 (未开局) */
  leaveRoom(): void {
    this.ws.send({ type: 'leave_room' });
    this.roomId = null;
    this.cb.onRoom?.(null);
  }

  /** 绑定敌方渲染镜像 (由主流程用 matchStart.enemyHeroId 构造) */
  bindEnemy(enemy: Hero): void {
    this.enemy = enemy;
  }

  /** 绑定 2v2 渲染镜像数组 (槽位序 0-3, [蓝0,蓝1,红0,红1]; 由主流程 matchStart 2v2 后构造) */
  bindTeam(heroes: Hero[], meIndex: number): void {
    this.teamHeroes = heroes;
    this.meIndex = meIndex;
    this.player = heroes[meIndex];
    this.teamHeroNames = heroes.map((h) => h.def.name);
    this.mode = '2v2';
  }

  /** 推进一帧: 发送输入 + 本地预测移动 + 消费事件 + 同步快照 (60Hz 硬切纠偏)
   *  v0.99.0 输入变化检测: 输入与上帧一致时最多 2Hz 重发 (保活), 变动时立即发送 —
   *  此前站桩不动也 60Hz 全量上行 (~50kbps), 现在闲置约 0.2kbps */
  step(_dt: number, input: { moveX: number; moveY: number; skill1: boolean; skill2: boolean; skillUlt: boolean; attack: boolean; switchTarget?: boolean }, onEvent: (e: NetEvent) => void): void {
    // 分段 try/catch: 精确定位对局异常来源 (toast 会显示 message)
    try {
      // 发送本帧输入 (服务器 64Hz tick 读取最新值); 2v2 时附带切目标信号
      const msg: { type: 'input'; moveX: number; moveY: number; skill1: boolean; skill2: boolean; skillUlt: boolean; attack: boolean; switchTarget?: boolean } = { type: 'input', ...input };
      if (input.switchTarget) msg.switchTarget = true;
      const sig = `${msg.moveX}|${msg.moveY}|${msg.skill1 ? 1 : 0}|${msg.skill2 ? 1 : 0}|${msg.skillUlt ? 1 : 0}|${msg.attack ? 1 : 0}|${msg.switchTarget ? 1 : 0}`;
      const now = performance.now();
      if (sig !== this.lastInputSig || now - this.lastInputSentAt >= 500) {
        this.lastInputSig = sig;
        this.lastInputSentAt = now;
        this.ws.send(msg);
      }
    } catch (e) {
      console.error('[step:send]', e);
      throw e;
    }
    try {
      // 事件消费 (快照附带, 服务器已排序)
      while (this.eventQueue.length > 0) {
        onEvent(this.eventQueue.shift()!);
      }
    } catch (e) {
      console.error('[step:events]', e);
      throw e;
    }
    try {
      // 同步最新快照: 60Hz 快照差值极小, 直接硬切位置 (无 lerp 拉锯 → 不再一抽一抽)
      if (this.lastSnap) {
        this.syncSnap(this.lastSnap);
      }
      // 2v2: 同步全量快照 (4 英雄镜像)
      if (this.mode === '2v2' && this.lastSnap2v2) {
        this.syncSnap2v2(this.lastSnap2v2);
      }
    } catch (e) {
      console.error('[step:snap]', e);
      throw e;
    }
  }

  /** 开始保活心跳 (welcome 后全程 2s ping: 大厅/对局/暂停/结算通用保活, 防服务器判掉线) */
  startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.destroyed) {
        this.pingSeq++;
        this.ws.send({ type: 'ping', seq: this.pingSeq });
      }
    }, 2000);
  }

  /** 停止保活心跳 (从设置返回恢复对局时) */
  stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** 服务器消息分发 (任何消息都刷新看门狗计时) */
  private handleMessage(msg: S2C): void {
    this.lastMsgAt = performance.now();
    switch (msg.type) {
      case 'auth_ok':
        // v1.0.0 账号: 免密凭证落地 + 持久昵称为全局昵称源
        // v1.1.0: account 字段区分游客/已登录 (游客 token ≠ 账号登录)
        setToken(msg.token);
        setAccount(msg.account ?? null);
        setAvatar(msg.avatar ?? null);
        setUid(msg.uid ?? null); // 个人主页实装 20260814: 展示 uid 落地 (游客为 null 清空)
        this.authed = true;
        this.accountNickname = msg.nickname || getSavedNickname() || null;
        if (msg.nickname) setSavedNickname(msg.nickname);
        this.authError = null;
        for (const r of this.authOpResolvers.splice(0)) r({ ok: true, nickname: msg.nickname });
        for (const w of this.authWaiters.splice(0)) w();
        this.cb.onAuth?.({ authed: true, nickname: this.accountNickname });
        break;
      case 'auth_fail':
        // 游客向后兼容: 不阻塞, 继续 join
        this.authed = false;
        this.authError = msg.reason;
        // v1.2.1: 坏 token 清本地凭证 — 否则重连永远拿旧 token 白等 3s 后以游客进入, 无法再登录
        if (msg.reason === 'bad_token') clearToken();
        for (const r of this.authOpResolvers.splice(0)) r({ ok: false, reason: msg.reason });
        for (const w of this.authWaiters.splice(0)) w();
        this.cb.onAuth?.({ authed: false, nickname: null, reason: msg.reason });
        break;
      case 'welcome':
        // v0.99.0 协议版本协商: 不匹配 → 提示刷新并断开 (防旧客户端/旧服务器静默错乱)
        if (msg.protocolVersion !== PROTOCOL_VERSION) {
          this.cb.onError?.(`协议版本不匹配 (客户端 v${PROTOCOL_VERSION} / 服务器 v${msg.protocolVersion})，请刷新页面`);
          this.destroy();
          this.cb.onDisconnect?.();
          break;
        }
        this.playerId = msg.playerId;
        this.startHeartbeat(); // v0.99.0: 大厅保活 — 心跳从 welcome 全程伴随 (此前仅对局中, 大厅挂机 25s 变僵尸)
        this.startWatchdog();
        for (const r of this.welcomeResolvers.splice(0)) r(msg.playerId);
        break;
      case 'players_update':
        this.players = msg.players;
        this.cb.onPlayers?.(msg.players);
        break;
      case 'room_created':
        this.roomId = msg.roomId;
        this.cb.onRoom?.({ roomId: msg.roomId, index: 0 });
        break;
      case 'room_joined':
        this.roomId = msg.roomId;
        this.cb.onRoom?.({ roomId: msg.roomId, index: msg.playerIndex });
        break;
      case 'room_update':
        this.roomId = msg.roomId;
        this.cb.onRoomUpdate?.({ roomId: msg.roomId, mode: msg.mode, players: msg.players });
        break;
      case 'room_full':
        this.cb.onError?.('房间已满，请换一个房间');
        break;
      case 'room_not_found':
        this.cb.onError?.('房间不存在，请检查房号');
        break;
      case 'queueing':
        this.cb.onQueueing?.();
        break;
      case 'queue_cancelled':
        this.cb.onQueueCancelled?.();
        break;
      case 'queue_timeout':
        // v0.99.0: 服务器 180s 未配对超时通知
        this.cb.onQueueTimeout?.();
        break;
      case 'match_start': {
        this.mode = msg.mode === '2v2' ? '2v2' : '1v1';
        // v0.99.1: 记录敌方英雄 id (此前 NetMatch 无此字段, 结算时强转读 undefined → HEROES[undefined].avatar 崩溃)
        this.enemyHeroId = msg.enemyHeroId as HeroId;
        this.enemyName = msg.enemyName ?? '对手';
        // v0.99.0: 新对局重置序号与缓冲 (服务器每房间 seq 从 1 重计; 此前不重置, 同连接连打会丢弃全部快照)
        this.lastSeq = 0;
        this.lastSnap = null;
        this.lastSnap2v2 = null;
        this.snapBuf = [];
        this.snap2Buf = [];
        this.winner = null;
        const info: NetMatchStart = {
          mapId: normalizeMapId(msg.mapId),
          mode: this.mode,
          playerHeroId: msg.playerHeroId as HeroId,
          enemyHeroId: msg.enemyHeroId as HeroId,
          enemyName: msg.enemyName ?? '对手',
          heroes: msg.heroes,
          me: msg.me,
        };
        this.started = true;
        this.startInfo = info;
        for (const r of this.startResolvers.splice(0)) r(info);
        break;
      }
      case 'state':
        // 忽略重放旧快照 (按 seq 递增)
        if (msg.seq > this.lastSeq) {
          this.lastSeq = msg.seq;
          if (msg.mode === '2v2') {
            // 2v2: 全量快照路径 (插值缓冲只在快照到达时入列, v0.99.0 修复同值填充)
            this.lastSnap2v2 = msg.snap2v2;
            this.snap2Buf.push({ snap: msg.snap2v2, t: performance.now() });
            if (this.snap2Buf.length > 12) this.snap2Buf.shift(); // 保留 ~375ms 缓冲 (v0.99.1: 8→12 扛长抖动)
            this.eventQueue.push(...msg.events);
          } else {
            // 1v1: snapshot 路径
            this.snapBuf.push({ snap: msg.snapshot, t: performance.now() });
            if (this.snapBuf.length > 12) this.snapBuf.shift(); // 保留 ~375ms 缓冲 (v0.99.1: 8→12 扛长抖动)
            this.lastSnap = msg.snapshot;
            this.eventQueue.push(...msg.events);
          }
        }
        break;
      case 'match_end':
        this.playerKills = msg.playerKills ?? 0;
        this.enemyKills = msg.enemyKills ?? 0;
        // 心跳保持运行 (结算/大厅继续保活; 仅 destroy/断线时停止)
        if (msg.mode === '2v2') {
          // 2v2 结算: 按 me 队伍转 win/lose
          const myTeam: 'blue' | 'red' = this.meIndex < 2 ? 'blue' : 'red';
          const w = msg.winner;
          this.teamWinner = (w === 'blue' || w === 'red' || w === 'draw') ? w : null;
          this.winner = this.teamWinner === 'draw' ? 'draw'
            : this.teamWinner ? (this.teamWinner === myTeam ? 'player' : 'enemy') : null;
          this.teamScores = msg.teamScores ? [...msg.teamScores] as [number, number] : [0, 0];
          this.totalDamage = msg.totalDamage ? [...msg.totalDamage] as [number, number] : [0, 0];
          this.personalKills = msg.kills ?? [0, 0, 0, 0];
          const reason = this.teamWinner === 'draw' ? '平局收场'
            : this.teamWinner === myTeam ? '先得 10 分获胜'
            : '对方先得 10 分';
          this.cb.onEnd2v2?.({
            myTeam,
            winner: this.teamWinner ?? 'draw',
            teamScores: this.teamScores,
            totalDamage: this.totalDamage,
            kills: this.personalKills,
            heroNames: this.teamHeroNames.length === 4 ? this.teamHeroNames : ['蓝队A', '蓝队B', '红队A', '红队B'],
            reason,
          });
        } else {
          const w = msg.winner;
          this.winner = (w === 'player' || w === 'enemy' || w === 'draw') ? w : 'draw';
          this.cb.onEnd?.(this.winner, this.playerKills, this.enemyKills);
        }
        break;
      case 'pong':
        // 性能侦测: 计算 RTT (仅回应当前测量 seq, 心跳 pong 不干扰)
        if (this.pingSentSeq >= 0 && msg.seq === this.pingSentSeq) {
          this.rttMs = Math.round(performance.now() - this.pingSentAt);
          this.pingSentSeq = -1;
        }
        break;
      case 'ping':
        // v0.99.0: 应答服务器 10s 协议 ping (此前客户端无 pong 类型, 保活契约单边断)
        this.ws.send({ type: 'pong', seq: msg.seq });
        break;
      case 'error':
        this.cb.onError?.(msg.message);
        break;
    }
  }

  /** 连接关闭: 非主动 → 掉线处理 (v0.75.0 无重连, 直接通知上层; 服务器已判对方获胜)
   *  v0.99.0: 断开时停止心跳/看门狗 (此前定时器泄漏, 每 2s 空发直到刷新页面) */
  private handleClose(ev: { byClient: boolean }): void {
    if (ev.byClient || this.destroyed) return;
    this.destroyed = true;
    this.stopHeartbeat();
    this.stopWatchdog();
    this.cb.onDisconnect?.();
  }

  /** 客户端看门狗 (v0.99.0, 档案 A4 遗留): 15s 无任何服务器消息判定失联 (服务器 ping 10s 必刷新) */
  private startWatchdog(): void {
    if (this.watchdogTimer !== null) return;
    this.watchdogTimer = window.setInterval(() => {
      if (this.destroyed) return;
      if (performance.now() - this.lastMsgAt > 15_000) {
        this.stopHeartbeat();
        this.destroyed = true;
        this.stopWatchdog();
        this.ws.close();
        this.cb.onDisconnect?.();
      }
    }, 5000);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  /** 将快照写入渲染镜像 (60Hz 硬切, 差值极小) */
  private syncSnap(snap: NetGameSnap): void {
    // NaN 防御 + 诊断: 快照位置异常是渲染卡死的高危源
    for (const h of [snap.player, snap.enemy]) {
      if (!Number.isFinite(h.pos.x) || !Number.isFinite(h.pos.y)) {
        console.error('[在线] 快照位置 NaN!', h.id, h.pos);
        h.pos = { x: 400, y: 700 };
      }
    }
    this.syncHero(this.player, snap.player);
    if (this.enemy) this.syncHero(this.enemy, snap.enemy);
    this.playerKills = snap.playerKills;
    this.enemyKills = snap.enemyKills;
    this.timeLeft = snap.timeLeft;
    this.winner = snap.winner;
    this.pickups = snap.pickups.map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: p.isSuper }));
    // 召唤物快照 (刘泽中幻术): 渲染层据此同步分身与假身
    this.summonSnaps = snap.summons ?? [];
  }

  /** 将 2v2 全量快照写入渲染镜像 (4 英雄按槽位序同步; 全量视角无翻转)
   *  注: 插值缓冲入列已上移至 state 到达时 (v0.99.0, 修复同值填充) */
  private syncSnap2v2(snap: NetSnap2v2): void {
    for (let i = 0; i < 4 && i < this.teamHeroes.length; i++) {
      const h = snap.heroes[i];
      if (!h) continue;
      if (!Number.isFinite(h.pos.x) || !Number.isFinite(h.pos.y)) {
        console.error('[在线 2v2] 快照位置 NaN!', h.id, h.pos);
        h.pos = { x: 400, y: 700 };
      }
      this.syncHero(this.teamHeroes[i], h);
    }
    this.teamScores = [snap.teamScores[0] ?? 0, snap.teamScores[1] ?? 0];
    this.totalDamage = [snap.totalDamage[0] ?? 0, snap.totalDamage[1] ?? 0];
    this.timeLeft = snap.timeLeft;
    this.teamWinner = snap.winner;
    // v0.99.0: 2v2 绝对胜者 (blue/red) 映射为本人视角 (此前恒写 'player', 语义错乱)
    const myTeam: 'blue' | 'red' = this.meIndex < 2 ? 'blue' : 'red';
    this.winner = snap.winner === 'draw' ? 'draw'
      : snap.winner ? (snap.winner === myTeam ? 'player' : 'enemy') : null;
    this.pickups = snap.pickups.map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: p.isSuper }));
    // 召唤物快照 (刘泽中幻术): 渲染层据此创建/销毁/同步分身与假身
    this.summonSnaps = snap.summons ?? [];
    // 攻击目标已在 syncHero 中按快照 attackTarget 同步 (锁定目标 → 攻击线对准)
  }

  /** 渲染插值位置 (延迟缓冲插值: 渲染滞后 60ms, 始终在两帧已知快照间匀速补间, 消除顿挫) */
  renderInterp(hero: Hero): { x: number; y: number } {
    // 2v2: v0.94.5-fix 快照缓冲插值 (原硬切 → 走路 PPT); 缓冲不足时回退镜像位置
    if (this.mode === '2v2') {
      const buf = this.snap2Buf;
      if (buf.length < 2) return { x: hero.pos.x, y: hero.pos.y };
      const idx = this.teamHeroes.indexOf(hero);
      if (idx < 0) return { x: hero.pos.x, y: hero.pos.y };
      const targetT = performance.now() - NetMatch.INTERP_LAG;
      let i = 0;
      while (i < buf.length - 2 && buf[i + 1].t < targetT) i++;
      const a = buf[i];
      const b = buf[i + 1];
      const ah = a.snap.heroes[idx];
      const bh = b.snap.heroes[idx];
      if (!ah || !bh) return { x: hero.pos.x, y: hero.pos.y };
      const span = b.t - a.t;
      const t = span > 0 ? Math.min(1, Math.max(0, (targetT - a.t) / span)) : 0;
      const x = ah.pos.x + (bh.pos.x - ah.pos.x) * t;
      const y = ah.pos.y + (bh.pos.y - ah.pos.y) * t;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: hero.pos.x, y: hero.pos.y };
      return { x, y };
    }
    const buf = this.snapBuf;
    if (buf.length < 2) return { x: hero.pos.x, y: hero.pos.y };
    const targetT = performance.now() - NetMatch.INTERP_LAG;
    // 在缓冲中找 targetT 前后的两个快照 (i 指向 targetT 所在区间起点)
    let i = 0;
    while (i < buf.length - 2 && buf[i + 1].t < targetT) i++;
    const a = buf[i];
    const b = buf[i + 1];
    const span = b.t - a.t;
    const t = span > 0 ? Math.min(1, Math.max(0, (targetT - a.t) / span)) : 0;
    // v0.61.0-beta18: 用身份判断 (hero===player) 而非 team — 快照按视角个性化,
    // 红方设备 team='red' 时按 team 取反会把"自己"错取成敌方位置 (两台设备画面一致的根源)
    const isSelf = hero === this.player;
    const prev = isSelf ? a.snap.player : a.snap.enemy;
    const next = isSelf ? b.snap.player : b.snap.enemy;
    const x = prev.pos.x + (next.pos.x - prev.pos.x) * t;
    const y = prev.pos.y + (next.pos.y - prev.pos.y) * t;
    // NaN 防御: 插值结果异常时回退到镜像位置, 避免渲染崩溃
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      console.error('[在线] renderInterp 产生 NaN', { prev: prev.pos, next: next.pos, t });
      return { x: hero.pos.x, y: hero.pos.y };
    }
    return { x, y };
  }

  private syncHero(hero: Hero, snap: NetHeroSnap): void {
    hero.prevPos.x = hero.pos.x;
    hero.prevPos.y = hero.pos.y;
    // 还原 60 版: 快照直接硬切位置 (无移动预测纠偏)
    hero.pos.x = snap.pos.x;
    hero.pos.y = snap.pos.y;
    hero.facing = snap.facing;
    hero.hp = snap.hp;
    hero.maxHp = snap.maxHp;
    hero.state = snap.state;
    hero.shield = snap.shield;
    hero.shieldMax = snap.shieldMax;
    hero.skillCooldowns = [...snap.skillCooldowns] as [number, number, number];
    hero.aimingUlt = snap.aimingUlt;
    hero.attackIntent = snap.attackIntent;
    hero._empoweredAttack = snap.empoweredAttack;
    hero.invincible = snap.invincible;
    hero.invincibleTimer = snap.invincible ? 2 : 0;
    // v0.65.2: 同步隐身状态 (联机真隐身 — 敌方视角完全不可见渲染依赖此字段)
    hero.invisible = snap.invisible;
    // 攻击目标: 快照携带锁定目标位置 (2v2 手动切换后攻击线对准锁定目标) → 优先用快照值
    if (snap.attackTarget) {
      hero.attackTarget = { pos: snap.attackTarget, takeDamage: () => {} };
    } else {
      // v0.61.0-beta18: 身份判断 (不依赖 team, 防红方视角取反) — 1v1 兜底指向对方
      const foe = hero === this.player ? this.enemy : this.player;
      if (foe) hero.attackTarget = { pos: foe.pos, takeDamage: () => {} };
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stopHeartbeat(); // v0.94.5-fix: 销毁停保活
    this.stopWatchdog();
    this.ws.close();
  }
}
