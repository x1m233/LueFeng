// 配色 Token 单一数据源 — 三套配色 A/B/C
// 设计依据: docs/ui-design-system.md
// 注入方式: Vite 构建期 VITE_PALETTE 环境变量 → import.meta.env.VITE_PALETTE

export type PaletteKey = 'A' | 'B' | 'C';

/** 单个颜色的三态表示: PixiJS number / CSS hex / RGB 串(供 rgba()) */
export interface ColorValue {
  /** PixiJS Graphics fill/stroke 用的 0xRRGGBB number */
  pixi: number;
  /** CSS 用的 #RRGGBB 字符串 */
  css: string;
  /** RGB 通道串，供 rgba(var(--*-rgb), a) 使用 */
  rgb: string;
}

/** 配色 Token 完整字段 */
export interface PaletteColor {
  // 语义色
  ally: ColorValue;
  enemy: ColorValue;
  score: ColorValue;
  danger: ColorValue;
  success: ColorValue;
  // HP
  hpHigh: ColorValue;
  hpMid: ColorValue;
  hpLow: ColorValue;
  hpBg: ColorValue;
  // 背景
  bgBase: ColorValue;
  bgSurface: ColorValue;
  bgElevated: ColorValue;
  // 文字
  textPrimary: ColorValue;
  textSecondary: ColorValue;
  textMuted: ColorValue;
  // 边框/按钮
  border: ColorValue;
  borderHi: ColorValue;
  neutral: ColorValue;
  neutralHi: ColorValue;
  primary: ColorValue;
  // 阵营暗调(地图徽记/出生点背景用低饱和版)
  allyTint: ColorValue;
  enemyTint: ColorValue;
}

/** hex 字符串 → ColorValue 三态 */
function c(hex: string): ColorValue {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return {
    pixi: (r << 16) | (g << 8) | b,
    css: `#${h.toLowerCase()}`,
    rgb: `${r}, ${g}, ${b}`,
  };
}

// Palette A: 保留蓝红身份 + 精调数值 + 严格语义化 (推荐基准)
const A: PaletteColor = {
  ally: c('#3b82f6'),
  enemy: c('#ef4444'),
  score: c('#fbbf24'),
  danger: c('#ef4444'),
  success: c('#22c55e'),
  hpHigh: c('#22c55e'),
  hpMid: c('#facc15'),
  hpLow: c('#ef4444'),
  hpBg: c('#0a0f14'),
  bgBase: c('#0f172a'),
  bgSurface: c('#1e293b'),
  bgElevated: c('#273449'),
  textPrimary: c('#f1f5f9'),
  textSecondary: c('#94a3b8'),
  textMuted: c('#64748b'),
  border: c('#334155'),
  borderHi: c('#475569'),
  neutral: c('#334155'),
  neutralHi: c('#475569'),
  primary: c('#334155'),
  allyTint: c('#1e3a5a'),
  enemyTint: c('#4a1818'),
};

// Palette B: 换 Cyan vs Orange (色盲最佳对比对)
const B: PaletteColor = {
  ...A,
  ally: c('#06b6d4'),
  enemy: c('#f97316'),
  danger: c('#f97316'),
  allyTint: c('#0e3a4a'),
  enemyTint: c('#4a2410'),
};

// Palette C: 换 Cyan vs Magenta (赛博风克制)
const C: PaletteColor = {
  ...A,
  ally: c('#06b6d4'),
  enemy: c('#d946ef'),
  danger: c('#d946ef'),
  allyTint: c('#0e3a4a'),
  enemyTint: c('#4a184a'),
};

export const PALETTES: Record<PaletteKey, PaletteColor> = { A, B, C };

const RAW_PALETTE = import.meta.env.VITE_PALETTE ?? 'A';
const isValid = (k: string): k is PaletteKey => k === 'A' || k === 'B' || k === 'C';
export const PALETTE_KEY: PaletteKey = isValid(RAW_PALETTE) ? RAW_PALETTE : 'A';
if (!isValid(RAW_PALETTE)) {
  console.warn(`[Theme] Invalid VITE_PALETTE="${RAW_PALETTE}", falling back to A`);
}

export const PALETTE: PaletteColor = PALETTES[PALETTE_KEY];
