// 核心类型定义 — 纯逻辑层，无 DOM / PixiJS 依赖
// 按 ADR-0001，此目录可被 Node.js 服务器复用

/** 阵营 */
export type Team = 'blue' | 'red';

/** 英雄 ID */
export type HeroId = 'wuxiaojun' | 'zhangxuanhao' | 'huyufan' | 'wanghaozhe' | 'liuzezhong';

/** 全部英雄 ID (v0.79.0 收敛: 取代 matchmaking/AI 各自维护的数组) */
export const ALL_HERO_IDS: readonly HeroId[] = ['wuxiaojun', 'zhangxuanhao', 'huyufan', 'wanghaozhe', 'liuzezhong'];

/** 画质档位 (还原 60 版: 无 custom 自定义档) */
export type QualityTier = 'low' | 'medium' | 'high';

/** 二维向量 */
export interface Vec2 {
  x: number;
  y: number;
}

/** 画质档位配置 — 帧率目标、分辨率缩放、特效预算 (还原 60 版) */
export interface QualityConfig {
  tier: QualityTier;
  /** 渲染分辨率缩放 (相对于 canvas CSS 尺寸) */
  resolution: number;
  /** 目标帧率 */
  targetFPS: number;
  /** 粒子预算 (同屏最大粒子数) */
  maxParticles: number;
  /** 特效缩放 (0~1，降低特效面积/亮度) */
  effectScale: number;
}

/** 设备像素比 (core 层需兼容 Node 环境) */
const DPR = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

/** 画质档位参数表 (还原 60 版: low 1.0/30, medium 1.5/60, high 2.0/60) */
export const QUALITY_PRESETS: Record<QualityTier, QualityConfig> = {
  low: {
    tier: 'low',
    resolution: Math.min(DPR, 1),
    targetFPS: 30,
    maxParticles: 20,
    effectScale: 0.5,
  },
  medium: {
    tier: 'medium',
    resolution: Math.min(DPR, 1.5),
    targetFPS: 60,
    maxParticles: 80,
    effectScale: 0.8,
  },
  high: {
    tier: 'high',
    resolution: Math.min(DPR, 2),
    targetFPS: 60,
    maxParticles: 200,
    effectScale: 1.0,
  },
};

/** 英雄基础属性 */
export interface HeroStats {
  maxHp: number;
  hpRegen: number;       // 每秒回血
  moveSpeed: number;     // 像素/秒
  attackDamage: number;
  attackRange: number;   // 像素
  attackSpeed: number;   // 每秒攻击次数
  armor: number;         // 伤害减免 (0~1)
  lifesteal: number;     // 普攻命中回血量
}

/** 技能类型 */
export type SkillType = 'active-small' | 'active-ultimate' | 'passive';

/** 技能定义 */
export interface SkillDef {
  id: string;
  name: string;
  type: SkillType;
  cooldown: number;      // 秒
  manaCost: number;
  description: string;
  /** 方向型技能 (长按拖拽方向摇杆自由瞄准) */
  directional?: boolean;
}

/** 英雄定义 */
export interface HeroDef {
  id: string;              // 英雄 id (正式英雄=HeroId)
  name: string;
  title: string;         // 称号
  portrait: string;      // 立绘路径
  avatar: string;        // 头像路径
  stats: HeroStats;
  skills: SkillDef[];
  /** 定位标签 */
  role: 'burst' | 'sustain' | 'marksman' | 'assassin' | 'illusion';
  /** 克制说明 */
  counterText: string;
  /** 英雄专属色 (对局形象/头像/状态栏辨识色; v1.3.13 用户拍板: 每位英雄独立配色) */
  color: number;
}
