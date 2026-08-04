// 技能特效渲染 — 扁平极简几何
// 按 ADR-0002: 画质分档影响特效规模
// 消费 SkillEffectData，按 duration 衰减后回收

import { Container, Graphics } from 'pixi.js';
import type { SkillEffectData } from '@core/Skills';
import type { QualityConfig } from '@core/types';

interface ActiveEffect {
  data: SkillEffectData;
  gfx: Graphics;
  elapsed: number; // 已存在时间 (秒)
}

export class EffectRenderer {
  readonly container: Container;
  private active: ActiveEffect[] = [];
  private readonly effectScale: number;

  constructor(quality: QualityConfig) {
    this.container = new Container();
    this.container.zIndex = 50;
    this.effectScale = quality.effectScale;
  }

  /** 添加一个特效 (由 SkillContext.emitEffect 调用) */
  emit(effect: SkillEffectData): void {
    const gfx = new Graphics();
    this.drawEffect(gfx, effect);
    gfx.x = effect.pos.x;
    gfx.y = effect.pos.y;
    this.container.addChild(gfx);
    this.active.push({ data: effect, gfx, elapsed: 0 });
  }

  private drawEffect(gfx: Graphics, e: SkillEffectData): void {
    const s = this.effectScale;
    const r = (e.radius ?? 60) * s;

    switch (e.type) {
      case 'dash': {
        // 冲刺: 拖尾箭头
        gfx.poly([-30 * s, -8 * s, 30 * s, 0, -30 * s, 8 * s]).fill({ color: e.color, alpha: 0.6 });
        break;
      }
      case 'slash': {
        // 挥砍: 弧线
        gfx.arc(0, 0, 40 * s, -Math.PI / 3, Math.PI / 3).stroke({ width: 4 * s, color: e.color, alpha: 0.8 });
        break;
      }
      case 'aoe-burst': {
        // 范围爆发: 圆环
        gfx.circle(0, 0, r).stroke({ width: 4 * s, color: e.color, alpha: 0.7 });
        gfx.circle(0, 0, r * 0.7).fill({ color: e.color, alpha: 0.25 });
        break;
      }
      case 'ground-slam': {
        // 地面重击: 实心圆 + 裂纹
        gfx.circle(0, 0, r).fill({ color: e.color, alpha: 0.4 });
        gfx.circle(0, 0, r).stroke({ width: 3 * s, color: 0xffffff, alpha: 0.3 });
        for (let i = 0; i < 4; i++) {
          const a = (Math.PI / 2) * i;
          gfx.moveTo(0, 0).lineTo(Math.cos(a) * r, Math.sin(a) * r).stroke({ width: 2 * s, color: 0xffffff, alpha: 0.2 });
        }
        break;
      }
      case 'shield': {
        // 护盾: 环形
        gfx.circle(0, 0, 32 * s).stroke({ width: 3 * s, color: e.color, alpha: 0.8 });
        gfx.circle(0, 0, 32 * s).fill({ color: e.color, alpha: 0.1 });
        break;
      }
      case 'heal': {
        // 治疗: 十字光圈
        gfx.circle(0, 0, 28 * s).stroke({ width: 2 * s, color: e.color, alpha: 0.6 });
        const bar = 18 * s;
        gfx.rect(-3 * s, -bar, 6 * s, bar * 2).fill({ color: e.color, alpha: 0.8 });
        gfx.rect(-bar, -3 * s, bar * 2, 6 * s).fill({ color: e.color, alpha: 0.8 });
        break;
      }
      case 'burn': {
        // 灼烧: 小火苗圆点
        gfx.circle(0, 0, 14 * s).fill({ color: e.color, alpha: 0.7 });
        break;
      }
      case 'wave': {
        // 火浪: 沿 direction 方向的扇形
        const ang = Math.atan2(e.direction?.y ?? 0, e.direction?.x ?? 1);
        gfx.rotation = ang;
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.fill({ color: e.color, alpha: 0.28 });
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.stroke({ width: 3 * s, color: e.color, alpha: 0.7 });
        break;
      }
    }
  }

  /** 每帧更新 (渲染线程调用) */
  update(dt: number): void {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const eff = this.active[i];
      eff.elapsed += dt;
      const t = eff.elapsed / eff.data.duration; // 0~1

      if (t >= 1) {
        this.container.removeChild(eff.gfx);
        eff.gfx.destroy();
        this.active.splice(i, 1);
        continue;
      }

      // 衰减动画: 透明度 + 轻微缩放
      eff.gfx.alpha = 1 - t;
      const scale = 1 + t * 0.3;
      eff.gfx.scale.set(scale);
    }
  }
}
