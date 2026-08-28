// 联机方式 (v1.3) — 官方服务器(默认) / 局域网联机 (P2P)
// 设置存储: localStorage['yjh-net-mode'] = 'official' | 'lan'
// 局域网房间发现: localStorage['luefeng.lan.rooms'] 广播 + storage 事件实时同步
//   (同源同浏览器可跨标签页实时; 跨设备需同一 origin 页面 — 手机浏览器打开同一局域网地址时生效)
import { toast } from './misc';

export type NetMode = 'official' | 'lan';

const NET_MODE_KEY = 'yjh-net-mode';
const LAN_ROOMS_KEY = 'luefeng.lan.rooms';
/** 房间广播过期时间 (ms): 建房者持续心跳, 超时自动从列表消失 */
const ROOM_TTL_MS = 8_000;
/** 心跳间隔 */
const HEARTBEAT_MS = 3_000;

/** 一个局域网房间条目 */
export interface LanRoomInfo {
  id: string;               // 房间标识 (建房会话 id)
  host: string;             // 房主名
  mode: '1v1' | '2v2';
  mapId: string;
  heroId: string;           // 房主英雄
  /** 最后心跳时刻 (发现方按此过滤过期房间) */
  ts: number;
}

/** 读取联机方式 (缺省官方服务器) */
export function readNetMode(): NetMode {
  return localStorage.getItem(NET_MODE_KEY) === 'lan' ? 'lan' : 'official';
}

/** 设置联机方式 */
export function setNetMode(m: NetMode): void {
  localStorage.setItem(NET_MODE_KEY, m);
}

/** 当前是否为局域网联机模式 */
export function isLanMode(): boolean {
  return readNetMode() === 'lan';
}

/** 设置页「联机方式」按钮绑定 (由 setupSettings 调用) */
export function bindNetModeRow(): void {
  const row = document.getElementById('net-mode-row');
  if (!row) return;
  const refresh = (): void => {
    const cur = readNetMode();
    row.querySelectorAll<HTMLElement>('.set-tag').forEach((el) => {
      el.classList.toggle('active', el.dataset.netmode === cur);
    });
  };
  row.querySelectorAll<HTMLElement>('.set-tag').forEach((el) => {
    el.addEventListener('click', () => {
      const m = el.dataset.netmode as NetMode | undefined;
      if (!m || m === readNetMode()) return;
      setNetMode(m);
      refresh();
      if (m === 'lan') {
        toast('已切换局域网联机：同一热点/WiFi 下可互相建房加入');
      } else {
        toast('已切换官方服务器：连接公网对战');
      }
    });
  });
  refresh();
}

// --- 局域网房间广播 (建房方) ---

let roomHeartbeatTimer: number | null = null;
let myRoomId: string | null = null;

/** 建房方: 开始广播房间 (每 3s 心跳写 localStorage; 停止建房/页面关闭自动消失) */
export function broadcastLanRoom(room: Omit<LanRoomInfo, 'ts'>): void {
  stopBroadcastLanRoom();
  myRoomId = room.id;
  const beat = (): void => {
    try {
      const all = readLanRooms();
      all.set(room.id, { ...room, ts: Date.now() });
      localStorage.setItem(LAN_ROOMS_KEY, JSON.stringify([...all.values()]));
    } catch { /* localStorage 满/禁用: 忽略 */ }
  };
  beat();
  roomHeartbeatTimer = window.setInterval(beat, HEARTBEAT_MS);
  // 页面关闭时清理自己的房间
  window.addEventListener('beforeunload', () => {
    removeLanRoom(room.id);
  }, { once: true });
}

/** 停止广播 (离开建房面板/开始对局时调用) */
export function stopBroadcastLanRoom(): void {
  if (roomHeartbeatTimer !== null) {
    window.clearInterval(roomHeartbeatTimer);
    roomHeartbeatTimer = null;
  }
  if (myRoomId) {
    removeLanRoom(myRoomId);
    myRoomId = null;
  }
}

function removeLanRoom(id: string): void {
  try {
    const all = readLanRooms();
    all.delete(id);
    localStorage.setItem(LAN_ROOMS_KEY, JSON.stringify([...all.values()]));
  } catch { /* ignore */ }
}

// --- 局域网房间发现 (加入方) ---

/** 读取当前局域网房间 (过滤过期条目) */
export function readLanRooms(): Map<string, LanRoomInfo> {
  try {
    const raw = localStorage.getItem(LAN_ROOMS_KEY);
    if (!raw) return new Map();
    const arr = JSON.parse(raw) as LanRoomInfo[];
    if (!Array.isArray(arr)) return new Map();
    const now = Date.now();
    const m = new Map<string, LanRoomInfo>();
    for (const r of arr) {
      if (r && typeof r.id === 'string' && now - (r.ts ?? 0) < ROOM_TTL_MS) m.set(r.id, r);
    }
    return m;
  } catch {
    return new Map();
  }
}

/** 订阅房间变化 (storage 事件跨标签页实时同步; 加入方 UI 用) */
export function subscribeLanRooms(cb: (rooms: Map<string, LanRoomInfo>) => void): () => void {
  const fire = (): void => cb(readLanRooms());
  const onStorage = (e: StorageEvent): void => {
    if (e.key === LAN_ROOMS_KEY) fire();
  };
  window.addEventListener('storage', onStorage);
  // 轮询兜底 (同页/无 storage 事件环境)
  const poll = window.setInterval(fire, ROOM_TTL_MS);
  fire();
  return () => {
    window.removeEventListener('storage', onStorage);
    window.clearInterval(poll);
  };
}
