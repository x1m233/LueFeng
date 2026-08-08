// 斜切面板 — 右上角 8px 45° 切角容器 (hud.md §2.1 签名元素)
// 设计依据: docs/ui-design-system.md §1.1/§4.3/§6.4
// 用法: const panel = new BevelPanel({ width: 120, height: 40, side: 'ally', fill: Theme.color.bgSurface.pixi });
//       panel.content.addChild(yourText);
// 阵营签名: side='ally' → TR+BL 切角 + 蓝色条; side='enemy' → TL+BR 切角 + 红色条 (色盲友好, 形状本身即信息)

import { Container, Graphics } from 'pixi.js';
import { chamferPath, CHAMFER, type ChamferDir } from '@ui/theme/geometry';
import { Theme } from '@ui/theme/Theme';

/** 阵营身份 → 自动映射切角方向 + 默认语义色条 (设计系统 §1.1/§6.4) */
export type PanelSide = 'ally' | 'enemy' | 'neutral';

export interface BevelPanelOptions {
  width: number;
  height: number;
  /** 切角量 (默认 8px 签名) */
  chamfer?: number;
  /** 切角方向 (默认 'TR' 中性; 提供 side 时自动映射, 也可显式覆盖) */
  dir?: ChamferDir;
  /** 阵营身份: 自动映射切角方向 (我方 TR+BL / 敌方 TL+BR) + 默认语义色条 */
  side?: PanelSide;
  /** 填充色 (PixiJS number) */
  fill?: number;
  /** 填充透明度 */
  fillAlpha?: number;
  /** 边框色 */
  stroke?: number;
  /** 边框透明度 */
  strokeAlpha?: number;
  /** 边框宽度 (默认 2px) */
  strokeWidth?: number;
  /** 左侧语义色条 (蓝=我方/红=敌方/金=强调/灰=中性; side 提供时自动取对应阵营色) */
  barColor?: number;
  /** 语义色条宽度 (默认 4px) */
  barWidth?: number;
}

/** side → 切角方向映射 */
function sideDir(side: PanelSide): ChamferDir {
  return side === 'ally' ? 'TR+BL' : side === 'enemy' ? 'TL+BR' : 'TR';
}

/** side → 默认语义色条颜色 */
function sideBar(side: PanelSide): number {
  return side === 'ally' ? Theme.color.ally.pixi : side === 'enemy' ? Theme.color.enemy.pixi : Theme.color.neutral.pixi;
}

/**
 * 斜切面板: Graphics 背景 (切角多边形 + 可选语义色条) + Container 内容层
 * 性能: 背景仅在 redraw() 时 clear+重绘, 不每帧重画 (脏标记模式)
 */
export class BevelPanel extends Container {
  readonly bg: Graphics;
  readonly content: Container;
  readonly panelWidth: number;
  readonly panelHeight: number;

  constructor(opts: BevelPanelOptions) {
    super();
    this.panelWidth = opts.width;
    this.panelHeight = opts.height;

    this.bg = new Graphics();
    this.drawBg(this.bg, opts);
    this.addChild(this.bg);

    this.content = new Container();
    this.addChild(this.content);
  }

  /** 重绘背景 (颜色/边框/色条变化时调用) */
  redraw(opts: Partial<BevelPanelOptions>): void {
    this.bg.clear();
    this.drawBg(this.bg, opts);
  }

  private drawBg(g: Graphics, opts: BevelPanelOptions | Partial<BevelPanelOptions>): void {
    const c = opts.chamfer ?? CHAMFER.md;
    const dir: ChamferDir = opts.dir ?? (opts.side ? sideDir(opts.side) : 'TR');
    const path = chamferPath(this.panelWidth, this.panelHeight, c, dir);
    g.poly(path);
    if (opts.fill !== undefined) {
      g.fill({ color: opts.fill, alpha: opts.fillAlpha ?? 1 });
    }
    if (opts.stroke !== undefined) {
      g.stroke({ color: opts.stroke, width: opts.strokeWidth ?? 2, alpha: opts.strokeAlpha ?? 1 });
    }
    // 左侧语义色条: 按左缘形状裁切 (切角在左上/左下时同步内缩, 避免伸出多边形)
    const bar = opts.barColor ?? (opts.side ? sideBar(opts.side) : undefined);
    if (bar !== undefined) {
      const bw = opts.barWidth ?? 4;
      const { panelHeight: h } = this;
      const top = dir === 'TL+BR' ? c : 0;
      const bottom = dir === 'BL' || dir === 'TR+BL' ? h - c : h;
      g.poly([0, top, bw, top, bw, bottom, 0, bottom]);
      g.fill({ color: bar });
    }
  }
}
