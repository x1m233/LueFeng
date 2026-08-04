// Theme 出口 — Canvas 与 DOM 共用配色 Token
// Canvas: import { Theme } from '@ui/theme/Theme'; Theme.color.ally.pixi
// DOM:    applyThemeToDOM() 启动时注入 CSS 变量

import { PALETTE, PALETTE_KEY, type PaletteColor } from './palette';

export const Theme = {
  color: PALETTE,
  paletteKey: PALETTE_KEY,
};

/** camelCase → kebab-case (hpHigh → hp-high) */
function toKebab(s: string): string {
  return s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

/**
 * 把当前配色 Token 注入到 documentElement 的 CSS 变量。
 * 每个字段生成两个变量: --{kebab} (hex) 和 --{kebab}-rgb (RGB 串)。
 * 必须在 DOM UI 渲染前调用 (main() 开头)。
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
  document.documentElement.setAttribute('data-palette', PALETTE_KEY);
}

export type { PaletteColor };
