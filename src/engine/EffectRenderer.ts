// 技能特效渲染 — 扁平极简几何
// 按 ADR-0002: 画质分档影响特效规模
// 消费 SkillEffectData，按 duration 衰减后回收
// v0.61.0-beta17: Graphics 对象池 — 动作时每次 new Graphics/destroy 造成主线程分配抖动, 池化复用

import { Container, Graphics } from 'pixi.js';
import type { SkillEffectData } from '@core/Skills';
import type { QualityConfig } from '@core/types';

/** 英雄专属主色 (v0.93.0): 普攻出手/专属特效配色 */
export const HERO_COLOR: Record<string, number> = {
  wuxiaojun: 0xff6a00, // 烈焰橙
  zhangxuanhao: 0x60a060, // 大地绿
  huyufan: 0xffc84a, // 追猎黄
  wanghaozhe: 0x9a5aff, // 暗影紫
  liuzezhong: 0x55b8ff, // 幻术冰蓝 (v0.95.0 刘泽中)
};

/** 粒子 (命中飞溅/拖尾/升腾): 逻辑数组 + 共享 Graphics 单次重画, 不逐粒子建对象 */
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number; // 剩余秒
  maxLife: number;
  size: number;
  color: number;
}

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
  /** 粒子 (专属特效飞溅/拖尾/升腾) — 共享 Graphics, 每帧 clear 重画 */
  private particles: Particle[] = [];
  private particleGfx: Graphics;

  constructor(quality: QualityConfig) {
    this.container = new Container();
    this.container.zIndex = 50;
    this.quality = quality;
    this.particleGfx = new Graphics();
    this.container.addChild(this.particleGfx);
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
    // 专属特效附带的粒子 (低画质降级为无粒子, 仅几何)
    if (effect.skillId) this.spawnSkillParticles(effect);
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

  /** 出手斩击线 (打击感: 普攻出手瞬间一道硬边刀光, 沿 facing 方向; v0.93.0 支持英雄专属色) */
  emitSlash(x: number, y: number, angle: number, big: boolean, color = 0xffffff): void {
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
    gfx.stroke({ width: w, color, alpha: 0.9 });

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
    // 专属技能特效路由: 有 skillId 走专属画法 (12 技能各自可辨识形态)
    if (e.skillId) {
      this.drawSkillEffect(gfx, e, s, r);
      return;
    }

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

  /** 12 技能专属特效 (v0.93.0): 形态/色彩与技能语义匹配, 非纯换色 */
  private drawSkillEffect(gfx: Graphics, e: SkillEffectData, s: number, r: number): void {
    const id = e.skillId ?? '';
    switch (id) {
      case 'wj-s1': {
        // 掠影疾冲: 火尾拖拽 — 箭头 + 橙→红三节渐变拖尾 (沿 -x)
        gfx.poly([-30 * s, -8 * s, 30 * s, 0, -30 * s, 8 * s]).fill({ color: 0xff6a00, alpha: 0.85 });
        for (let i = 0; i < 3; i++) {
          const w = (14 - i * 4) * s;
          gfx.poly([-(58 + i * 22) * s, -w, -(38 + i * 22) * s, 0, -(58 + i * 22) * s, w]).fill({ color: i === 2 ? 0xff2200 : i === 1 ? 0xff4400 : 0xff6a00, alpha: 0.5 - i * 0.13 });
        }
        break;
      }
      case 'wj-s2': {
        // 瞬锋淬势: 火刃斩 — 橙金双火弧 (强化普攻出手)
        gfx.arc(0, 0, 62 * s, -Math.PI / 2.4, Math.PI / 2.4).stroke({ width: 6 * s, color: 0xff6a00, alpha: 0.9 });
        gfx.arc(0, 0, 78 * s, -Math.PI / 3.2, Math.PI / 3.2).stroke({ width: 3 * s, color: 0xffd75e, alpha: 0.75 });
        gfx.circle(0, 0, 8 * s).fill({ color: 0xffd75e, alpha: 0.9 });
        break;
      }
      case 'wj-ult': {
        if (e.type === 'burn') {
          // 蚀骨羁敌-灼烧: 火苗 + 上升火星 (持续 2s)
          gfx.circle(0, 0, 16 * s).fill({ color: 0xff4400, alpha: 0.75 });
          gfx.circle(0, 0, 8 * s).fill({ color: 0xffd75e, alpha: 0.8 });
        } else {
          // 蚀骨羁敌-烈焰波: 深红→橙双层扇形 + 前端亮边
          const ang = Math.atan2(e.direction?.y ?? 0, e.direction?.x ?? 1);
          gfx.rotation = ang;
          gfx.moveTo(0, 0);
          gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
          gfx.closePath();
          gfx.fill({ color: 0xcc2200, alpha: 0.5 });
          gfx.moveTo(0, 0);
          gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
          gfx.closePath();
          gfx.stroke({ width: 5 * s, color: 0xff6a00, alpha: 0.9 });
        }
        break;
      }
      case 'zx-s1': {
        // 磐石重击: 地裂 — 实心圆 + 6 放射裂纹 + 冲击环
        gfx.circle(0, 0, r).fill({ color: 0x8a5a30, alpha: 0.45 });
        gfx.circle(0, 0, r).stroke({ width: 3 * s, color: 0xffffff, alpha: 0.35 });
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i + 0.2;
          gfx.moveTo(Math.cos(a) * r * 0.3, Math.sin(a) * r * 0.3).lineTo(Math.cos(a) * r, Math.sin(a) * r).stroke({ width: 2.5 * s, color: 0x6a4420, alpha: 0.7 });
          gfx.moveTo(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55).lineTo(Math.cos(a + 0.4) * r * 0.8, Math.sin(a + 0.4) * r * 0.8).stroke({ width: 1.5 * s, color: 0x6a4420, alpha: 0.5 });
        }
        gfx.circle(0, 0, r * 1.2).stroke({ width: 2 * s, color: 0xb08a60, alpha: 0.5 });
        break;
      }
      case 'zx-s2': {
        // 坚韧护盾: 岩盾环绕 — 双环 + 8 岩片方块
        gfx.circle(0, 0, 34 * s).stroke({ width: 4 * s, color: 0x60a060, alpha: 0.85 });
        gfx.circle(0, 0, 30 * s).fill({ color: 0x60a060, alpha: 0.12 });
        for (let i = 0; i < 8; i++) {
          const a = (Math.PI / 4) * i;
          const px = Math.cos(a) * 40 * s;
          const py = Math.sin(a) * 40 * s;
          gfx.rect(px - 4 * s, py - 4 * s, 8 * s, 8 * s).fill({ color: i % 2 ? 0x7ab87a : 0x4a8f4a, alpha: 0.8 });
        }
        break;
      }
      case 'zx-ult': {
        // 大地回春: 生命之泉 — 光柱 + 双光环 + 十字
        gfx.rect(-5 * s, -34 * s, 10 * s, 68 * s).fill({ color: 0x40ff60, alpha: 0.5 });
        gfx.circle(0, 0, 34 * s).stroke({ width: 3 * s, color: 0x40ff60, alpha: 0.7 });
        gfx.circle(0, 0, 52 * s).stroke({ width: 2 * s, color: 0x7aff9a, alpha: 0.5 });
        const bar = 20 * s;
        gfx.rect(-3 * s, -bar, 6 * s, bar * 2).fill({ color: 0x7aff9a, alpha: 0.7 });
        gfx.rect(-bar, -3 * s, bar * 2, 6 * s).fill({ color: 0x7aff9a, alpha: 0.7 });
        break;
      }
      case 'hyf-s1': {
        // 击退弹: 冲击弹 — 扇形 + 反向拖尾锥
        const ang = Math.atan2(e.direction?.y ?? 0, e.direction?.x ?? 1);
        gfx.rotation = ang;
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.fill({ color: 0xffc84a, alpha: 0.45 });
        gfx.poly([-30 * s, -16 * s, 0, 0, -30 * s, 16 * s]).fill({ color: 0xffc84a, alpha: 0.7 });
        gfx.moveTo(0, 0);
        gfx.arc(0, 0, r, -Math.PI / 3, Math.PI / 3);
        gfx.closePath();
        gfx.stroke({ width: 3 * s, color: 0xffe08a, alpha: 0.9 });
        break;
      }
      case 'hyf-s2': {
        // 疾风骤雨: 风刃连斩 — 箭头 + 3 道错位弧线
        gfx.poly([-30 * s, -8 * s, 30 * s, 0, -30 * s, 8 * s]).fill({ color: 0xffc84a, alpha: 0.7 });
        for (let i = 0; i < 3; i++) {
          gfx.arc(0, (i - 1) * 12 * s, 40 * s, -Math.PI / 2.6, Math.PI / 2.6).stroke({ width: 3 * s, color: 0xffc84a, alpha: 0.75 - i * 0.15 });
        }
        break;
      }
      case 'hyf-ult': {
        // 致命狙击: 贯穿十字射线 + 中心红点 + 闪光环
        for (let i = 0; i < 4; i++) {
          const a = (Math.PI / 2) * i;
          gfx.moveTo(Math.cos(a) * 12 * s, Math.sin(a) * 12 * s).lineTo(Math.cos(a) * 90 * s, Math.sin(a) * 90 * s).stroke({ width: 3 * s, color: 0xffc84a, alpha: 0.85 });
        }
        gfx.circle(0, 0, 6 * s).fill({ color: 0xff3333, alpha: 0.95 });
        gfx.circle(0, 0, 22 * s).stroke({ width: 3 * s, color: 0xffd75e, alpha: 0.8 });
        gfx.circle(0, 0, 40 * s).stroke({ width: 1.5 * s, color: 0xffe08a, alpha: 0.5 });
        break;
      }
      case 'whz-s1': {
        // 影袭: 暗影穿梭 — 主弧 + 3 虚影残弧
        gfx.arc(0, 0, 42 * s, -Math.PI / 2.6, Math.PI / 2.6).stroke({ width: 5 * s, color: 0x9a5aff, alpha: 0.9 });
        for (let i = 1; i <= 3; i++) {
          gfx.arc(i * 14 * s, -i * 6 * s, 34 * s, -Math.PI / 2.6, Math.PI / 2.6).stroke({ width: 3 * s, color: 0x6f2fbf, alpha: 0.55 - i * 0.12 });
        }
        break;
      }
      case 'whz-s2': {
        // 破军斩: 斩杀巨刃 — 大双弧 + 红色警示线 + 中心爆点
        gfx.arc(0, 0, 70 * s, -Math.PI / 2, 0).stroke({ width: 7 * s, color: 0x9a5aff, alpha: 0.9 });
        gfx.arc(0, 0, 70 * s, 0, Math.PI / 2).stroke({ width: 7 * s, color: 0x9a5aff, alpha: 0.9 });
        gfx.moveTo(-80 * s, -18 * s).lineTo(80 * s, -18 * s).stroke({ width: 2 * s, color: 0xff3333, alpha: 0.7 });
        gfx.moveTo(-80 * s, 18 * s).lineTo(80 * s, 18 * s).stroke({ width: 2 * s, color: 0xff3333, alpha: 0.7 });
        gfx.circle(0, 0, 8 * s).fill({ color: 0xffd75e, alpha: 0.9 });
        break;
      }
      case 'whz-ult': {
        // 绝影: 瞬移残影 — 箭头 + 3 残影圆衰减 + 现身冲击双环
        gfx.poly([-30 * s, -8 * s, 30 * s, 0, -30 * s, 8 * s]).fill({ color: 0x9a5aff, alpha: 0.85 });
        for (let i = 1; i <= 3; i++) {
          gfx.circle(-i * 26 * s, 0, (16 - i * 3) * s).stroke({ width: 2.5 * s, color: 0x6f2fbf, alpha: 0.6 - i * 0.14 });
        }
        gfx.circle(0, 0, 26 * s).stroke({ width: 3 * s, color: 0x9a5aff, alpha: 0.8 });
        gfx.circle(0, 0, 44 * s).stroke({ width: 1.5 * s, color: 0xc9a3ff, alpha: 0.5 });
        break;
      }
      default:
        // 未知 skillId: 按 type 走通用原语
        this.drawEffect(gfx, { ...e, skillId: undefined }, s);
        break;
    }
  }

  /** 专属特效附带粒子 (上限随画质, 低画质几乎无粒子但几何可辨识) */
  private spawnSkillParticles(e: SkillEffectData): void {
    const id = e.skillId ?? '';
    const cap = Math.max(8, Math.floor(this.quality.maxParticles * 0.35));
    const P = (n: number, make: (i: number) => [number, number, number, number, number, number, number]): void => {
      const items: Array<[number, number, number, number, number, number, number]> = [];
      for (let i = 0; i < n; i++) items.push(make(i));
      this.pushParticles(items, cap);
    };
    switch (id) {
      case 'wj-s1': // 火尾: 沿 -x 散落火苗
        P(10, () => [-(20 + Math.random() * 50), (Math.random() - 0.5) * 16, -(2 + Math.random() * 3), (Math.random() - 0.5) * 2, 0.3 + Math.random() * 0.3, 2.5, Math.random() < 0.5 ? 0xff6a00 : 0xff4400]);
        break;
      case 'wj-s2': // 火刃火花
        P(8, () => [0, 0, (Math.random() - 0.5) * 5, -(2 + Math.random() * 3), 0.25 + Math.random() * 0.2, 2.5, 0xffd75e]);
        break;
      case 'wj-ult':
        if (e.type === 'burn') {
          // 持续灼烧: 上升火星
          P(16, () => [(Math.random() - 0.5) * 22, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 1.5, -(1 + Math.random() * 2.5), 0.5 + Math.random() * 1.2, 2.2, Math.random() < 0.5 ? 0xff4400 : 0xff6a00]);
        } else {
          // 烈焰波: 沿 direction 火屑
          const dx = e.direction?.x ?? 1;
          const dy = e.direction?.y ?? 0;
          P(10, (i) => [dx * (i * 8 + Math.random() * 10), dy * (i * 8 + Math.random() * 10) + (Math.random() - 0.5) * 20, dx * 2 + (Math.random() - 0.5) * 2, dy * 2 + (Math.random() - 0.5) * 2, 0.3 + Math.random() * 0.3, 2.5, 0xff6a00]);
        }
        break;
      case 'zx-s1': // 碎石飞溅
        P(10, () => { const a = Math.random() * Math.PI * 2; const v = 3 + Math.random() * 4; return [0, 0, Math.cos(a) * v, Math.sin(a) * v - 2, 0.35 + Math.random() * 0.3, 2.8, 0x8a5a30]; });
        break;
      case 'zx-s2': // 岩片环绕
        P(8, (i) => { const a = (Math.PI / 4) * i + Math.random() * 0.4; return [Math.cos(a) * 40, Math.sin(a) * 40, -Math.sin(a) * 2, Math.cos(a) * 2, 0.4 + Math.random() * 0.2, 2.5, 0x7ab87a]; });
        break;
      case 'zx-ult': // 升腾绿光
        P(12, () => [(Math.random() - 0.5) * 26, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 1.2, -(2 + Math.random() * 3), 0.5 + Math.random() * 0.5, 2.6, 0x40ff60]);
        break;
      case 'hyf-s1': // 弹屑沿 direction
        P(7, () => { const dx = e.direction?.x ?? 1; const dy = e.direction?.y ?? 0; return [0, 0, dx * (3 + Math.random() * 3), dy * (3 + Math.random() * 3), 0.25 + Math.random() * 0.2, 2.4, 0xffe08a]; });
        break;
      case 'hyf-s2': // 风痕
        P(9, () => [(Math.random() - 0.5) * 60, (Math.random() - 0.5) * 40, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, 0.3 + Math.random() * 0.25, 2.4, 0xffc84a]);
        break;
      case 'hyf-ult': // 穿透闪光
        P(8, () => { const a = Math.random() * Math.PI * 2; const v = 2 + Math.random() * 4; return [0, 0, Math.cos(a) * v, Math.sin(a) * v, 0.2 + Math.random() * 0.25, 2.6, 0xffd75e]; });
        break;
      case 'whz-s1': // 暗影碎屑
        P(9, () => { const a = Math.random() * Math.PI * 2; const v = 1.5 + Math.random() * 3; return [0, 0, Math.cos(a) * v, Math.sin(a) * v, 0.25 + Math.random() * 0.2, 2.4, 0x9a5aff]; });
        break;
      case 'whz-s2': // 血爆
        P(11, () => { const a = Math.random() * Math.PI * 2; const v = 3 + Math.random() * 5; return [0, 0, Math.cos(a) * v, Math.sin(a) * v, 0.3 + Math.random() * 0.3, 2.6, 0xff3333]; });
        break;
      case 'whz-ult': // 现身冲击
        P(10, () => { const a = Math.random() * Math.PI * 2; const v = 2 + Math.random() * 5; return [0, 0, Math.cos(a) * v, Math.sin(a) * v, 0.25 + Math.random() * 0.25, 2.5, 0xc9a3ff]; });
        break;
    }
  }

  private pushParticles(items: Array<[number, number, number, number, number, number, number]>, cap: number): void {
    for (const [x, y, vx, vy, life, size, color] of items) {
      if (this.particles.length >= cap) this.particles.shift();
      this.particles.push({ x, y, vx, vy, life, maxLife: life, size, color });
    }
  }

  /** 每帧更新 (渲染线程调用) */
  update(dt: number): void {
    // 粒子: 更新 + 共享 Graphics 单次重画 (逻辑数组, 不逐粒子建对象)
    // v1.3.42: 无粒子时不 clear 空 Graphics (走位/空场每帧重建空缓冲毫无意义)
    if (this.particles.length > 0) {
      this.particleGfx.clear();
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt * 60;
        p.y += p.vy * dt * 60;
        p.vx *= Math.pow(0.96, dt * 60);
        p.vy *= Math.pow(0.96, dt * 60);
        const alpha = Math.min(1, p.life / (p.maxLife * 0.5)); // 后半段淡出
        this.particleGfx.circle(p.x, p.y, p.size).fill({ color: p.color, alpha });
      }
    }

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
