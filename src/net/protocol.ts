// 在线对战协议 — 纯类型定义，客户端与服务器共享 (ADR-0001)
// 服务器权威模拟: 客户端只上报输入，服务器广播状态快照

import type { HeroId, Vec2 } from '@core/types';
import type { SkillEffectData } from '@core/Skills';

/** 客户端 → 服务器 输入状态 (对齐 InputState + 大招方向) */
export interface NetInput {
  moveX: number;
  moveY: number;
  attack: boolean;
  skill1: boolean;
  skill2: boolean;
  skillUlt: boolean;
  /** 大招方向 (方向型技能拖拽瞄准; null=自动锁定) */
  ultDir: Vec2 | null;
}

/** 玩家在线状态 */
export type PlayerState = 'idle' | 'queue' | 'room' | 'game';

/** 在线玩家信息 (玩家列表) */
export interface PlayerInfo {
  id: string;
  name: string;
  state: PlayerState;
}

/** 客户端 → 服务器 消息 */
export type C2S =
  | { type: 'queue'; hero: HeroId }
  | { type: 'cancel-queue' }
  | { type: 'input'; seq: number; input: NetInput }
  | { type: 'leave' }
  // 在线大厅: 改名
  | { type: 'set-name'; name: string }
  // 挑战 (自由选人对战)
  | { type: 'challenge'; targetId: string; hero: HeroId }
  | { type: 'accept-challenge'; fromId: string; hero: HeroId }
  | { type: 'decline-challenge'; fromId: string }
  | { type: 'cancel-challenge'; targetId: string }
  // 房间号机制 (开黑)
  | { type: 'create-room'; hero: HeroId }
  | { type: 'cancel-room' }
  | { type: 'join-room'; roomId: string; hero: HeroId };

/** 服务器 → 客户端 英雄快照 (渲染代理用) */
export interface HeroSnapshot {
  side: 'blue' | 'red';
  x: number;
  y: number;
  facing: number;
  hp: number;
  maxHp: number;
  shield: number;
  alive: boolean;
  /** 技能冷却 (秒) */
  cds: number[];
  /** 强化普攻待发 */
  empowered: boolean;
}

/** 服务器 → 客户端 消息 */
export type S2C =
  // 在线大厅: 连接欢迎 (含自己的 id 与当前玩家列表)
  | { type: 'welcome'; selfId: string; players: PlayerInfo[] }
  // 玩家列表变化广播
  | { type: 'players'; list: PlayerInfo[] }
  // 收到挑战 (需弹窗确认)
  | { type: 'challenge'; fromId: string; fromName: string; fromHero: HeroId }
  // 对方取消了挑战
  | { type: 'challenge-cancelled'; fromId: string }
  // 对方拒绝了挑战
  | { type: 'challenge-declined'; name: string }
  // 房间创建成功 (含房间号)
  | { type: 'room-created'; roomId: string }
  // 通用错误提示
  | { type: 'error'; message: string }
  | { type: 'queued' }
  | { type: 'matched'; matchId: string; yourSide: 'blue' | 'red'; enemyName: string; enemyHero: HeroId }
  | { type: 'start'; heroBlue: HeroId; heroRed: HeroId; yourSide: 'blue' | 'red' }
  | { type: 'snapshot'; t: number; heroes: HeroSnapshot[]; score: [number, number]; winner: 'blue' | 'red' | null }
  | { type: 'effects'; list: SkillEffectData[] }
  | { type: 'killed'; killerSide: 'blue' | 'red'; killerName: string; victimName: string }
  | { type: 'end'; winner: 'blue' | 'red' };
