// 切角几何系统 — chamferPath 生成斜切多边形顶点序列
// 设计依据: docs/ui-design-system.md §4 / design-system/junhao-pk/DESIGN-DECISIONS.md 任务3
// 签名: 右上角 8px 45° 统一斜切 (hud.md §2.1)

/** 切角方向 — 阵营编码 (色盲友好: 形状本身即信息) */
export type ChamferDir = 'TR' | 'BL' | 'TR+BL' | 'TL+BR' | 'none';

/** 切角尺寸阶梯 (px) */
export const CHAMFER = {
  sm: 6,   // 小按钮/标签/功能按钮
  md: 8,   // 标准按钮/面板 (默认签名: 右上 8px)
  lg: 12,  // 大招按钮/强调
  xl: 18,  // 全屏面板
} as const;

/**
 * 生成斜切多边形顶点序列 (供 PixiJS Graphics.poly() 使用)
 * 默认 TR: 仅切右上角 (hud.md 签名)
 * 阵营按钮: 我方 TR+BL, 敌方 TL+BR (ui-design-system.md §4.3)
 * @returns 平坦数组 [x0,y0, x1,y1, ...]
 */
export function chamferPath(
  w: number,
  h: number,
  size: number = CHAMFER.md,
  dir: ChamferDir = 'TR',
): number[] {
  const c = size;
  switch (dir) {
    case 'TR':    return [0, 0, w - c, 0, w, c, w, h, 0, h];
    case 'BL':    return [0, 0, w, 0, w, h, c, h, 0, h - c];
    case 'TR+BL': return [0, 0, w - c, 0, w, c, w, h, c, h, 0, h - c];
    case 'TL+BR': return [c, 0, w, 0, w - c, h, 0, h, 0, c];
    case 'none':  return [0, 0, w, 0, w, h, 0, h];
  }
}

/** DOM clip-path 字符串 (与 chamferPath 保持一致, 用于 DOM 表单视觉统一) */
export function chamferClipPath(size: number = CHAMFER.md, dir: ChamferDir = 'TR'): string {
  const c = size;
  switch (dir) {
    case 'TR':    return `polygon(0 0, calc(100% - ${c}px) 0, 100% ${c}px, 100% 100%, 0 100%)`;
    case 'BL':    return `polygon(0 0, 100% 0, 100% 100%, ${c}px 100%, 0 calc(100% - ${c}px))`;
    case 'TR+BL': return `polygon(0 0, calc(100% - ${c}px) 0, 100% ${c}px, 100% 100%, ${c}px 100%, 0 calc(100% - ${c}px))`;
    case 'TL+BR': return `polygon(${c}px 0, 100% 0, 100% calc(100% - ${c}px), 0 100%, 0 ${c}px)`;
    case 'none':  return 'none';
  }
}
