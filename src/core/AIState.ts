// AI 状态定义 — 三层决策的维度枚举与难度配置 (纯逻辑层)
// 意图层: 大局方向 (打/撤/补给/抢包)  |  状态层: 意图内具体动作  |  技能层: 时机窗口
// ADR-0001: 可被 Node.js 服务器复用 (在线 AI 与单机 AI 同一套)

/** 距离四档 (相对攻击射程 R) */
export type DistanceBand = 'D1' | 'D2' | 'D3' | 'D4';
/** 血量四档 */
export type HealthBand = 'H1' | 'H2' | 'H3' | 'H4';
/** 双方血量差 (我方HP% − 敌方HP%) */
export type AdvantageBand = 'X+' | 'X-' | 'X0';

/** 意图层 — 5 大意图 */
export type Intent = 'REVENGE' | 'REPLENISH' | 'RETREAT' | 'PRESSURE' | 'DUEL';

/** 难度 */
export type AIDifficulty = 'rookie' | 'normal' | 'hard';

/** 难度配置 (叠加在所有决策层之上) */
export interface DifficultyCfg {
  /** 意图评估间隔 (秒) — 越大越迟钝 */
  intentInterval: number;
  /** 追击放弃阈值 (秒) — 追不到就回中距, 防被风筝遛狗 */
  chaseTimeout: number;
  /** 技能层模式: survive-only=只保命 (rookie); full=全开 */
  skillModes: 'survive-only' | 'full';
  /** 反杀激进度: 血量差阈值, 越小越激进 */
  revengeThreshold: number;
}

export const DIFFICULTY: Record<AIDifficulty, DifficultyCfg> = {
  rookie: { intentInterval: 0.8, chaseTimeout: 1.5, skillModes: 'survive-only', revengeThreshold: 30 },
  normal: { intentInterval: 0.5, chaseTimeout: 3.0, skillModes: 'full', revengeThreshold: 25 },
  hard:   { intentInterval: 0.3, chaseTimeout: 5.0, skillModes: 'full', revengeThreshold: 15 },
};

/** D 距离四档: D1 贴身 <0.5R | D2 输出 0.5R~R+15 | D3 拉扯 ~1.5R | D4 远距 */
export function distanceBand(dist: number, range: number): DistanceBand {
  if (dist < range * 0.5) return 'D1';
  if (dist <= range + 15) return 'D2';
  if (dist <= range * 1.5) return 'D3';
  return 'D4';
}

/** H 血量四档: H1>70% | H2 40~70% | H3 20~40% | H4<20% */
export function healthBand(ratio: number): HealthBand {
  if (ratio > 0.7) return 'H1';
  if (ratio > 0.4) return 'H2';
  if (ratio > 0.2) return 'H3';
  return 'H4';
}

/** X 血量差: X+ 明显优势(>+25) | X- 明显劣势(<-25) | X0 均势 */
export function advantageBand(diffPct: number): AdvantageBand {
  if (diffPct > 25) return 'X+';
  if (diffPct < -25) return 'X-';
  return 'X0';
}
