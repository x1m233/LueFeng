// 匹配服务 — 在线玩家注册表 + 二人队列匹配 + 挑战 + 房间号机制
import { WebSocket } from 'ws';
import { Room, type RoomPlayer } from './room';
import type { HeroId } from '../../src/core/types';
import type { NetInput, PlayerInfo, PlayerState, S2C } from '../../src/net/protocol';

interface Player {
  ws: WebSocket;
  id: string;
  name: string;
  state: PlayerState;
}

interface Queued {
  p: Player;
  hero: HeroId;
  createdAt: number;
}

/** 待处理的挑战: 目标玩家 id → 发起方与所选英雄 */
interface PendingChallenge {
  from: Player;
  hero: HeroId;
  createdAt: number;
}

/** 房间: 4 位房间号 → 房主与所选英雄 */
interface PendingRoom {
  host: Player;
  hero: HeroId;
  createdAt: number;
}

export class Matchmaking {
  private players = new Map<WebSocket, Player>();
  private queue: Queued[] = [];
  /** 对局中的连接 → 所在房间与阵营 */
  private active = new Map<WebSocket, { room: Room; side: 'blue' | 'red' }>();
  /** 待确认的挑战: 目标玩家 id → 挑战信息 */
  private challenges = new Map<string, PendingChallenge>();
  /** 待加入的房间: 4 位房间号 → 房主信息 */
  private rooms = new Map<string, PendingRoom>();
  private seq = 0;
  private pidSeq = 0;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  /** 新连接注册 (gateway 调用) */
  register(ws: WebSocket): void {
    const p: Player = { ws, id: `p${++this.pidSeq}`, name: `玩家${String(1000 + this.pidSeq).slice(1)}`, state: 'idle' };
    this.players.set(ws, p);
    this.send(ws, { type: 'welcome', selfId: p.id, players: this.list() });
    this.broadcast(); // 通知其他在线玩家有新玩家加入
    if (!this.sweepTimer) this.sweepTimer = setInterval(() => this.sweep(), 30000);
  }

  /** 修改玩家名称 (空名忽略, 最多 12 字) */
  setName(ws: WebSocket, name: string): void {
    const p = this.players.get(ws);
    if (!p) return;
    const n = (name || '').trim().slice(0, 12);
    if (!n) return;
    p.name = n;
    this.broadcast();
  }

  /** 进入匹配队列 */
  enqueue(ws: WebSocket, hero: HeroId): void {
    const p = this.players.get(ws);
    if (!p || p.state !== 'idle') return;
    p.state = 'queue';
    this.queue.push({ p, hero, createdAt: Date.now() });
    this.send(ws, { type: 'queued' });
    this.broadcast();
    this.tryMatch();
  }

  /** 取消排队 */
  dequeue(ws: WebSocket): void {
    const p = this.players.get(ws);
    this.queue = this.queue.filter((q) => q.p.ws !== ws);
    if (p && p.state === 'queue') {
      p.state = 'idle';
      this.broadcast();
    }
  }

  /** 发起挑战: 目标必须空闲 */
  challenge(ws: WebSocket, targetId: string, hero: HeroId): void {
    const from = this.players.get(ws);
    const target = this.findPlayer(targetId);
    if (!from || !target) return;
    if (from.state !== 'idle' || target.state !== 'idle') {
      this.send(ws, { type: 'error', message: '对方当前无法接受挑战' });
      return;
    }
    this.challenges.delete(targetId);
    this.challenges.set(targetId, { from, hero, createdAt: Date.now() });
    this.send(target.ws, { type: 'challenge', fromId: from.id, fromName: from.name, fromHero: hero });
  }

  /** 取消已发出的挑战 */
  cancelChallenge(ws: WebSocket, targetId: string): void {
    const ch = this.challenges.get(targetId);
    if (!ch || ch.from.ws !== ws) return;
    this.challenges.delete(targetId);
    const target = this.findPlayer(targetId);
    if (target) this.send(target.ws, { type: 'challenge-cancelled', fromId: ch.from.id });
  }

  /** 接受挑战 → 双方直接开房对局 */
  acceptChallenge(ws: WebSocket, fromId: string, hero: HeroId): void {
    const target = this.players.get(ws);
    const from = this.findPlayer(fromId);
    const ch = target ? this.challenges.get(target.id) : undefined;
    if (!target || !from || !ch || ch.from.id !== fromId) {
      this.send(ws, { type: 'error', message: '挑战已失效' });
      return;
    }
    if (from.state !== 'idle') {
      this.challenges.delete(target.id);
      this.send(ws, { type: 'error', message: '对方已离开，挑战失败' });
      return;
    }
    this.challenges.delete(target.id);
    this.createMatch(from, ch.hero, target, hero);
  }

  /** 拒绝挑战 */
  declineChallenge(ws: WebSocket, fromId: string): void {
    const target = this.players.get(ws);
    const ch = target ? this.challenges.get(target.id) : undefined;
    if (!target || !ch || ch.from.id !== fromId) return;
    this.challenges.delete(target.id);
    this.send(ch.from.ws, { type: 'challenge-declined', name: target.name });
  }

  /** 创建房间 (房主) */
  createRoom(ws: WebSocket, hero: HeroId): void {
    const p = this.players.get(ws);
    if (!p || p.state !== 'idle') return;
    let code = '';
    do {
      code = String(Math.floor(1000 + Math.random() * 9000));
    } while (this.rooms.has(code));
    p.state = 'room';
    this.rooms.set(code, { host: p, hero, createdAt: Date.now() });
    this.send(ws, { type: 'room-created', roomId: code });
    this.broadcast();
  }

