// WebSocket 客户端 — 连接 / 发送 / 接收分发 / 断线回调
// 协议见 ./protocol.ts (TS 服务器权威, 共享定义)

import type { C2S, S2C } from './protocol';

export interface WsCallbacks {
  /** 收到任意服务器消息 (上层自行 switch) */
  onMessage: (msg: S2C) => void;
  /** 连接建立 */
  onOpen?: () => void;
  /** 连接关闭 (意外断开/服务器关闭; 主动 close 也会触发, 用 closedByClient 区分) */
  onClose?: (ev: { code: number; reason: string; byClient: boolean }) => void;
}

export class WsClient {
  private ws: WebSocket | null = null;
  private url: string;
  private cb: WsCallbacks;
  /** 主动关闭标记: 主动 close 不触发 onClose 重连逻辑 */
  private closedByClient = false;

  constructor(url: string, cb: WsCallbacks) {
    this.url = url;
    this.cb = cb;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** 建立连接 (resolve 于 open 或已有连接; reject 于连接失败) */
  connect(): Promise<void> {
    if (this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        reject(e);
        return;
      }
      this.closedByClient = false;
      this.ws = ws;

      ws.onopen = () => {
        this.cb.onOpen?.();
        resolve();
      };
      ws.onerror = () => {
        reject(new Error(`[net] 无法连接服务器 ${this.url}`));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as S2C;
          this.cb.onMessage(msg);
        } catch (e) {
          console.error('[net] 消息解析失败', ev.data, e);
        }
      };
      ws.onclose = (ev) => {
        this.ws = null;
        this.cb.onClose?.({ code: ev.code, reason: ev.reason, byClient: this.closedByClient });
      };
    });
  }

  /** 发送消息 (未连接时丢弃并告警) */
  send(msg: C2S): void {
    if (!this.connected) {
      console.warn('[net] 发送时未连接, 丢弃', msg.type);
      return;
    }
    this.ws!.send(JSON.stringify(msg));
  }

  /** 主动关闭 (不触发重连回调) */
  close(): void {
    this.closedByClient = true;
    this.ws?.close(1000, 'client close');
    this.ws = null;
  }
}
