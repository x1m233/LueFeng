// 在线对局宿主 — 服务器权威 (阶段5)
// 镜像策略与 WasmMatch 相同: TS Hero 保留为渲染镜像, 模拟全在 Rust 服务器内推进
// 每帧: step(dt, input) → 发送输入 + 消费事件(特效/飘字/击杀) + 从最新快照同步镜像
// 服务器 20Hz 快照 + 事件, 客户端 60Hz 渲染插值

import type { Hero } from '@core/Hero';
import type { HeroId } from '@core/types';
import { WsClient } from './WsClient';
import { serverUrl, type NetEvent, type NetGameSnap, type NetHeroSnap, type NetRoomPlayer, type NetSnap2v2, type PlayerInfo, type S2C } from './protocol';

/** 对局开始信息 (服务器 MatchStart; 1v1 用 playerHeroId/enemyHeroId, 2v2 用 heroes/me) */
export interface NetMatchStart {
  mapId: 'standard' | 'ring' | 'epoch';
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
  /** 对方离开/掉线 */
  onPeerLeft?: (message: string) => void;
  /** 对方已重连恢复 (收到新快照, 可移除掉线遮罩) */
  onPeerResume?: () => void;
  /** 连接意外断开 */
  onDisconnect?: () => void;
  /** 服务器错误 */
  onError?: (message: string) => void;
  /** 在线玩家列表更新 (全量广播) */
  onPlayers?: (players: PlayerInfo[]) => void;
  /** 对局结束 (服务器判定; 1v1 走此回调) */
  onEnd?: (winner: 'player' | 'enemy' | 'draw', playerKills: number, enemyKills: number) => void;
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
  /** 2v2 结算原始结果 ('blue'|'red'|'draw'; 实施工单按 me 队伍转 win/lose) */
  winnerRaw: string | null = null;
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

  /** 服务器身份 */
  playerId: number | null = null;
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

  private ws: WsClient;
  private cb: NetMatchCallbacks;
  private name: string;
  /** 断线重连状态 */
  private reconnectTimer: number | null = null;
  private reconnecting = false;
  private destroyed = false;

  // 快照/事件缓冲
  private lastSnap: NetGameSnap | null = null;
  /** 2v2: 最新全量快照 (30Hz 广播) */
  private lastSnap2v2: NetSnap2v2 | null = null;
  /** 快照到达缓冲 (渲染延迟插值用: 始终在两帧已知快照之间匀速补间, 消除顿挫) */
  private snapBuf: { snap: NetGameSnap; t: number }[] = [];
  /** 渲染延迟 (ms): 略滞后于最新快照, 保证插值窗口始终存在 (v0.61.0-beta20: 40→60 抵消网络快照抖动) */
  private static readonly INTERP_LAG = 60;
  private lastSeq = 0;
  private eventQueue: NetEvent[] = [];
  /** 最近一次 RTT (ms, 性能侦测显示; -1=未测量/未连接) */
  rttMs = -1;
  private pingSentAt = 0;

  // #region debug-point A:report
  /** 调试上报节流 (debug session: online-same-screen-lag) */
  private dbgLastTs = 0;
  /** 快照到达间隔统计 (网络抖动检测) */
  private dbgLastSnapT = 0;
  private dbgMaxSnapGap = 0;
  private dbgReport(hero: Hero, rendered: { x: number; y: number }): void {
    const now = performance.now();
    if (now - this.dbgLastTs < 1000) return;
    this.dbgLastTs = now;
    const s = this.snapBuf.length ? this.snapBuf[this.snapBuf.length - 1].snap : this.lastSnap;
    if (!s) return;
    fetch('http://124.221.0.97:7788/event', {
      method: 'POST',
      body: JSON.stringify({
        sessionId: 'online-same-screen-lag',
        runId: 'post-fix',
        hypothesisId: 'A',
        location: 'NetMatch.renderInterp',
        msg: '[DEBUG] render-interp',
        data: {
          playerId: this.playerId,
          roomId: this.roomId,
          heroId: hero.id,
          heroTeam: hero.team,
          isPlayer: hero === this.player,
          snapPlayer: { id: s.player.id, x: Math.round(s.player.pos.x), y: Math.round(s.player.pos.y) },
          snapEnemy: { id: s.enemy.id, x: Math.round(s.enemy.pos.x), y: Math.round(s.enemy.pos.y) },
          rendered: { x: Math.round(rendered.x), y: Math.round(rendered.y) },
          seq: this.lastSeq,
          // #region debug-point D:net-jitter
          rttMs: this.rttMs,
          maxSnapGapMs: Math.round(this.dbgMaxSnapGap),
          bufLen: this.snapBuf.length,
          // #endregion
        },
      }),
    }).catch(() => {});
    this.dbgMaxSnapGap = 0; // 上报后重置
  }
  // #endregion

