// 英雄渲染 — 头像圆形 + 血条 + 队伍颜色
// 扁平极简: 无阴影/发光，干净的几何形状
// (还原 60 版渲染路径: 头像 Graphics mask、血条/护盾每帧重绘、指示器每帧重绘;
//  保留 60 后纯功能: 隐身渲染 v0.65.1、受击位移 hitPush v0.63)

import { Container, Graphics, Sprite, Assets } from 'pixi.js';
import type { Hero } from '@core/Hero';
import type { Vec2 } from '@core/types';
import { Theme } from '@ui/theme/Theme';

export class HeroRenderer {
  readonly container: Container;
  private body: Graphics;
  private avatarSprite: Sprite | null = null;
  private hpBar: Graphics;
  private hpBarBg: Graphics;
  private shieldBar: Graphics;       // v0.51.0: 护盾条 (与血条同步显示损耗)
  private invincibleGfx: Graphics;   // v0.51.0: 无敌状态环 (复活 2 秒)
  private deadOverlay: Graphics;
  private hero: Hero;
  private heroColor: number;
  /** 是否是我方英雄 (v0.65.1: 隐身时自己半透明可见, 敌方完全不可见=真隐身) */
  private isSelf: boolean;

  // 普攻方向指示器 (按住攻击键时显示)
  private attackRangeGfx: Graphics;
  private attackDirGfx: Graphics;
  // 大招瞄准指示器 (按住大招键时显示)
  private ultRangeGfx: Graphics;
  private ultDirGfx: Graphics;
  // 强化普攻火环 (灼烧之击生效时显示)
  private empoweredGfx: Graphics;
  // 受击白闪遮罩 (打击感)
  private flashGfx: Graphics;
  private flashTimer = 0;
  // 受击位移反馈 (v0.63 打击特效: 命中瞬间沿攻击方向微推后弹回, 纯渲染偏移不动逻辑位置)
  private pushX = 0;
  private pushY = 0;
  private pushTimer = 0;
  private pushDur = 1;
  /** 血条/护盾脏检查缓存 — 避免每帧 clear+重绘 Graphics 造成主线程/GPU 缓冲抖动 */
  private lastHpRatio = -1;
  private lastHpColor = -1;
  private lastShieldKey = '';

  constructor(hero: Hero, isSelf = false) {
    this.hero = hero;
    this.isSelf = isSelf;
    this.container = new Container();
    this.heroColor = hero.def.color; // v1.3.13 英雄专属色 (用户拍板: 每位英雄独立配色, 不再用阵营蓝红)

    // 身体: 圆形底座
    this.body = new Graphics();
    this.body.circle(0, 0, 22).fill(0x1a1a1a);
    this.body.circle(0, 0, 22).stroke({ width: 3, color: this.heroColor });
    this.container.addChild(this.body);

    // 头像 (异步加载)
    this.loadAvatar();

    // 血条背景
    this.hpBarBg = new Graphics();
    this.hpBarBg.roundRect(-25, -38, 50, 5, 2).fill(Theme.color.hpBg.pixi);
    this.container.addChild(this.hpBarBg);

    // 血条
    this.hpBar = new Graphics();
    this.container.addChild(this.hpBar);

    // v0.51.0: 护盾条 (血条下方, 与血条同步损耗可视化)
    this.shieldBar = new Graphics();
    this.container.addChild(this.shieldBar);

    // v0.51.0: 无敌状态环 (复活 2 秒, 金色脉冲)
    this.invincibleGfx = new Graphics();
    this.invincibleGfx.visible = false;
    this.container.addChild(this.invincibleGfx);

    // 死亡遮罩
    this.deadOverlay = new Graphics();
    this.deadOverlay.circle(0, 0, 22).fill({ color: 0x000000, alpha: 0.6 });
    this.deadOverlay.visible = false;
    this.container.addChild(this.deadOverlay);

    // 攻击指示器 (默认隐藏)
    this.attackRangeGfx = new Graphics();
    this.attackRangeGfx.visible = false;
    this.container.addChild(this.attackRangeGfx);

    this.attackDirGfx = new Graphics();
    this.attackDirGfx.visible = false;
    this.container.addChild(this.attackDirGfx);

    // 大招瞄准指示器 (默认隐藏)
    this.ultRangeGfx = new Graphics();
    this.ultRangeGfx.visible = false;
    this.container.addChild(this.ultRangeGfx);

    this.ultDirGfx = new Graphics();
    this.ultDirGfx.visible = false;
    this.container.addChild(this.ultDirGfx);

    // 强化普攻火环 (默认隐藏)
    this.empoweredGfx = new Graphics();
    this.empoweredGfx.visible = false;
    this.container.addChild(this.empoweredGfx);

    // 受击白闪遮罩 (默认隐藏, 盖住身体与头像)
    this.flashGfx = new Graphics();
    this.flashGfx.circle(0, 0, 22).fill(0xffffff);
    this.flashGfx.alpha = 0;
    this.flashGfx.visible = false;
    this.container.addChild(this.flashGfx);
  }

