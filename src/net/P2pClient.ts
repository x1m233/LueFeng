// P2P 局域网从机 (加入者) — 接受主机 offer, 建立 WebRTC DataChannel, 快照喂 NetMatch
// 信令流程 (与 P2pHost 配套):
//   ① 从机粘贴主机 offer 文本 → generateAnswer() 返回待复制 answer (内含本机英雄选择)
//   ② 主机粘贴 answer → 连接建立 (DataChannel open)
//   ③ 从机把本机 NetMatch 的 transport 接给本类 (send→DataChannel / ingestS2C→NetMatch)
import type { C2S, S2C } from '../../src/net/protocol';
import type { HeroId } from '../../src/core/types';

/** 从机回调 */
export interface P2pClientCallbacks {
  /** DataChannel 建立 (可开局) */
  onOpen?: () => void;
  /** 连接关闭 (主机离开/网络断开) */
  onClose?: () => void;
}

export class P2pClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private cb: P2pClientCallbacks;
  private heroId: HeroId;
  private _connected = false;

  constructor(heroId: HeroId, cb: P2pClientCallbacks) {
    this.heroId = heroId;
    this.cb = cb;
  }

  get connected(): boolean {
    return this._connected;
  }

  /** 粘贴主机 offer (信令②): 返回待复制 answer 文本 (含英雄选择) */
  async generateAnswer(offerText: string): Promise<string> {
    if (this.pc) throw new Error('已在连接中');
    const offer = JSON.parse(offerText) as { sdp?: string; mode?: string; mapId?: string; slot?: number };
    if (!offer.sdp) throw new Error('offer 无效');
    this.pc = new RTCPeerConnection({ iceServers: [] });
    this.pc.ondatachannel = (ev) => {
      this.dc = ev.channel;
      this.setupChannel(this.dc);
    };
    await this.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    return JSON.stringify({ sdp: this.pc.localDescription!.sdp, heroId: this.heroId });
  }

  /** 主机侧已粘贴 answer 后, 等待 DataChannel open (由 setupChannel onopen 回调) */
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

  /** 本机 NetMatch transport.send: 把 input 发往主机 */
  send(msg: C2S): void {
    if (this.dc && this.dc.readyState === 'open') {
      try { this.dc.send(JSON.stringify(msg)); } catch { /* ignore */ }
    }
  }

  /** 关闭连接 */
  close(): void {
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
}
