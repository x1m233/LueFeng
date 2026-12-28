// WebSocket 客户端 — 连接 / 发送 / 接收分发 / 断线回调
// 协议见 ./protocol.ts (TS 服务器权威, 共享定义)
// v0.99.0 (AI-05 修复):
//   + CONNECTING 竞态: 二次 connect 复用同一 pending Promise (此前泄漏第二个 socket)
//   + 连接超时兜底: 10s 未 open → reject (此前 CONNECTING 中被关闭会永久悬挂)
//   + 旧 socket 的延迟 onclose 不再误清/误报新 socket (此前 close 后立即重连会被旧回调污染)
//   + 未连接发送丢弃 (上层 NetMatch 已保证发送前连接; 保留告警便于诊断)

import type { C2S, S2C } from './protocol';

export interface WsCallbacks {
  /** 收到任意服务器消息 (上层自行 switch) */
  onMessage: (msg: S2C) => void;
  /** 连接建立 */
  onOpen?: () => void;
  /** 连接关闭 (意外断开/服务器关闭; 主动 close 也会触发, 用 closedByClient 区分) */
  onClose?: (ev: { code: number; reason: string; byClient: boolean }) => void;
}

/** 连接超时 (ms) */
const CONNECT_TIMEOUT_MS = 10_000;

export class WsClient {
  private ws: WebSocket | null = null;
  private url: string;
  private cb: WsCallbacks;
  /** 主动关闭标记: 主动 close 不触发 onClose 重连逻辑 */
  private closedByClient = false;
  /** 进行中的连接 Promise (CONNECTING 竞态防护: 复用而非新建 socket) */
  private connectPromise: Promise<void> | null = null;

  constructor(url: string, cb: WsCallbacks) {
    this.url = url;
    this.cb = cb;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** 建立连接 (resolve 于 open 或已有连接; reject 于连接失败/超时/连接中关闭) */
  connect(): Promise<void> {
    if (this.connected) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: number | null = null;
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) window.clearTimeout(timer);
        this.connectPromise = null;
        fn();
      };
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        settle(() => reject(e instanceof Error ? e : new Error(String(e))));
        return;
      }
      this.closedByClient = false;
      this.ws = ws;

      timer = window.setTimeout(() => {
        // v0.99.0: 连接超时兜底 — 此前 CONNECTING 阶段被关闭会永久悬挂 await
        try { ws.close(); } catch { /* ignore */ }
        settle(() => reject(new Error(`[net] 连接服务器超时 ${this.url}`)));
      }, CONNECT_TIMEOUT_MS);

      ws.onopen = () => {
        settle(() => {
          this.cb.onOpen?.();
          resolve();
        });
      };
      ws.onerror = () => {
        settle(() => reject(new Error(`[net] 无法连接服务器 ${this.url}`)));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as S2C;
          this.cb.onMessage(msg);
        } catch (e) {
          console.error('[net] 消息解析失败', e);
        }
      };
      ws.onclose = (ev) => {
        // v0.99.0: 仅当仍是当前 socket 才清引用 — 旧 socket 的延迟 close 不再误清新连接
        if (this.ws === ws) this.ws = null;
        settle(() => reject(new Error(`[net] 连接已关闭 ${this.url}`)));
        this.cb.onClose?.({ code: ev.code, reason: ev.reason, byClient: this.closedByClient });
      };
    });
    return this.connectPromise;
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
