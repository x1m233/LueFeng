// 对局驱动共享类型 (v0.73 移植自 wasm 版 WasmMatch 的类型层, 去除 wasm 依赖)
// 单机=TSMatch (TS 本地模拟) / 在线=NetMatch (服务器快照) 统一的事件契约

import type { SkillEffectData, SkillEffectType } from './Skills';

/** 输入 (对齐 @engine/Input InputState) */
export interface WasmInput {
  moveX: number;
  moveY: number;
  skill1: boolean;
  skill2: boolean;
  skillUlt: boolean;
  attack: boolean;
}

/** 事件对象 (Rust GameEvent serde tag 输出) */
export interface WasmEvent {
  type: 'skill' | 'pickup' | 'popup' | 'kill' | 'attack';
  // skill (SkillEffectData.kind) / popup (DamageKind: hit|dot|silent)
  kind?: string;
  pos?: { x: number; y: number };
  radius?: number;
  color?: number;
  team?: 'blue' | 'red';
  duration?: number;
  direction?: { x: number; y: number };
  // pickup / popup
  dmg?: number;
  heal?: boolean;
  // kill
  killerSide?: 'player' | 'enemy';
  killerName?: string;
  victimName?: string;
  // attack
  side?: 'player' | 'enemy';
  // skill 专属路由 (v0.93.0): 技能 id → 专属特效/音效
  skillId?: string;
  // attack 强化普攻标记 (wj-s2 火刃斩)
  empowered?: boolean;
}

/** 把事件转成渲染层特效数据 (wasm kind → TS type) */
export function toRenderEffect(e: WasmEvent): SkillEffectData | null {
  if (e.type !== 'skill' || !e.kind || !e.pos || e.color === undefined || !e.team || e.duration === undefined) {
    return null;
  }
  const eff: SkillEffectData = {
    type: e.kind as SkillEffectType,
    pos: { x: e.pos.x, y: e.pos.y },
    color: e.color,
    team: e.team,
    duration: e.duration,
  };
  if (e.radius !== undefined) eff.radius = e.radius;
  if (e.direction) eff.direction = { x: e.direction.x, y: e.direction.y };
  if (e.skillId) eff.skillId = e.skillId;
  return eff;
}
