// P2P 局域网主机 (房主) — 本地权威模拟 + WebRTC 广播快照 (1v1/2v2)
// 架构: 主机本地跑 MatchSim(1v1)/TeamSim(2v2) 权威模拟, 每 tick 构造各玩家视角
//       快照 (复用 room.ts 逻辑) → DataChannel 广播给从机; 主机自身也走 ingestS2C
//       喂给本地 NetMatch 渲染镜像 (两端渲染路径完全一致).
// 信令: 官方服务器 HTTP 中继 (/api/p2p/*) — 房间注册 + offer/answer 自动交换,
//       零复制粘贴; 对局数据仍走 WebRTC DataChannel 直连.
//       ① 主机 createRoom() → POST create 得 roomId → 对每个槽位生成 offer → POST signal
//       ② 从机 joinRoom → 轮询收 offer → 回 answer
//       ③ 主机轮询收 answer → DataChannel open → 全员连接后 start() 开局
import { MatchSim, TeamSim, heroSnapshot } from '../../server/src/sim';
import type { NetInput } from '../../server/src/sim';
import type { S2C, NetEvent, NetGameSnap, NetSnap2v2, NetMatchHero, C2S } from '../../src/net/protocol';
import type { HeroId } from '../../src/core/types';

/** P2P 对局配置 (建房参数) */
export interface P2pHostConfig {
  mode: '1v1' | '2v2';
  mapId: string;
  /** 主机自己英雄 (槽 0) */
  selfHeroId: HeroId;
}

/** 主机回调 (对局生命周期, 供 UI 接线) */
export interface P2pHostCallbacks {
  /** 某从机 DataChannel 建立 (slot: 1v1=1 / 2v2=1,2,3) */
  onPeerOpen?: (slot: number) => void;
  /** 从机上报消息 (input / 其他) */
  onPeerMsg?: (slot: number, msg: C2S) => void;
  /** 对局结束 (sim 判定; winner 为绝对队伍视角) */
  onEnd?: (winner: 'blue' | 'red' | 'draw', rec: { mode: '1v1' | '2v2'; result: 'win' | 'lose' | 'draw'; kills: number; deaths: number } | null) => void;
}

interface Peer {
  slot: number;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  connected: boolean;
  heroId: HeroId | null;
}

const POLL_MS = 1000;

/** 主机侧: 建房 → 自动接受从机 → 开局跑权威模拟 */
export class P2pHost {
  readonly mode: '1v1' | '2v2';
  readonly mapId: string;
  private cfg: P2pHostConfig;
  private sim: MatchSim | TeamSim | null = null;
  private peers = new Map<number, Peer>();
  private seq = 0;
  private pendingEvents: NetEvent[] = [];
  private started = false;
  private ended = false;
  private cb: P2pHostCallbacks;
  private selfInput: NetInput = emptyInput();
  private peerInputs = new Map<number, NetInput>();
  /** 主机本地 state 注入 (由 UI 接给本机 NetMatch.ingestS2C) */
  onLocalState: ((msg: S2C) => void) | null = null;
  private timer: number | null = null;
  private roomId = '';
  private pollTimer: number | null = null;
  private seenSignals = new Set<string>();

  constructor(cfg: P2pHostConfig, cb: P2pHostCallbacks) {
    this.cfg = cfg;
    this.mode = cfg.mode;
    this.mapId = cfg.mapId;
    this.cb = cb;
    // sim 延迟到 start() 创建: 从机英雄在 join 阶段才上报
  }