  /** 受击白闪 (打击感: 受击瞬间闪白, 0.16s 内淡出) */
  flash(): void {
    this.flashTimer = 0.16;
  }

  /** 受击位移反馈 (v0.63 打击特效: 沿攻击方向微推后弹回; dir 为攻击方向单位向量) */
  hitPush(dirX: number, dirY: number, big: boolean): void {
    const mag = big ? 9 : 6;
    this.pushX = dirX * mag;
    this.pushY = dirY * mag;
    this.pushDur = big ? 0.2 : 0.15;
    this.pushTimer = this.pushDur;
  }

  private async loadAvatar(): Promise<void> {
    try {
      const texture = await Assets.load(this.hero.def.avatar);
      this.avatarSprite = new Sprite(texture);
      // 裁剪为圆形 (Graphics mask, 还原 60 版方式)
      const mask = new Graphics();
      mask.circle(0, 0, 19).fill(0xffffff);
      this.avatarSprite.mask = mask;
      this.container.addChild(mask);
      // 居中缩放
      const size = 38;
      const scale = size / Math.max(texture.width, texture.height);
      this.avatarSprite.scale.set(scale);
      this.avatarSprite.anchor.set(0.5);
      this.avatarSprite.x = 0;
      this.avatarSprite.y = 0;
      this.container.addChildAt(this.avatarSprite, 1);
    } catch (e) {
      console.warn(`[HeroRenderer] 头像加载失败: ${this.hero.def.avatar}`, e);
    }
  }

  /** 渲染更新 (每帧调用; dt=真实帧间隔秒, 默认 1/60 兼容旧调用) */
  update(pos: Vec2, dt: number = 1 / 60): void {
    // 受击位移反馈: 位移先快后慢弹回 (easeOutQuad 衰减), 纯渲染偏移不动逻辑位置
    let ox = 0;
    let oy = 0;
    if (this.pushTimer > 0) {
      this.pushTimer -= dt;
      const k = Math.max(0, this.pushTimer / this.pushDur);
      const e = k * k; // easeOutQuad: 受击瞬间位移最大, 随后快速回弹
      ox = this.pushX * e;
      oy = this.pushY * e;
    }
    this.container.x = pos.x + ox;
    this.container.y = pos.y + oy;

    // 受击白闪: 闪白后快速淡出
    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      this.flashGfx.visible = true;
      this.flashGfx.alpha = Math.max(0, this.flashTimer / 0.16) * 0.85;
    } else {
      this.flashGfx.visible = false;
    }

    // 血条 (v1.3.42 脏检查: 血量 0.1% 内变化不重绘; 走路时 HP 不变 → 零 Graphics 重建)
    const ratio = this.hero.hpRatio;
    if (Math.abs(ratio - this.lastHpRatio) > 0.001 || this.hpBar.visible !== (ratio > 0)) {
      this.lastHpRatio = ratio;
      this.hpBar.clear();
      if (ratio > 0) {
        const hpColor = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
        this.lastHpColor = hpColor;
        this.hpBar.roundRect(-25, -38, 50 * ratio, 5, 2).fill(hpColor);
        this.hpBar.visible = true;
      } else {
        this.hpBar.visible = false;
      }
    } else if (ratio > 0) {
      // 颜色跨档但比例变化极小 (0.25/0.5 边界) 时也重绘
      const hpColor = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
      if (hpColor !== this.lastHpColor) {
        this.lastHpColor = hpColor;
        this.hpBar.clear();
        this.hpBar.roundRect(-25, -38, 50 * ratio, 5, 2).fill(hpColor);
      }
    }

    // v0.51.0: 护盾条 (v1.3.42 脏检查: 无护盾/比例不变不重绘)
    const shieldActive = this.hero.shield > 0 && this.hero.isAlive;
    const shieldRatio = shieldActive ? Math.min(1, this.hero.shield / this.hero.shieldMax) : 0;
    const shieldKey = shieldActive ? shieldRatio.toFixed(3) : '';
    if (shieldKey !== this.lastShieldKey) {
      this.lastShieldKey = shieldKey;
      this.shieldBar.clear();
      if (shieldActive) {
        // 护盾底色 (暗绿框)
        this.shieldBar.roundRect(-25, -32, 50, 3, 1).fill({ color: 0x1a3a1a, alpha: 0.8 });
        // 护盾填充 (亮绿, 与血条同步递减)
        this.shieldBar.roundRect(-25, -32, 50 * shieldRatio, 3, 1).fill({ color: 0x60e060, alpha: 0.95 });
      }
    }

