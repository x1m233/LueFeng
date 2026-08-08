// 技能特效渲染 — 扁平极简几何
// 按 ADR-0002: 画质分档影响特效规模
// 消费 SkillEffectData，按 duration 衰减后回收
// v0.61.0-beta17: Graphics 对象池 — 动作时每次 new Graphics/destroy 造成主线程分配抖动, 池化复用

import { Container, Graphics } from 'pixi.js';
import type { SkillEffectData } from '@core/Skills';
import type { QualityConfig } from '@core/types';

interface ActiveEffect {
  data: SkillEffectData;
  gfx: Graphics;
  elapsed: number; // 已存在时间 (秒)
}

/** 打击特效 (命中星芒/出手斩击线): 短命硬边几何, 独立于技能特效, 共用 Graphics 池 */
interface ActiveSpark {
  gfx: Graphics;
  elapsed: number;
  dur: number;
  /** 星芒: scale 膨胀到 expandTo; 斩击线: scaleX 从 0.3 展开到 1 */
  isSlash: boolean;
  expandTo: number;
}

export class EffectRenderer {
  readonly container: Container;
  private active: ActiveEffect[] = [];
  /** 打击特效 (命中星芒/斩击线) — 与技能特效分开管理, 生命周期更短 */
  private sparks: ActiveSpark[] = [];
  /** 画质配置 (可变, 设置切换画质实时生效) */
  private quality: QualityConfig;

  constructor(quality: QualityConfig) {
    this.container = new Container();
    this.container.zIndex = 50;
    this.quality = quality;
  }

  /** 切换画质 (设置界面实时应用) */
  setQuality(quality: QualityConfig): void {
    this.quality = quality;
  }

  /** 添加一个特效 (由 SkillContext.emitEffect 调用) */
  emit(effect: SkillEffectData): void {
    const effectScale = this.quality.effectScale;
    const maxActive = Math.max(16, this.quality.maxParticles);
    // 限流: 特效爆发 (技能/普攻齐放) 时丢弃最早的特效, 防止主线程过载
    if (this.active.length >= maxActive) {
      const oldest = this.active.shift();
      if (oldest) this.recycle(oldest.gfx);
    }
    const gfx = new Graphics();
    gfx.clear();
    gfx.rotation = 0;
    gfx.scale.set(1);
    gfx.alpha = 1;
    this.drawEffect(gfx, effect, effectScale);
    gfx.x = effect.pos.x;
    gfx.y = effect.pos.y;
    this.container.addChild(gfx);
    this.active.push({ data: effect, gfx, elapsed: 0 });
  }

  /** 命中爆点星芒 (打击感: 受击瞬间硬边星芒 + 冲击环, 沿攻击方向放射) */
  emitHitSpark(x: number, y: number, big: boolean, dirX: number, dirY: number): void {
    // 限流: 爆发时丢弃最早的打击特效
    if (this.sparks.length >= 20) {
      const oldest = this.sparks.shift();
      if (oldest) this.recycle(oldest.gfx);
    }
    const s = this.quality.effectScale;
    const gfx = new Graphics();
    gfx.clear();
    gfx.rotation = 0;
    gfx.scale.set(1);
    gfx.alpha = 1;

    const len = (big ? 40 : 28) * s;
    const ang = Math.atan2(dirY, dirX);
    const spread = big ? 0.55 : 0.42; // 星芒扇角
    // 5 条放射折线 (硬边, 无渐变): 主向沿攻击方向, 两侧张开
    gfx.moveTo(0, 0);
    for (let i = -2; i <= 2; i++) {
      const a = ang + spread * i;
      const ex = Math.cos(a) * len;
      const ey = Math.sin(a) * len;
      gfx.moveTo(0, 0).lineTo(ex, ey);
      // 末端反向小折线 → 硬边"迸裂"感
      gfx.moveTo(ex * 0.7, ey * 0.7).lineTo(Math.cos(a + 0.45) * len * 0.42, Math.sin(a + 0.45) * len * 0.42);
    }
    gfx.stroke({ width: (big ? 6 : 4) * s, color: big ? 0xffd75e : 0xffffff, alpha: 0.95 });
    // 冲击环 (快速扩张) + 中心实心爆点
    gfx.circle(0, 0, (big ? 34 : 22) * s).stroke({ width: (big ? 5 : 3) * s, color: 0xffffff, alpha: 0.7 });
    gfx.circle(0, 0, (big ? 9 : 6) * s).fill({ color: big ? 0xffd75e : 0xffffff, alpha: 0.9 });

    gfx.x = x;
    gfx.y = y;
    this.container.addChild(gfx);
    this.sparks.push({ gfx, elapsed: 0, dur: big ? 0.32 : 0.24, isSlash: false, expandTo: big ? 1.7 : 1.4 });
  }