  /** 建房 (信令①): POST /api/p2p/create → 对每个槽位生成 offer → POST signal → 轮询收 answer */
  async createRoom(): Promise<string> {
    if (this.roomId) return this.roomId;
    const resp = await fetch('/api/p2p/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: this.mode, mapId: this.mapId, heroId: this.cfg.selfHeroId }),
    });
    if (!resp.ok) throw new Error('建房失败');
    const { roomId } = (await resp.json()) as { roomId: string };
    this.roomId = roomId;
    // 生成全部槽位的 offer (1v1: 槽 1; 2v2: 槽 1,2,3)
    const slots = this.mode === '2v2' ? [1, 2, 3] : [1];
    for (const slot of slots) {
      await this.makeOfferForSlot(slot);
    }
    // 轮询收 answer
    this.pollTimer = window.setInterval(() => void this.pollAnswers(), POLL_MS);
    void this.pollAnswers();
    return roomId;
  }

  /** 当前房间号 */
  get id(): string {
    return this.roomId;
  }

  /** 已连接从机槽位列表 */
  connectedSlots(): number[] {
    return [...this.peers.values()].filter((p) => p.connected).map((p) => p.slot);
  }

  /** 从机英雄选择 (join 时经 signal 附带 heroId 上报, 或回落房主英雄) */
  private heroOf(slot: number): HeroId {
    return this.peers.get(slot)?.heroId ?? this.cfg.selfHeroId;
  }

  /** 全员连接后开局: 创建权威模拟 + 广播 match_start + 启动 64Hz 模拟循环 */
  start(): void {
    if (this.started) return;
    this.started = true;
    const mapId = normalizeMap(this.mapId);
    if (this.mode === '1v1') {
      this.sim = new MatchSim(this.cfg.selfHeroId, this.heroOf(1), mapId);
    } else {
      const four: [HeroId, HeroId, HeroId, HeroId] = [
        this.cfg.selfHeroId,
        this.heroOf(1),
        this.heroOf(2),
        this.heroOf(3),
      ];
      this.sim = new TeamSim(four, mapId);
    }
    this.peerInputs.clear();
    for (const p of this.peers.values()) {
      if (p.dc.readyState === 'open') p.dc.send(JSON.stringify(this.buildStartMsg(p.slot)));
    }
    this.onLocalState?.(this.buildStartMsg(0));
    this.timer = window.setInterval(() => this.tick(), 1000 / 64);
  }

  /** 本机输入注入 (本地 NetMatch transport.send 回调) */
  setSelfInput(msg: C2S): void {
    if (msg.type !== 'input') return;
    this.selfInput = {
      moveX: msg.moveX, moveY: msg.moveY,
      skill1: msg.skill1, skill2: msg.skill2, skillUlt: msg.skillUlt, attack: msg.attack,
      switchTarget: msg.switchTarget ?? false,
    };
  }

  /** 为指定槽位创建 offer 并发往服务器 (从机轮询收) */
  private async makeOfferForSlot(slot: number): Promise<void> {
    if (this.peers.has(slot)) return;
    const pc = new RTCPeerConnection({ iceServers: [] });
    const dc = pc.createDataChannel('luefeng-p2p');
    const peer: Peer = { slot, pc, dc, connected: false, heroId: null };
    dc.onopen = () => {
      peer.connected = true;
      this.cb.onPeerOpen?.(slot);
    };
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as C2S;
        if (msg.type === 'input') {
          this.peerInputs.set(slot, {
            moveX: msg.moveX, moveY: msg.moveY,
            skill1: msg.skill1, skill2: msg.skill2, skillUlt: msg.skillUlt, attack: msg.attack,
            switchTarget: msg.switchTarget ?? false,
          });
        }
        this.cb.onPeerMsg?.(slot, msg);
      } catch { /* 忽略畸形 */ }
    };
    dc.onclose = () => {
      peer.connected = false;
    };
    this.peers.set(slot, peer);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await fetch('/api/p2p/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: this.roomId,
        from: 'host',
        to: `g${slot}`,
        data: { type: 'offer', sdp: pc.localDescription?.sdp, slot, heroId: this.cfg.selfHeroId },
      }),
    });
  }

  /** 轮询收从机 answer (含 heroId 上报) */
  private async pollAnswers(): Promise<void> {
    if (!this.roomId) return;
    try {
      const resp = await fetch(`/api/p2p/poll?roomId=${encodeURIComponent(this.roomId)}&peer=host`, { cache: 'no-store' });
      if (!resp.ok) return;
      const { messages } = (await resp.json()) as { messages: { from: string; data: { type?: string; sdp?: string; slot?: number; heroId?: string } }[] };
      for (const m of messages) {
        const data = m.data as { type?: string; sdp?: string; slot?: number; heroId?: string };
        const slot = data.slot ?? 1;
        if (data.type === 'answer' && data.sdp) {
          const sigKey = `ans:${slot}`;
          if (this.seenSignals.has(sigKey)) continue;
          this.seenSignals.add(sigKey);
          const peer = this.peers.get(slot);
          if (!peer) continue;
          if (data.heroId) peer.heroId = data.heroId as HeroId;
          try {
            await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
          } catch { /* 并发重复 answer 忽略 */ }
        }
      }
    } catch { /* 网络抖动忽略, 下轮重试 */ }
  }

  /** 关闭主机 (释放 WebRTC/定时器 + 服务器房间) */
  destroy(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.roomId) {
      void fetch('/api/p2p/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: this.roomId, peer: 'host' }),
      }).catch(() => { /* ignore */ });
      this.roomId = '';
    }
    for (const p of this.peers.values()) {
      try { p.pc.close(); } catch { /* ignore */ }
    }
    this.peers.clear();
  }

  // --- 内部 ---

  private simOf(): MatchSim | TeamSim {
    if (!this.sim) throw new Error('P2P 对局未开局');
    return this.sim;
  }

  private tick(): void {
    if (this.ended) return;
    const sim = this.simOf();
    this.pendingEvents.length = 0;
    if (this.mode === '1v1') {
      const s = sim as MatchSim;
      s.step(1 / 64, this.selfInput, this.peerInputs.get(1) ?? emptyInput());
      this.pendingEvents.push(...s.events);
    } else {
      const s = sim as TeamSim;
      const inputs: (NetInput | null)[] = [
        this.selfInput,
        this.peerInputs.get(1) ?? null,
        this.peerInputs.get(2) ?? null,
        this.peerInputs.get(3) ?? null,
      ];
      s.step(1 / 64, inputs);
      this.pendingEvents.push(...s.events);
    }
    this.seq++;
    const events = this.pendingEvents;
    for (const p of this.peers.values()) {
      if (p.dc.readyState === 'open') p.dc.send(JSON.stringify(this.buildStateMsg(p.slot, events)));
    }
    this.onLocalState?.(this.buildStateMsg(0, events));
    const w = sim.winner;
    if (w && !this.ended) {
      this.ended = true;
      if (this.timer !== null) window.clearInterval(this.timer);
      this.timer = null;
      const end = this.buildEndMsg(w);
      for (const p of this.peers.values()) {
        if (p.dc.readyState === 'open') p.dc.send(JSON.stringify(end));
      }
      this.onLocalState?.(end);
      this.cb.onEnd?.(w, this.localRecord(w));
    }
  }

  /** 本地战绩 (主机个人视角: 槽 0 蓝方) */
  private localRecord(w: 'blue' | 'red' | 'draw'): { mode: '1v1' | '2v2'; result: 'win' | 'lose' | 'draw'; kills: number; deaths: number } | null {
    const sim = this.simOf();
    if (this.mode === '1v1') {
      const s = sim as MatchSim;
      return {
        mode: '1v1',
        result: w === 'draw' ? 'draw' : w === 'blue' ? 'win' : 'lose',
        kills: s.match.playerKills,
        deaths: s.match.enemyKills,
      };
    }
    const s = sim as TeamSim;
    return {
      mode: '2v2',
      result: w === 'draw' ? 'draw' : w === 'blue' ? 'win' : 'lose',
      kills: s.personalKills[0],
      deaths: 0,
    };
  }

  /** 构造某槽位视角的 match_start (1v1 个性化 / 2v2 全量+me) */
  private buildStartMsg(slot: number): S2C {
    if (this.mode === '2v2') {
      const heroes: NetMatchHero[] = [];
      const heroOf = (s: number, fb: HeroId): HeroId => this.peers.get(s)?.heroId ?? fb;
      const ids: HeroId[] = [this.cfg.selfHeroId, heroOf(1, this.cfg.selfHeroId), heroOf(2, this.cfg.selfHeroId), heroOf(3, this.cfg.selfHeroId)];
      for (let i = 0; i < 4; i++) {
        heroes.push({ playerId: i + 1, name: `玩家${i + 1}`, heroId: ids[i], team: i < 2 ? 'blue' : 'red', slot: i });
      }
      return { type: 'match_start', mapId: this.mapId, mode: '2v2', heroes, me: slot };
    }
    const s = this.simOf() as MatchSim;
    const foe = slot === 0 ? (s.red.id as HeroId) : (s.blue.id as HeroId);
    const me = slot === 0 ? (s.blue.id as HeroId) : (s.red.id as HeroId);
    return { type: 'match_start', mapId: this.mapId, mode: '1v1', playerHeroId: me, enemyHeroId: foe, enemyName: slot === 0 ? '对手' : '主机' };
  }

  /** 构造某槽位视角的 state (1v1 翻转 / 2v2 全量+me; 对齐 room.ts) */
  private buildStateMsg(slot: number, events: NetEvent[]): S2C {
    const sim = this.simOf();
    if (this.mode === '2v2') {
      const s = sim as TeamSim;
      const snap2v2: NetSnap2v2 = {
        heroes: s.heroes.map((h) => heroSnapshot(h)),
        summons: s.summons.list.map((sm) => ({ ...heroSnapshot(sm.hero), kind: sm.kind })),
        me: slot,
        teamScores: s.teamScores,
        totalDamage: s.totalDamage,
        timeLeft: s.timeLeft,
        winner: s.winner,
        pickups: s.pickupList,
      };
      return { type: 'state', mode: '2v2', snap2v2, seq: this.seq, events };
    }
    const s = sim as MatchSim;
    const blue = heroSnapshot(s.blue);
    const red = heroSnapshot(s.red);
    const winner0: 'player' | 'enemy' | 'draw' | null =
      s.winner === 'blue' ? 'player' : s.winner === 'red' ? 'enemy' : s.winner;
    if (slot === 0) {
      const snapshot: NetGameSnap = {
        player: blue, enemy: red,
        summons: s.summons.list.map((sm) => ({ ...heroSnapshot(sm.hero), kind: sm.kind })),
        playerKills: s.match.playerKills, enemyKills: s.match.enemyKills,
        timeLeft: s.timeLeft, winner: winner0, pickups: s.pickupList,
      };
      return { type: 'state', mode: '1v1', snapshot, seq: this.seq, events };
    }
    const snapshot: NetGameSnap = {
      player: red, enemy: blue,
      summons: s.summons.list.map((sm) => ({ ...heroSnapshot(sm.hero), kind: sm.kind })),
      playerKills: s.match.enemyKills, enemyKills: s.match.playerKills,
      timeLeft: s.timeLeft,
      winner: winner0 === 'player' ? 'enemy' : winner0 === 'enemy' ? 'player' : winner0,
      pickups: s.pickupList,
    };
    const flipped = events.map(flipEvent);
    return { type: 'state', mode: '1v1', snapshot, seq: this.seq, events: flipped };
  }

  /** 构造结算消息 (1v1 视角翻转 / 2v2 绝对队伍) */
  private buildEndMsg(w: 'blue' | 'red' | 'draw'): S2C {
    const sim = this.simOf();
    if (this.mode === '2v2') {
      const s = sim as TeamSim;
      return {
        type: 'match_end', mode: '2v2', winner: w,
        teamScores: s.teamScores, totalDamage: s.totalDamage, kills: s.personalKills,
      };
    }
    const s = sim as MatchSim;
    return { type: 'match_end', mode: '1v1', winner: w, playerKills: s.match.playerKills, enemyKills: s.match.enemyKills };
  }
}

/** 1v1 红方视角事件翻转 (对齐 room.ts flipEvent) */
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

function emptyInput(): NetInput {
  return { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false, switchTarget: false };
}

function normalizeMap(mapId: string): 'standard' | 'ring' | 'epoch' {
  if (mapId === 'ring') return 'ring';
  if (mapId === 'epoch') return 'epoch';
  return 'standard';
}
