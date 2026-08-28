// P2P 局域网联机 — 房间注册 + 信令中继 (v1.3 简化: 服务器只做发现/转发, 对局数据走 WebRTC 直连)
// 协议 (HTTP, 轮询 ~1s):
//   POST /api/p2p/create {mode, mapId, heroId}         → {roomId}           房主建房
//   GET  /api/p2p/rooms                                 → {rooms:[...]}      房间列表 (加入方轮询)
//   POST /api/p2p/join {roomId, heroId}                 → {peerId}          加入方入房 (peerId='g1'|'g2'|'g3')
//   POST /api/p2p/signal {roomId, from, to, data}       → {ok}              信令入队 (offer/answer/ice)
//   GET  /api/p2p/poll?roomId=&peer=                    → {messages:[...]}  取发给自己的新信令 (轮询)
//   POST /api/p2p/leave {roomId, peer}                  → {ok}              离开/建房取消
// 房间 TTL: 建房后 5 分钟无人加入自动清理; 房主/全员离开即删
import { randomBytes } from 'node:crypto';

export interface P2pRoom {
  id: string;
  mode: '1v1' | '2v2';
  mapId: string;
  hostHeroId: string;
  createdAt: number;
  lastActive: number;
  /** 加入方列表 (peerId → heroId) */
  guests: Map<string, { heroId: string; joinedAt: number }>;
  /** 信令队列: `to` → 消息数组 */
  inbox: Map<string, { from: string; data: unknown }[]>;
}

const ROOM_TTL_MS = 5 * 60_000;
const INBOX_CAP = 32; // 每对端信令缓冲上限 (防刷爆内存)

const rooms = new Map<string, P2pRoom>();

/** 建房 (房主) */
export function createRoom(mode: string, mapId: string, heroId: string): { roomId: string } {
  const id = randomBytes(3).toString('hex').toUpperCase();
  const room: P2pRoom = {
    id,
    mode: mode === '2v2' ? '2v2' : '1v1',
    mapId,
    hostHeroId: heroId,
    createdAt: Date.now(),
    lastActive: Date.now(),
    guests: new Map(),
    inbox: new Map(),
  };
  rooms.set(id, room);
  prune();
  return { roomId: id };
}

/** 房间列表 (过滤过期) */
export function listRooms(): { id: string; mode: '1v1' | '2v2'; mapId: string; hostHeroId: string; createdAt: number }[] {
  prune();
  const out: { id: string; mode: '1v1' | '2v2'; mapId: string; hostHeroId: string; createdAt: number }[] = [];
  for (const r of rooms.values()) {
    out.push({ id: r.id, mode: r.mode, mapId: r.mapId, hostHeroId: r.hostHeroId, createdAt: r.createdAt });
  }
  return out;
}

/** 加入 (从机); 返回自己的 peerId; 房间不存在/已满返回 null */
export function joinRoom(roomId: string, heroId: string): { peerId: string } | null {
  const room = rooms.get(roomId);
  if (!room) return null;
  const cap = room.mode === '2v2' ? 3 : 1;
  if (room.guests.size >= cap) return null;
  room.lastActive = Date.now();
  const n = room.guests.size + 1;
  const peerId = `g${n}`;
  room.guests.set(peerId, { heroId, joinedAt: Date.now() });
  room.inbox.set(peerId, []);
  return { peerId };
}

/** 信令入队 (from → to); 未知对端丢弃 */
export function signal(roomId: string, from: string, to: string, data: unknown): boolean {
  const room = rooms.get(roomId);
  if (!room) return false;
  // 目标必须是 host 或已加入的 guest
  if (to !== 'host' && !room.guests.has(to)) return false;
  room.lastActive = Date.now();
  let q = room.inbox.get(to);
  if (!q) { q = []; room.inbox.set(to, q); }
  if (q.length >= INBOX_CAP) q.shift();
  q.push({ from, data });
  return true;
}

/** 取信令 (轮询; 返回后不清空 — 客户端按 from 去重) */
export function poll(roomId: string, peer: string): { from: string; data: unknown }[] {
  const room = rooms.get(roomId);
  if (!room) return [];
  const q = room.inbox.get(peer);
  return q ? [...q] : [];
}

/** 离开/建房取消 */
export function leave(roomId: string, peer: string): void {
  const room = rooms.get(roomId);
  if (!room) return;
  if (peer === 'host') {
    rooms.delete(roomId); // 房主离开 → 房间销毁
    return;
  }
  room.guests.delete(peer);
  room.inbox.delete(peer);
  room.lastActive = Date.now();
  // 从机离开: 房间保留 (房主可等待新加入者; 超时由 prune 清理)
}

/** 清理过期房间 */
function prune(): void {
  const now = Date.now();
  for (const [id, r] of rooms) {
    if (now - r.lastActive > ROOM_TTL_MS) rooms.delete(id);
  }
}
