// 双显数据仪表 — 环形进度 + 中央数字 (hud.md §2.2 / ui-design-system.md §7)
// 两种模式:
//   ring   — HP: 环背景 + 按 ratio 的弧线填充 (绿/黄/红 三态)
//   sector — CD: 扇形遮罩从满扫到空 + 中央倒计时数字
// 性能: 脏标记模式, 仅 ratio/label 变化时重绘, 不每帧 clear

import { Container, Graphics, Text } from 'pixi.js';
import { Theme } from '@ui/theme/Theme';
import { FONT, FS, DATA_PREFIX } from '@ui/theme/typography';

export interface DualGaugeOptions {
  /** 外半径 (px) */
  radius: number;
  /** 环宽 (px, 默认 2px — 设计系统 §7.1 细环规格) */
  strokeWidth?: number;
  /** 起始角度 (弧度, 默认 -π/2 = 顶部 12 点) */
  startAngle?: number;
  /** ring=HP 环形进度, sector=CD 扇形遮罩 */
  mode?: 'ring' | 'sector';
  /** 数字字号 (默认 FS.dataSm) */
  fontSize?: number;
  /** 是否加双竖线前缀 ‖ (默认 true) */
  prefix?: boolean;
  /** 数字颜色 (默认 textPrimary; 之后可用 setTextColor 覆盖) */
  textColor?: number;
}

/**
 * 双显仪表: 环形/扇形 + 中央数字
 * 数字即时 snap (0ms), 环/扇形变化由外部每帧调 update() 驱动脏重绘
 */
export class DualGauge extends Container {
  private readonly bgRing: Graphics;
  private readonly fillRing: Graphics;
  private readonly text: Text;
  private readonly opts: Required<DualGaugeOptions>;
  /** 当前比值 [0,1] */
  private _ratio = 1;
  private dirty = true;

  constructor(opts: DualGaugeOptions) {
    super();
    this.opts = {
      radius: opts.radius,
      strokeWidth: opts.strokeWidth ?? 2,
      startAngle: opts.startAngle ?? -Math.PI / 2,
      mode: opts.mode ?? 'ring',
      fontSize: opts.fontSize ?? FS.dataSm,
      prefix: opts.prefix ?? true,
      textColor: opts.textColor ?? Theme.color.textPrimary.pixi,
    };

    // 背景环 (整圆, 静态) 和 填充环 (按 ratio, 动态) 分开两个 Graphics
    this.bgRing = new Graphics();
    this.fillRing = new Graphics();
    this.addChild(this.bgRing);
    this.addChild(this.fillRing);

    this.text = new Text({
      text: '',
      style: {
        fontFamily: localStorage.getItem('yjh-font') === 'system'
          ? "'Fira Code', 'SF Mono', Consolas, monospace"
          : FONT.data,
        fontSize: this.opts.fontSize,
        fill: this.opts.textColor,
        fontWeight: '700',
        align: 'center',
      },
    });
    this.text.anchor.set(0.5);
    this.addChild(this.text);

    this.drawBg();
  }

  get ratio(): number {
    return this._ratio;
  }

  /**
   * 设置比值 + 显示文字
   * 数字即时更新, 环标记脏 (下次 update() 重绘)
   */
  setValue(ratio: number, label: string): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    const prefixed = this.opts.prefix ? `${DATA_PREFIX}${label}` : label;
    if (clamped !== this._ratio || this.text.text !== prefixed) {
      this._ratio = clamped;
      this.text.text = prefixed;
      this.dirty = true;
    }
  }

  /** 每帧调用: 仅脏时重绘填充环 (性能红线) */
  update(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.drawFill();
  }

  /** 设置数字颜色 (覆盖默认 textPrimary) */
  setTextColor(color: number): void {
    this.text.style.fill = color;
  }

  private drawBg(): void {
    const { radius, strokeWidth, mode } = this.opts;
    this.bgRing.clear();
    if (mode === 'ring') {
      // HP 模式: 整圆描边作背景
      this.bgRing.circle(0, 0, radius);
      this.bgRing.stroke({ color: Theme.color.bgElevated.pixi, width: strokeWidth, alpha: 0.6 });
    }
    // sector 模式无背景环 (遮罩直接画在 fillRing)
  }

  private drawFill(): void {
    const { radius, strokeWidth, startAngle, mode } = this.opts;
    this.fillRing.clear();

    if (mode === 'ring') {
      // HP 环: 按 ratio 画弧线描边
      if (this._ratio > 0) {
        const endAngle = startAngle + Math.PI * 2 * this._ratio;
        this.fillRing.arc(0, 0, radius, startAngle, endAngle);
        this.fillRing.stroke({ color: this.ringColor(), width: strokeWidth });
      }
    } else {
      // CD 扇形遮罩: 从满 (ratio=1, 无遮罩) 到空 (ratio=0, 全遮罩)
      if (this._ratio < 1) {
        const sweep = Math.PI * 2 * (1 - this._ratio);
        const endAngle = startAngle + sweep;
        this.fillRing.moveTo(0, 0);
        this.fillRing.arc(0, 0, radius, startAngle, endAngle);
        this.fillRing.closePath();
        this.fillRing.fill({ color: 0x000000, alpha: 0.6 });
      }
    }
  }

  /** 按 ratio 选 HP 档位色 (>50% 绿, 25-50% 黄, <25% 红) */
  private ringColor(): number {
    if (this._ratio > 0.5) return Theme.color.hpHigh.pixi;
    if (this._ratio > 0.25) return Theme.color.hpMid.pixi;
    return Theme.color.hpLow.pixi;
  }
}
