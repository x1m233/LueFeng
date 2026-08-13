// 在线对战协议 (TS 服务器与客户端共享, v0.73.0 起为唯一实现)
// C2S: type=snake_case, 字段=camelCase; S2C: 同 (serde rename_all_fields)
// v0.99.0 (AI-05 全链路修复):
//   + PROTOCOL_VERSION=2 版本协商 (welcome 下发, 客户端校验, 不匹配即拒绝)
//   + C2S 增加 pong (客户端应答服务器 10s ping, 保活契约闭合)
//   + join 移除死字段 playerId/roomId (服务器从未使用)
//   + state 按 mode 判别联合收紧 (1v1 恒带 snapshot, 2v2 恒带 snap2v2)
//   + match_end.winner 强类型 ('player'|'enemy'|'draw'|'blue'|'red')
//   + S2C 增加 queue_timeout (匹配超时), 删除死消息 peer_left

/** 协议版本: 两端不符即拒绝服务 (防止旧客户端/旧服务器静默错乱) */
export const PROTOCOL_VERSION = 2;

/** 英雄快照 (Rust HeroSnapshot camelCase) */
export interface NetHeroSnap {
  id: string;
  name: string;
  /** 队伍 (v0.95.0 加: 召唤物渲染需区分蓝/红, 如双方都选刘泽中) */
  team?: 'blue' | 'red';
  /** 召唤物类型 (v0.95.0: clone=分身 / decoy=假身; 仅召唤物快照携带) */
  kind?: 'clone' | 'decoy';
  pos: { x: number; y: number };
  facing: number;
  hp: number;
  maxHp: number;
  state: 'alive' | 'dead';
  shield: number;
  shieldMax: number;
  skillCooldowns: [number, number, number];
  aimingUlt: boolean;
  attackIntent: boolean;
  empoweredAttack: boolean;
  invincible: boolean;
  invisible: boolean;
  /** 攻击目标位置 (锁定目标; 2v2 目标锁定指示器数据源) */
  attackTarget?: { x: number; y: number } | null;
}

/** 对局快照 (Rust GameSnapshot camelCase) */
export interface NetGameSnap {
  player: NetHeroSnap;
  enemy: NetHeroSnap;
  /** 召唤物快照 (刘泽中幻术 v0.95.0: 分身/假身, 渲染镜像同步) */
  summons: NetHeroSnap[];
  playerKills: number;
  enemyKills: number;
  timeLeft: number;
  winner: 'player' | 'enemy' | 'draw' | null;
  pickups: { pos: { x: number; y: number }; isSuper: boolean }[];
}

/** 2v2 全量快照 (Rust GameSnapshot2v2 camelCase) */
export interface NetSnap2v2 {
  heroes: NetHeroSnap[];          // 全局索引 0-3: [蓝0, 蓝1, 红0, 红1]
  /** 召唤物快照 (刘泽中幻术 v0.95.0: 分身/假身, 渲染镜像同步) */
  summons: NetHeroSnap[];
  me: number;                     // 接收者自己的槽位
  teamScores: [number, number];   // 队伍击杀 [蓝, 红]
  totalDamage: [number, number];  // 队伍总伤害 [蓝, 红]
  timeLeft: number;
  winner: 'blue' | 'red' | 'draw' | null;
  pickups: { pos: { x: number; y: number }; isSuper: boolean }[];
}

/** 房间成员信息 (room_update) */
export interface NetRoomPlayer {
  name: string;
  heroId: string;
  slot: number;
}

/** 2v2 对局成员信息 (match_start 全量) */
export interface NetMatchHero {
  playerId: number;
  name: string;
  heroId: string;
  team: 'blue' | 'red';
  slot: number;
}

/** 事件 (Rust GameEvent serde tag, kebab-case type) */
export interface NetEvent {
  type: 'skill' | 'pickup' | 'popup' | 'kill' | 'attack';
  kind?: string;
  pos?: { x: number; y: number };
  radius?: number;
  color?: number;
  team?: 'blue' | 'red';
  duration?: number;
  direction?: { x: number; y: number };
  dmg?: number;
  heal?: boolean;
  killerSide?: 'player' | 'enemy';
  killerName?: string;
  victimName?: string;
  side?: 'player' | 'enemy';
  skillId?: string;
  empowered?: boolean;
}

