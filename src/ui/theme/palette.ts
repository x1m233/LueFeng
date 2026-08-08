// 配色 Token 单一数据源 — 三套配色 A/B/C 运行时可切换
// 设计依据: docs/ui-design-system.md
// 注入方式:
//   构建: VITE_PALETTE 环境变量 (保留兼容, 单包构建默认值)
//   运行: setPalette(key) 切换 + localStorage 持久化 ('yjh-palette')
//   DOM: applyThemeToDOM() 重新注入 CSS 变量立即生效
//   Canvas: 重进对局生效 (与画质切换一致)

export type PaletteKey = 'A' | 'D';

/** 主题显示名 (设置页 + 大厅主题弹窗共用) */
export const PALETTE_NAMES: Record<PaletteKey, string> = {
  A: '电竞蓝',
  D: '无畏红',
};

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
  primary: c('#3b82f6'),
  allyTint: c('#1e3a5a'),
  enemyTint: c('#4a1818'),
};

// Palette D: 无畏红 (原创) 品牌色调 — 米白 vs 品牌红 + 深蓝黑底
const D: PaletteColor = {
  ally: c('#ece8e1'),
  enemy: c('#ff4655'),
  score: c('#ffd166'),
  danger: c('#ff4655'),
  success: c('#22c55e'),
  hpHigh: c('#22c55e'),
  hpMid: c('#facc15'),
  hpLow: c('#ef4444'),
  hpBg: c('#0a0f14'),
  bgBase: c('#0f1923'),
  bgSurface: c('#1c2733'),
  bgElevated: c('#26333f'),
  textPrimary: c('#ece8e1'),
  textSecondary: c('#a8b3bd'),
  textMuted: c('#6b7a86'),
  border: c('#2e3a45'),
  borderHi: c('#3d4a56'),
  neutral: c('#2e3a45'),
  neutralHi: c('#3d4a56'),
  primary: c('#ff4655'),
  allyTint: c('#2a3036'),
  enemyTint: c('#4a1a20'),
};

export const PALETTES: Record<PaletteKey, PaletteColor> = { A, D };

const STORAGE_KEY = 'yjh-palette';
const isValid = (k: string): k is PaletteKey => k === 'A' || k === 'D';

/** 初始 key: localStorage > VITE_PALETTE > 'A' */
function resolveInitialKey(): PaletteKey {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && isValid(saved)) return saved;
  const env = import.meta.env.VITE_PALETTE ?? 'A';
  if (isValid(env)) return env;
  console.warn(`[Theme] Invalid VITE_PALETTE="${env}", falling back to A`);
  return 'A';
}

/**
 * 当前 PaletteKey (let 可变, 通过 getPaletteKey() 读取)
 * setPalette 时同步更新
 */
let _paletteKey: PaletteKey = resolveInitialKey();

/**
 * PALETTE 固定引用, 属性可原地修改 (Object.assign)
 * 这样所有持有 PALETTE 引用的模块 (Theme.color, 组件构造时存的引用) 都能看到新值
 * 注意: 已创建的 PixiJS Graphics 不会自动重绘, 需重进对局或手动 redraw
 */
export const PALETTE: PaletteColor = { ...PALETTES[_paletteKey] };

/** 读取当前 PaletteKey */
export function getPaletteKey(): PaletteKey {
  return _paletteKey;
}

/**
 * 运行时切换配色 (设置界面调用)
 * 原地更新 PALETTE 属性 + 持久化到 localStorage
 * 调用方需再调 applyThemeToDOM() 让 DOM CSS 变量立即更新
 * Canvas HUD 需重进对局生效 (与画质切换一致)
 */
export function setPalette(key: PaletteKey): void {
  if (!isValid(key)) return;
  Object.assign(PALETTE, PALETTES[key]);
  _paletteKey = key;
  localStorage.setItem(STORAGE_KEY, key);
}
