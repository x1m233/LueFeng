// 斜切面板 — 右上角 8px 45° 切角容器 (hud.md §2.1 签名元素)
// 用法: const panel = new BevelPanel({ width: 120, height: 40, fill: Theme.color.bgSurface.pixi });
//       panel.content.addChild(yourText);

import { Container, Graphics } from 'pixi.js';
import { chamferPath, CHAMFER, type ChamferDir } from '@ui/theme/geometry';

export interface BevelPanelOptions {
  width: number;
  height: number;
  /** 切角量 (默认 8px 签名) */
  chamfer?: number;
  /** 切角方向 (默认 TR 右上角) */
  dir?: ChamferDir;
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
}

/**
 * 斜切面板: Graphics 背景 (切角多边形) + Container 内容层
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

  /** 重绘背景 (颜色/边框变化时调用) */
  redraw(opts: Partial<BevelPanelOptions>): void {
    this.bg.clear();
    this.drawBg(this.bg, opts);
  }

  private drawBg(g: Graphics, opts: BevelPanelOptions | Partial<BevelPanelOptions>): void {
    const c = opts.chamfer ?? CHAMFER.md;
    const path = chamferPath(this.panelWidth, this.panelHeight, c, opts.dir ?? 'TR');
    g.poly(path);
    if (opts.fill !== undefined) {
      g.fill({ color: opts.fill, alpha: opts.fillAlpha ?? 1 });
    }
    if (opts.stroke !== undefined) {
      g.stroke({ color: opts.stroke, width: opts.strokeWidth ?? 2, alpha: opts.strokeAlpha ?? 1 });
    }
  }
}
