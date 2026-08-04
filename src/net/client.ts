// 在线对战客户端 — WebSocket 封装 (浏览器)
// 连接管理 + 输入上报 + 服务器消息分发
import type { HeroId } from '@core/types';
import type { C2S, NetInput, S2C } from './protocol';

export type NetEvents = {
  open: () => void;
  close: () => void;
  error: () => void;
  message: (msg: S2C) => void;
};

export class NetClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private listeners: Partial<Record<keyof NetEvents, Array<(...args: unknown[]) => void>>> = {};

  get connected(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  /** 连接服务器 (自动解析地址: ?server= 参数 > 原生 APK 公网地址 > 同域) */
  connect(): Promise<void> {
    if (this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      // Capacitor 原生环境 (APK): location.host 是 localhost, 必须连公网服务器
      const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
      const isNative = !!cap?.isNativePlatform?.();
      const params = new URLSearchParams(location.search);
      const host = params.get('server') ?? (isNative ? '124.221.0.97:5555' : null);
      const proto = isNative ? 'ws' : location.protocol === 'https:' ? 'wss' : 'ws';
      // 自定义服务器地址: 形如 "ws://1.2.3.4:8080/ws" 或 "1.2.3.4:8080"
      // 服务器只监听 /ws 路径, host 形式的地址必须拼上 /ws
      let url: string;
      if (host) {
        url = host.startsWith('ws') ? host : `${proto}://${host}/ws`;
      } else {
        url = `${proto}://${location.host}/ws`;
      }

      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.dispatch('open');
        resolve();
      };
      ws.onerror = () => {
        this.dispatch('error');
        reject(new Error('连接服务器失败'));
      };
      ws.onclose = () => {
        this.ws = null;
        this.dispatch('close');
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as S2C;
          this.dispatch('message', msg);
        } catch {
          /* 忽略无法解析的消息 */
        }
      };
    });
  }

  /** 进入匹配队列 */
  queue(hero: HeroId): void {
    this.send({ type: 'queue', hero });
  }

  cancelQueue(): void {
    this.send({ type: 'cancel-queue' });
  }

  /** 修改玩家名称 (在线大厅) */
  setName(name: string): void {
    this.send({ type: 'set-name', name });
  }

  /** 发起挑战 */
  challenge(targetId: string, hero: HeroId): void {
    this.send({ type: 'challenge', targetId, hero });
  }

  /** 接受挑战 */
  acceptChallenge(fromId: string, hero: HeroId): void {
    this.send({ type: 'accept-challenge', fromId, hero });
  }

  /** 拒绝挑战 */
  declineChallenge(fromId: string): void {
    this.send({ type: 'decline-challenge', fromId });
  }

  /** 取消挑战 */
  cancelChallenge(targetId: string): void {
    this.send({ type: 'cancel-challenge', targetId });
  }

  /** 创建房间 (房主) */
  createRoom(hero: HeroId): void {
    this.send({ type: 'create-room', hero });
  }

  /** 房主取消房间 */
  cancelRoom(): void {
    this.send({ type: 'cancel-room' });
  }

  /** 输入房间号加入 */
  joinRoom(roomId: string, hero: HeroId): void {
    this.send({ type: 'join-room', roomId, hero });
  }

  /** 上报一帧输入 (60Hz) */
  sendInput(input: NetInput): void {
    this.send({ type: 'input', seq: ++this.seq, input });
  }

  /** 离开对局 */
  leave(): void {
    this.send({ type: 'leave' });
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }

  on<K extends keyof NetEvents>(ev: K, fn: NetEvents[K]): void {
    const arr = this.listeners[ev] ?? ([] as Array<(...args: unknown[]) => void>);
    arr.push(fn as (...args: unknown[]) => void);
    this.listeners[ev] = arr;
  }

  private send(msg: C2S): void {
    if (this.connected) this.ws!.send(JSON.stringify(msg));
  }

  private dispatch<K extends keyof NetEvents>(ev: K, ...args: Parameters<NetEvents[K]>): void {
    this.listeners[ev]?.forEach((fn) => (fn as (...a: Parameters<NetEvents[K]>) => void)(...args));
  }
}

/** 将本地 InputState + 大招方向转为网络输入 */
export function toNetInput(state: {
  moveX: number;
  moveY: number;
  attack: boolean;
  skill1: boolean;
  skill2: boolean;
  skillUlt: boolean;
}, ultDir: { x: number; y: number } | null): NetInput {
  return { ...state, ultDir };
}