    // v0.51.0: 无敌状态环 (复活 2 秒, 金色脉冲闪烁 + 移速加成可视)
    if (this.hero.invincible && this.hero.isAlive) {
      const t = Date.now() / 1000;
      const pulse = 0.6 + 0.4 * Math.sin(t * 8); // 高频脉冲
      const radius = 26 + Math.sin(t * 6) * 2;    // 呼吸半径
      this.invincibleGfx.clear();
      this.invincibleGfx.circle(0, 0, radius).stroke({ width: 3, color: 0xffe066, alpha: pulse });
      this.invincibleGfx.circle(0, 0, radius + 4).stroke({ width: 1, color: 0xffe066, alpha: pulse * 0.4 });
      this.invincibleGfx.visible = true;
    } else {
      this.invincibleGfx.visible = false;
    }

    // 死亡状态
    this.deadOverlay.visible = !this.hero.isAlive;
    // v0.65.1: 隐身 (王浩哲绝影: 3s 完全无敌) — 自己半透明闪烁 (知道自己隐身),
    //          敌方完全不可见 (真隐身, 压制性拉满)
    if (this.hero.invisible && this.hero.isAlive) {
      this.container.alpha = this.isSelf ? 0.25 + 0.1 * Math.sin(Date.now() / 120) : 0;
    } else {
      this.container.alpha = this.hero.isAlive ? 1 : 0.5;
    }

    // 普攻方向指示器 (按住攻击键 + 存活 + 有目标; 还原 60 版: 每帧重绘)
    const attacking = this.hero.attackIntent && this.hero.isAlive && !!this.hero.attackTarget;
    if (attacking) {
      const range = this.hero.stats.attackRange;
      this.attackRangeGfx.clear();
      this.attackRangeGfx.circle(0, 0, range).fill({ color: 0xffffff, alpha: 0.05 });
      this.attackRangeGfx.circle(0, 0, range).stroke({ width: 1, color: 0xffffff, alpha: 0.22 });
      this.attackRangeGfx.visible = true;

      // 方向线
      const target = this.hero.attackTarget!;
      this.attackDirGfx.clear();
      const dx = target.pos.x - this.container.x;
      const dy = target.pos.y - this.container.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        const ux = dx / dist;
        const uy = dy / dist;
        const tip = Math.min(dist, range);
        const tx = ux * tip;
        const ty = uy * tip;
        this.attackDirGfx.moveTo(0, 0).lineTo(tx, ty);
        // 箭头
        const ang = Math.atan2(uy, ux);
        const al = 9;
        this.attackDirGfx.moveTo(tx, ty).lineTo(tx + Math.cos(ang + 2.5) * al, ty + Math.sin(ang + 2.5) * al);
        this.attackDirGfx.moveTo(tx, ty).lineTo(tx + Math.cos(ang - 2.5) * al, ty + Math.sin(ang - 2.5) * al);
        this.attackDirGfx.stroke({ width: 2, color: this.heroColor, alpha: 0.7 });
      }
      this.attackDirGfx.visible = true;
    } else {
      this.attackRangeGfx.visible = false;
      this.attackDirGfx.visible = false;
    }

    // 大招瞄准指示器 (按住大招键 + 存活): 金色射程圈 + 锁定目标线
    const ultAiming = this.hero.aimingUlt && this.hero.isAlive;
    if (ultAiming) {
      const range = 220; // 与 Skills.ts 焚天烈焰一致
      this.ultRangeGfx.clear();
      this.ultRangeGfx.circle(0, 0, range).fill({ color: Theme.color.score.pixi, alpha: 0.06 });
      this.ultRangeGfx.circle(0, 0, range).stroke({ width: 2, color: Theme.color.score.pixi, alpha: 0.45 });

      const target = this.hero.attackTarget;
      if (target) {
        const dx = target.pos.x - this.container.x;
        const dy = target.pos.y - this.container.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
          const tip = Math.min(dist, range);
          const ux = dx / dist;
          const uy = dy / dist;
          const tx = ux * tip;
          const ty = uy * tip;
          this.ultDirGfx.clear();
          this.ultDirGfx.moveTo(0, 0).lineTo(tx, ty).stroke({ width: 2, color: Theme.color.score.pixi, alpha: 0.7 });
          // 目标锁定圈
          this.ultDirGfx.circle(tx, ty, 26).stroke({ width: 2, color: Theme.color.score.pixi, alpha: 0.85 });
        }
      }
      this.ultRangeGfx.visible = true;
      this.ultDirGfx.visible = true;
    } else {
      this.ultRangeGfx.visible = false;
      this.ultDirGfx.visible = false;
    }

    // 强化普攻火环 (灼烧之击待发时显示)
    if (this.hero._empoweredAttack && this.hero.isAlive) {
      this.empoweredGfx.clear();
      this.empoweredGfx.circle(0, 0, 28).stroke({ width: 3, color: 0xff6a00, alpha: 0.9 });
      this.empoweredGfx.circle(0, 0, 20).fill({ color: 0xff6a00, alpha: 0.15 });
      this.empoweredGfx.visible = true;
    } else {
      this.empoweredGfx.visible = false;
    }
  }
}
