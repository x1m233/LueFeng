// 画质分档 → 动效开关映射
// 设计依据: docs/ui-design-system.md §5.4 / hud.md §8
// 原则: 低画质保帧率, hitStop 不可砍 (手感核心)

import type { QualityTier } from '@core/types';

/** 画质分档动效开关 */
export interface MotionConfig {
  /** 屏幕过渡 (入场/出场 opacity+位移) */
  screenTransition: boolean;
  /** 震屏 */
  screenShake: boolean;
  /** 震屏幅度倍率 */
  shakeScale: number;
  /** 飘字动效 (false=静态显示后消失) */
  floatText: boolean;
  /** 按键回弹 (false=线性回归) */
  buttonRebound: boolean;
  /** 比分 scale pop */
  scorePop: boolean;
  /** 硬阴影 (硬投影按压) */
  hardShadow: boolean;
  /** 网格线 */
  gridLines: boolean;
  /** 飘字描边宽度 */
  floatTextStroke: number;
  /** hitStop — 不可砍 (手感核心) */
  hitStop: boolean;
}

const LOW: MotionConfig = {
  screenTransition: false,
  screenShake: false,
  shakeScale: 0.7,
  floatText: false,
  buttonRebound: false,
  scorePop: false,
  hardShadow: false,
  gridLines: false,
  floatTextStroke: 1,
  hitStop: true,
};

const MEDIUM: MotionConfig = {
  screenTransition: true,
  screenShake: true,
  shakeScale: 0.5,
  floatText: true,
  buttonRebound: false,
  scorePop: true,
  hardShadow: false,
  gridLines: true,
  floatTextStroke: 2,
  hitStop: true,
};

const HIGH: MotionConfig = {
  screenTransition: true,
  screenShake: true,
  shakeScale: 1.0,
  floatText: true,
  buttonRebound: true,
  scorePop: true,
  hardShadow: true,
  gridLines: true,
  floatTextStroke: 3,
  hitStop: true,
};

const MAP: Record<QualityTier, MotionConfig> = { low: LOW, medium: MEDIUM, high: HIGH };

/** 按画质档取动效配置 */
export function getMotionConfig(tier: QualityTier): MotionConfig {
  return MAP[tier];
}