  /** 出手斩击线 (打击感: 普攻出手瞬间一道硬边刀光, 沿 facing 方向) */
  emitSlash(x: number, y: number, angle: number, big: boolean): void {
    // 限流: 爆发时丢弃最早的打击特效
    if (this.sparks.length >= 20) {
      const oldest = this.sparks.shift();
      if (oldest) this.recycle(oldest.gfx);
    }
    const s = this.quality.effectScale;
    const gfx = new Graphics();
    gfx.clear();
    gfx.rotation = angle;
    gfx.scale.set(1);
    gfx.alpha = 1;

    const len = (big ? 62 : 50) * s;
    const w = (big ? 7 : 5) * s;
    // 双线: 中轴线 + 偏斜线 → 硬边刀光 (向命中侧偏)
    gfx.moveTo(-len, 0).lineTo(len, 0);
    gfx.moveTo(-len * 0.85, -w * 0.7).lineTo(len * 0.85, w * 0.7);
    gfx.stroke({ width: w, color: 0xffffff, alpha: 0.9 });

    gfx.x = x;
    gfx.y = y;
    gfx.scale.x = 0.3; // 从中心向两侧快速展开
    this.container.addChild(gfx);
    this.sparks.push({ gfx, elapsed: 0, dur: big ? 0.26 : 0.2, isSlash: true, expandTo: 1 });
  }

  /** 特效过期: 直接销毁 (还原 60 版: 无 Graphics 对象池) */
  private recycle(gfx: Graphics): void {
    if (gfx.parent) gfx.parent.removeChild(gfx);
    gfx.destroy();
  }

  private drawEffect(gfx: Graphics, e: SkillEffectData, s: number): void {
    const r = (e.radius ?? 60) * s;

    switch (e.type) {
      case 'dash': {
        // 冲刺/加速: 拖尾箭头 (黑色轮廓增强低对比色可见性)
        gfx.poly([-30 * s, -8 * s, 30 * s, 0, -30 * s, 8 * s]).stroke({ width: 3 * s, color: 0x000000, alpha: 0.3 });
        gfx.poly([-30 * s, -8 * s, 30 * s, 0, -30 * s, 8 * s]).fill({ color: e.color, alpha: 0.75 });
        break;
      }
      case 'slash': {
        // 挥砍: 弧线
        gfx.arc(0, 0, 40 * s, -Math.PI / 3, Math.PI / 3).stroke({ width: 4 * s, color: e.color, alpha: 0.8 });
        break;
      }
      case 'aoe-burst': {
        // 范围爆发: 圆环 (黑色轮廓增强对比)
        gfx.circle(0, 0, r).stroke({ width: 7 * s, color: 0x000000, alpha: 0.35 });
        gfx.circle(0, 0, r).stroke({ width: 4 * s, color: e.color, alpha: 0.9 });
        gfx.circle(0, 0, r * 0.7).fill({ color: e.color, alpha: 0.3 });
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
        // 火浪/击退弹: 沿 direction 方向的扇形 (黑色对比轮廓, 低对比色在地图上也可辨识)
        const ang = Math.atan2(e.direction?.y ?? 0, e.direction?.x ?? 1);
        gfx.rotation = ang;
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.fill({ color: e.color, alpha: 0.34 });
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.stroke({ width: 6 * s, color: 0x000000, alpha: 0.35 });
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.stroke({ width: 3 * s, color: e.color, alpha: 0.9 });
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
        this.active.splice(i, 1);
        this.recycle(eff.gfx);
        continue;
      }

      // 衰减动画: 前 50% 保持全亮, 后 50% 淡出 — 短特效(0.4s)也能被玩家感知
      eff.gfx.alpha = t < 0.5 ? 1 : 1 - (t - 0.5) / 0.5;
      const scale = 1 + t * 0.3;
      eff.gfx.scale.set(scale);
    }

    // 打击特效 (星芒/斩击线): 前 40% 保持全亮 (人眼先捕捉到完整图形), 后 60% 淡出 + 扩张/展开
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.elapsed += dt;
      const t = sp.elapsed / sp.dur;
      if (t >= 1) {
        this.sparks.splice(i, 1);
        this.recycle(sp.gfx);
        continue;
      }
      sp.gfx.alpha = t < 0.4 ? 1 : 1 - (t - 0.4) / 0.6;
      if (sp.isSlash) {
        sp.gfx.scale.x = 0.3 + 0.7 * t; // 斩线从中心向两侧展开
        sp.gfx.scale.y = 1;
      } else {
        sp.gfx.scale.set(1 + t * (sp.expandTo - 1)); // 星芒冲击环扩张
      }
    }
  }
}