  /** 房主取消房间 */
  cancelRoom(ws: WebSocket): void {
    const p = this.players.get(ws);
    if (!p || p.state !== 'room') return;
    for (const [code, r] of this.rooms) {
      if (r.host.ws === ws) {
        this.rooms.delete(code);
        break;
      }
    }
    p.state = 'idle';
    this.broadcast();
  }

  /** 加入房间: 双方英雄已定 → 直接开房对局 */
  joinRoom(ws: WebSocket, roomId: string, hero: HeroId): void {
    const p = this.players.get(ws);
    const room = this.rooms.get(roomId);
    if (!p || p.state !== 'idle') return;
    if (!room || room.host.ws === ws) {
      this.send(ws, { type: 'error', message: '房间不存在' });
      return;
    }
    this.rooms.delete(roomId);
    this.createMatch(room.host, room.hero, p, hero);
  }

  /** 连接断开: 移出队列/房间/挑战; 若在对局中则判对方获胜 */
  disconnect(ws: WebSocket): void {
    const p = this.players.get(ws);
    this.dequeue(ws);
    if (p) {
      // 清理房主房间
      for (const [code, r] of this.rooms) {
        if (r.host.ws === ws) {
          this.rooms.delete(code);
          break;
        }
      }
      // 清理挑战 (作为发起方 → 通知目标; 作为目标 → 通知发起方)
      for (const [targetId, ch] of this.challenges) {
        if (ch.from.ws === ws) {
          this.challenges.delete(targetId);
          const target = this.findPlayer(targetId);
          if (target) this.send(target.ws, { type: 'challenge-cancelled', fromId: p.id });
        } else if (targetId === p.id) {
          this.challenges.delete(targetId);
          // 目标断线: 通知发起方挑战已取消
          this.send(ch.from.ws, { type: 'challenge-cancelled', fromId: p.id });
        }
      }
      this.players.delete(ws);
      this.broadcast();
    }
    const entry = this.active.get(ws);
    if (entry) {
      entry.room.disconnect(entry.side);
      this.active.delete(ws);
    }
  }

  /** 转发对局中的输入 */
  forwardInput(ws: WebSocket, _seq: number, input: NetInput): void {
    const entry = this.active.get(ws);
    if (entry) entry.room.setInput(entry.side, input);
  }

  /** 队列凑齐两人 → 开房 */
  private tryMatch(): void {
    while (this.queue.length >= 2) {
      const a = this.queue.shift()!;
      const b = this.queue.shift()!;
      this.createMatch(a.p, a.hero, b.p, b.hero);
    }
  }

  /** 创建对局: a 蓝方, b 红方 (玩家名用于击杀播报) */
  private createMatch(a: Player, heroA: HeroId, b: Player, heroB: HeroId): void {
    const roomId = `r${++this.seq}`;
    const pa: RoomPlayer = { ws: a.ws, side: 'blue', name: a.name, hero: heroA };
    const pb: RoomPlayer = { ws: b.ws, side: 'red', name: b.name, hero: heroB };
    const room = new Room(roomId, pa, pb);

    this.active.set(a.ws, { room, side: 'blue' });
    this.active.set(b.ws, { room, side: 'red' });
    a.state = 'game';
    b.state = 'game';

    this.send(a.ws, { type: 'matched', matchId: roomId, yourSide: 'blue', enemyName: pb.name, enemyHero: heroB });
    this.send(b.ws, { type: 'matched', matchId: roomId, yourSide: 'red', enemyName: pa.name, enemyHero: heroA });

    this.broadcast();
    room.start();
  }

  private findPlayer(id: string): Player | undefined {
    for (const p of this.players.values()) if (p.id === id) return p;
    return undefined;
  }

  /** 当前在线玩家快照 */
  private list(): PlayerInfo[] {
    const out: PlayerInfo[] = [];
    for (const p of this.players.values()) out.push({ id: p.id, name: p.name, state: p.state });
    return out;
  }

  /** 广播玩家列表变化 */
  private broadcast(): void {
    const list = this.list();
    for (const p of this.players.values()) this.send(p.ws, { type: 'players', list });
  }

  /** 定时清理超时的挑战/房间/队列 */
  private sweep(): void {
    const now = Date.now();
    let changed = false;

    // 挑战: 60s 未接受 → 自动取消
    for (const [targetId, ch] of this.challenges) {
      if (now - ch.createdAt > 60000) {
        this.challenges.delete(targetId);
        this.send(ch.from.ws, { type: 'challenge-cancelled', fromId: targetId });
        const target = this.findPlayer(targetId);
        if (target) this.send(target.ws, { type: 'challenge-cancelled', fromId: ch.from.id });
        changed = true;
      }
    }

    // 房间: 120s 无人加入 → 自动关闭
    for (const [code, r] of this.rooms) {
      if (now - r.createdAt > 120000) {
        this.rooms.delete(code);
        if (r.host.state === 'room') r.host.state = 'idle';
        this.send(r.host.ws, { type: 'error', message: '房间超时已自动关闭' });
        changed = true;
      }
    }

    // 队列: 120s 未匹配 → 自动移出
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => {
      if (now - q.createdAt > 120000) {
        if (q.p.state === 'queue') q.p.state = 'idle';
        this.send(q.p.ws, { type: 'error', message: '匹配超时，请重新排队' });
        return false;
      }
      return true;
    });
    if (this.queue.length !== before) changed = true;

    if (changed) this.broadcast();
  }

  private send(ws: WebSocket, msg: S2C): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}