  /** 性能侦测: 发送一次 ping 测量延迟 (pong 到达时写入 rttMs) */
  measurePing(): void {
    if (!this.ws.connected) {
      this.rttMs = -1;
      return;
    }
    this.pingSentAt = performance.now();
    this.ws.send({ type: 'ping', seq: 0 });
  }
  /** 设置暂停期间心跳 (防止服务器 6s 无消息判掉线) */
  private heartbeatTimer: number | null = null;
  private constructor(cb: NetMatchCallbacks, name: string) {
    this.cb = cb;
    this.name = name;
    this.ws = new WsClient(serverUrl(), {
      onMessage: (msg) => this.handleMessage(msg),
      onClose: (ev) => this.handleClose(ev),
    });
  }

  /** 改名: 通知服务器更新玩家列表中的名字 (服务器回广播 players_update) */
  rename(name: string): void {
    this.name = name;
    this.ws.send({ type: 'join', name, playerId: this.playerId, roomId: this.roomId });
  }

  /** 绑定本机英雄渲染镜像 (由主流程在选人后构造) */
  setPlayer(player: Hero): void {
    this.player = player;
  }

  /** 连接服务器并注册身份 (断线重连时带原 playerId + roomId 认领) */
  static async connect(
    name: string,
    cb: NetMatchCallbacks,
    reclaim: { playerId: number; roomId: string } | null = null,
  ): Promise<NetMatch> {
    const m = new NetMatch(cb, name);
    if (reclaim) {
      m.playerId = reclaim.playerId;
      m.roomId = reclaim.roomId;
      m.started = true; // 对局中断线重连: 恢复后继续收快照
    }
    await m.ws.connect();
    m.ws.send({ type: 'join', name, playerId: m.playerId, roomId: m.roomId });
    await m.waitForWelcome(); // 等身份确认 (welcome 带服务器分配的 playerId)
    return m;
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

  /** 推进一帧: 发送输入 + 本地预测移动 + 消费事件 + 同步快照 (60Hz 硬切纠偏) */
  step(_dt: number, input: { moveX: number; moveY: number; skill1: boolean; skill2: boolean; skillUlt: boolean; attack: boolean; switchTarget?: boolean }, onEvent: (e: NetEvent) => void): void {
    // 分段 try/catch: 精确定位对局异常来源 (toast 会显示 message)
    try {
      // 发送本帧输入 (服务器 60Hz 读取); 2v2 时附带切目标信号
      const msg: { type: 'input'; moveX: number; moveY: number; skill1: boolean; skill2: boolean; skillUlt: boolean; attack: boolean; switchTarget?: boolean } = { type: 'input', ...input };
      if (input.switchTarget) msg.switchTarget = true;
      this.ws.send(msg);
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

  /** 开始保活心跳 (进入设置暂停对局时, 每 2s 发 ping 防服务器判掉线) */
  startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.destroyed) this.ws.send({ type: 'ping', seq: 0 });
    }, 2000);
  }

  /** 停止保活心跳 (从设置返回恢复对局时) */
  stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** 服务器消息分发 */
  private handleMessage(msg: S2C): void {
    switch (msg.type) {
      case 'welcome':
        this.playerId = msg.playerId;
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
      case 'match_start': {
        this.mode = msg.mode === '2v2' ? '2v2' : '1v1';
        const info: NetMatchStart = {
          mapId: msg.mapId === 'ring' ? 'ring' : msg.mapId === 'epoch' ? 'epoch' : 'standard',
          mode: this.mode,
          playerHeroId: msg.playerHeroId as HeroId,
          enemyHeroId: msg.enemyHeroId as HeroId,
          enemyName: msg.enemyName ?? '对手',
          heroes: msg.heroes,
          me: msg.me,
        };
        this.started = true;
        this.startInfo = info;
        this.reconnecting = false;
        for (const r of this.startResolvers.splice(0)) r(info);
        // #region debug-point B:match-start
        fetch('http://124.221.0.97:7788/event', {
          method: 'POST',
          body: JSON.stringify({
            sessionId: 'online-same-screen-lag',
            runId: 'pre-fix',
            hypothesisId: 'B',
            location: 'NetMatch.match_start',
            msg: '[DEBUG] match-start',
            data: {
              playerId: this.playerId,
              roomId: this.roomId,
              playerHeroId: msg.playerHeroId,
              enemyHeroId: msg.enemyHeroId,
            },
          }),
        }).catch(() => {});
        // #endregion
        break;
      }
      case 'state':
        // 忽略重放旧快照 (按 seq 递增)
        if (msg.seq > this.lastSeq) {
          const now = performance.now();
          // #region debug-point D:net-jitter
          if (this.dbgLastSnapT > 0) {
            const gap = now - this.dbgLastSnapT;
            if (gap > this.dbgMaxSnapGap) this.dbgMaxSnapGap = gap;
          }
          this.dbgLastSnapT = now;
          // #endregion
          this.lastSeq = msg.seq;
          if (msg.snap2v2) {
            // 2v2: 全量快照路径
            this.lastSnap2v2 = msg.snap2v2;
            this.eventQueue.push(...msg.events);
          } else if (msg.snapshot) {
            // 1v1: snapshot 路径
            this.snapBuf.push({ snap: msg.snapshot, t: now });
            if (this.snapBuf.length > 8) this.snapBuf.shift(); // 保留 ~130ms 缓冲
            this.lastSnap = msg.snapshot;
            this.eventQueue.push(...msg.events);
          }
          // 快照恢复 = 对局继续 (对方重连/断线恢复), 通知上层移除掉线遮罩
          this.cb.onPeerResume?.();
        }
        break;
      case 'match_end':
        this.winnerRaw = msg.winner;
        this.playerKills = msg.playerKills ?? 0;
        this.enemyKills = msg.enemyKills ?? 0;
        if (msg.mode === '2v2') {
          // 2v2 结算: 按 me 队伍转 win/lose
          const myTeam: 'blue' | 'red' = this.meIndex < 2 ? 'blue' : 'red';
          this.teamWinner = (msg.winner === 'blue' || msg.winner === 'red' || msg.winner === 'draw') ? msg.winner : null;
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
          this.winner = msg.winner as 'player' | 'enemy' | 'draw';
          this.cb.onEnd?.(this.winner, this.playerKills, this.enemyKills);
        }
        break;
      case 'peer_left':
        this.cb.onPeerLeft?.(msg.message);
        break;
      case 'pong':
        // 性能侦测: 计算 RTT (measurePing 发送后记录时间)
        if (this.pingSentAt > 0) {
          this.rttMs = Math.round(performance.now() - this.pingSentAt);
          this.pingSentAt = 0;
        }
        break;
      case 'ping':
      case 'error':
        if (msg.type === 'error') this.cb.onError?.(msg.message);
        break;
    }
  }

  /** 连接关闭: 非主动 → 对局中自动重连 (服务器 15s 宽限) */
  private handleClose(ev: { byClient: boolean }): void {
    if (ev.byClient || this.destroyed) return;
    if (this.started && !this.winner) {
      this.scheduleReconnect();
    } else {
      this.cb.onDisconnect?.();
    }
  }

  /** 断线重连: 带原 playerId + roomId 认领, 服务器恢复槽位并重发 MatchStart */
  private scheduleReconnect(): void {
    if (this.reconnecting || this.destroyed) return;
    this.reconnecting = true;
    const tryOnce = async (): Promise<void> => {
      if (this.destroyed || this.winner) return;
      try {
        await this.ws.connect();
        this.ws.send({ type: 'join', name: this.name, playerId: this.playerId, roomId: this.roomId });
        // 连接成功即停止重连 (MatchStart 到达时恢复对局)
        this.reconnecting = false;
      } catch {
        // 重连失败: 1s 后重试, 直到宽限结束
        this.reconnecting = false;
        this.reconnectTimer = window.setTimeout(() => this.scheduleReconnect(), 1000);
      }
    };
    void tryOnce();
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
  }

  /** 将 2v2 全量快照写入渲染镜像 (4 英雄按槽位序同步; 全量视角无翻转) */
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
    this.winner = snap.winner ? (snap.winner === 'blue' || snap.winner === 'red' ? 'player' : 'draw') : null;
    this.pickups = snap.pickups.map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: p.isSuper }));
    // 攻击目标已在 syncHero 中按快照 attackTarget 同步 (锁定目标 → 攻击线对准)
  }

  /** 渲染插值位置 (延迟缓冲插值: 渲染滞后 60ms, 始终在两帧已知快照间匀速补间, 消除顿挫) */
  renderInterp(hero: Hero): { x: number; y: number } {
    // 2v2: 全量快照每帧硬切同步 (无 1v1 的 flip 插值窗口), 直接返回镜像位置
    if (this.mode === '2v2') {
      return { x: hero.pos.x, y: hero.pos.y };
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
    this.dbgReport(hero, { x, y });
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
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws.close();
  }
}