/** 客户端 → 服务器 */
export type C2S =
  | { type: 'join'; name: string }
  | { type: 'create_room'; mapId: string; heroId: string; mode?: '1v1' | '2v2' }
  | { type: 'join_room'; roomId: string; heroId: string }
  | { type: 'leave_room' }
  | { type: 'queue'; heroId: string; mapId: string; mode?: '1v1' | '2v2' }
  | { type: 'cancel_queue' }
  | { type: 'input'; moveX: number; moveY: number; skill1: boolean; skill2: boolean; skillUlt: boolean; attack: boolean; switchTarget?: boolean }
  | { type: 'ping'; seq: number }
  | { type: 'pong'; seq: number }
  // v1.0.0 账号系统 (AI-05 server 端): 鉴权时序 auth → join
  | { type: 'auth'; token?: string | null; guestId?: string | null }
  | { type: 'register'; account: string; password: string; nickname?: string }
  | { type: 'login'; account: string; password: string }
  | { type: 'bind'; phone?: string; account?: string; password: string }
  | { type: 'update_nickname'; name: string };

/** 在线玩家信息 (服务器玩家列表广播项; 与 Rust PlayerInfo 对齐) */
export interface PlayerInfo {
  id: number;
  name: string;
  /** 当前状态: idle=空闲 / queue=匹配中 / room=房间中 / game=对局中 */
  state: 'idle' | 'queue' | 'room' | 'game';
}

/** 结算胜者: 1v1 为收件人视角 ('player'/'enemy'), 2v2 为绝对队伍 ('blue'/'red') */
export type MatchWinner = 'player' | 'enemy' | 'draw' | 'blue' | 'red';

/** 对局快照消息 (v0.99.0 按 mode 判别联合: 1v1 恒带 snapshot, 2v2 恒带 snap2v2) */
export type StateMsg =
  | { type: 'state'; mode: '1v1'; snapshot: NetGameSnap; seq: number; events: NetEvent[] }
  | { type: 'state'; mode: '2v2'; snap2v2: NetSnap2v2; seq: number; events: NetEvent[] };

/** 服务器 → 客户端 */
export type S2C =
  | { type: 'welcome'; playerId: number; name: string; protocolVersion: number }
  | { type: 'players_update'; players: PlayerInfo[] }
  | { type: 'room_created'; roomId: string; mode: '1v1' | '2v2' }
  | { type: 'room_joined'; roomId: string; playerIndex: number; mode: '1v1' | '2v2' }
  | { type: 'room_update'; roomId: string; mode: '1v1' | '2v2'; players: NetRoomPlayer[] }
  | { type: 'queueing' }
  | { type: 'queue_cancelled' }
  | { type: 'queue_timeout' }
  | { type: 'room_full' }
  | { type: 'room_not_found' }
  | { type: 'match_start'; mapId: string; mode: '1v1' | '2v2'; playerHeroId?: string; enemyHeroId?: string; enemyName?: string; heroes?: NetMatchHero[]; me?: number }
  | StateMsg
  | { type: 'match_end'; mode: '1v1' | '2v2'; winner: MatchWinner; playerKills?: number; enemyKills?: number; teamScores?: [number, number]; totalDamage?: [number, number]; kills?: number[] }
  | { type: 'ping'; seq: number }
  | { type: 'pong'; seq: number }
  // v1.0.0 账号系统 (AI-05 server 端)
  | { type: 'auth_ok'; userId: number; token: string; nickname: string; uid: string | null; account: string | null; avatar: string | null }
  | { type: 'auth_fail'; reason: string }
  | { type: 'error'; code: string; message: string };

/** 服务器地址配置 (v0.78.0 收敛 — 公网正式服, 改服务器地址时只动这里) */
export const SERVER_HOST = '124.221.0.97';
export const SERVER_PORT = 5555;

/** 服务器地址: 页面从哪加载就连哪的主机
 *  本地开发 (vite, DEV): 连本机 5555 (TS 服务器)
 *  部署 (同端口托管): 页面端口即 WS 端口 (正式版 5555)
 *  APK 原生 (Capacitor): location.host 是 localhost, 必须连公网正式服
 *  可用 localStorage yjh-server-url 强制覆盖 */
export function serverUrl(): string {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('yjh-server-url') : null;
  if (saved) return saved;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  const isNative = !!cap?.isNativePlatform?.();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  if (isNative) return `${proto}://${SERVER_HOST}:${SERVER_PORT}/ws`;
  if (import.meta.env.DEV) return `${proto}://${location.hostname || '127.0.0.1'}:${SERVER_PORT}/ws`;
  // 部署: 同端口托管 — 页面来自哪个端口, WS 就连哪个端口 (正式版 5555)
  const port = location.port || '80';
  return `${proto}://${location.hostname || '127.0.0.1'}:${port}/ws`;
}
