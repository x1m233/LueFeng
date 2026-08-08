// Theme 出口 — Canvas 与 DOM 共用配色 Token
// Canvas: import { Theme } from '@ui/theme/Theme'; Theme.color.ally.pixi
// DOM:    applyThemeToDOM() 注入 CSS 变量 (启动 + 主题切换时调用)

import { PALETTE, getPaletteKey, type PaletteColor, type PaletteKey } from './palette';

export const Theme = {
  /** 配色 Token (固定引用, setPalette 时属性原地更新) */
  color: PALETTE,
  /** 当前 PaletteKey (getter, 每次读拿最新) */
  get paletteKey(): PaletteKey {
    return getPaletteKey();
  },
};

/** camelCase → kebab-case (hpHigh → hp-high) */
function toKebab(s: string): string {
  return s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

/**
 * 把当前配色 Token 注入到 documentElement 的 CSS 变量。
 * 每个字段生成两个变量: --{kebab} (hex) 和 --{kebab}-rgb (RGB 串)。
 * 可重入: setPalette 后调用会重新注入全部变量, DOM UI 立即变色。
 */
export function applyThemeToDOM(): void {
  const root = document.documentElement.style;
  for (const [key, val] of Object.entries(PALETTE)) {
    const kebab = toKebab(key);
    root.setProperty(`--${kebab}`, val.css);
    root.setProperty(`--${kebab}-rgb`, val.rgb);
  }
  root.setProperty('--danger-bg', 'rgba(var(--danger-rgb), 0.2)');
  root.setProperty('--btn-neutral', PALETTE.neutral.css);
  document.documentElement.setAttribute('data-palette', getPaletteKey());
}

export type { PaletteColor, PaletteKey };

// 统一 re-export 子模块 Token (组件可直接从子模块 import, 也可从 Theme 取)
export { chamferPath, chamferClipPath, CHAMFER, type ChamferDir } from './geometry';
export { DUR, ease, tween } from './motion';
export { FONT, FS, WEIGHT, BITMAP_CHARSET, DATA_PREFIX } from './typography';
export { getMotionConfig, type MotionConfig } from './quality';
export { setPalette, getPaletteKey, PALETTES, PALETTE_NAMES } from './palette';
