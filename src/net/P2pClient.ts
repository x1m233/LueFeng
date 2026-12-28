// P2P 局域网从机 (加入者) — 通过官方服务器信令中继自动连接主机 (v1.3 简化)
// 流程: joinRoom(roomId, heroId) → POST /api/p2p/join 得 peerId → 轮询 poll 收 offer
//       → createAnswer → POST signal 回主机 → DataChannel open (对局数据 WebRTC 直连)
import type { C2S, S2C } from '../../src/net/protocol';
import type { HeroId } from '../../src/core/types';

/** 从机回调 */
export interface P2pClientCallbacks {
  /** DataChannel 建立 (可开局) */
  onOpen?: () => void;
  /** 连接关闭 (主机离开/网络断开) */
  onClose?: () => void;
}

const POLL_MS = 1000;

export class P2pClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private cb: P2pClientCallbacks;
  private heroId: HeroId;
  private _connected = false;
  private roomId = '';
  private peerId = '';
  private pollTimer: number | null = null;
  private seenSignals = new Set<string>();

  constructor(heroId: HeroId, cb: P2pClientCallbacks) {
    this.heroId = heroId;
    this.cb = cb;
  }

  get connected(): boolean {
    return this._connected;
  }

  /** 加入房间: POST /api/p2p/join → 轮询等主机 offer → 回 answer → 连接 */
  async joinRoom(roomId: string): Promise<void> {
    if (this.pc) throw new Error('已在连接中');
    this.roomId = roomId;
    const resp = await fetch(`/api/p2p/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId, heroId: this.heroId }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: 'join_failed' }));
      throw new Error(err.error === 'room_not_found' ? '房间不存在或已满' : '加入失败');
    }
    const { peerId } = (await resp.json()) as { peerId: string };
    this.peerId = peerId;
    this.pc = new RTCPeerConnection({ iceServers: [] });
    this.pc.ondatachannel = (ev) => {
      this.dc = ev.channel;
      this.setupChannel(this.dc);
    };
    // 开始轮询: 等主机 offer → 回 answer
    this.pollTimer = window.setInterval(() => void this.poll(), POLL_MS);
    await this.poll(); // 立即试一次
  }

  /** 本机 NetMatch transport.send: 把 input 发往主机 */
  send(msg: C2S): void {
    if (this.dc && this.dc.readyState === 'open') {
      try { this.dc.send(JSON.stringify(msg)); } catch { /* ignore */ }
    }
  }

  /** 关闭连接 (含离开房间) */
  close(): void {
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.roomId && this.peerId) {
      void fetch('/api/p2p/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: this.roomId, peer: this.peerId }),
      }).catch(() => { /* ignore */ });
    }
    try { this.dc?.close(); } catch { /* ignore */ }
    try { this.pc?.close(); } catch { /* ignore */ }
    this.pc = null;
    this.dc = null;
    this._connected = false;
  }

  /** 收到对端消息 (由 UI 接线: msg → net.ingestS2C(msg)) */
  onMessage(handler: (msg: S2C) => void): void {
    const dc = this.dc;
    if (!dc) return;
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as S2C;
        handler(msg);
      } catch { /* 忽略畸形 */ }
    };
  }

  // --- 内部 ---

  private setupChannel(dc: RTCDataChannel): void {
    dc.onopen = () => {
      this._connected = true;
      this.cb.onOpen?.();
    };
    dc.onclose = () => {
      this._connected = false;
      this.cb.onClose?.();
    };
  }

  private async poll(): Promise<void> {
    if (!this.pc || this._connected) return;
    try {
      const resp = await fetch(`/api/p2p/poll?roomId=${encodeURIComponent(this.roomId)}&peer=${encodeURIComponent(this.peerId)}`, { cache: 'no-store' });
      if (!resp.ok) return;
      const { messages } = (await resp.json()) as { messages: { from: string; data: { type?: string; sdp?: string; slot?: number } }[] };
      for (const m of messages) {
        const sigKey = `${m.from}:${(m.data as { type?: string }).type}`;
        if (this.seenSignals.has(sigKey)) continue;
        this.seenSignals.add(sigKey);
        const data = m.data as { type?: string; sdp?: string };
        if (data.type === 'offer' && data.sdp && !this._connected) {
          await this.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          await fetch('/api/p2p/signal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomId: this.roomId, from: this.peerId, to: 'host', data: { type: 'answer', sdp: this.pc.localDescription?.sdp } }),
          });
        }
      }
    } catch { /* 网络抖动忽略, 下轮重试 */ }
  }
}
