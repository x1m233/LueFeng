// 英雄渲染 — 头像圆形 + 血条 + 队伍颜色
// 扁平极简: 无阴影/发光，干净的几何形状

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
  private deadOverlay: Graphics;
  private hero: Hero;
  private teamColor: number;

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

  constructor(hero: Hero) {
    this.hero = hero;
    this.container = new Container();
    this.teamColor = hero.team === 'blue' ? Theme.color.ally.pixi : Theme.color.enemy.pixi;

    // 身体: 圆形底座
    this.body = new Graphics();
    this.body.circle(0, 0, 22).fill(0x1a1a1a);
    this.body.circle(0, 0, 22).stroke({ width: 3, color: this.teamColor });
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

  /** 受击白闪 (打击感: 受击瞬间闪白, 0.12s 内淡出) */
  flash(): void {
    this.flashTimer = 0.12;
  }

  private async loadAvatar(): Promise<void> {
    try {
      const texture = await Assets.load(this.hero.def.avatar);
      this.avatarSprite = new Sprite(texture);
      // 裁剪为圆形 (用 mask)
      const mask = new Graphics();
      mask.circle(0, 0, 19).fill(0xffffff);
      this.avatarSprite.mask = mask;
      this.container.addChild(mask);
      // 居中缩放
      const size = 38;
      const scale = size / Math.max(texture.width, texture.height);
      this.avatarSprite.scale.set(scale);
      this.avatarSprite.anchor.set(0.5);
      this.avatarSprite.x = -texture.width * scale / 2 + size / 2;
      this.avatarSprite.y = -texture.height * scale / 2 + size / 2;
      // 调整偏移使头像居中
      this.avatarSprite.x = 0;
      this.avatarSprite.y = 0;
      this.container.addChildAt(this.avatarSprite, 1);
    } catch (e) {
      console.warn(`[HeroRenderer] 头像加载失败: ${this.hero.def.avatar}`, e);
    }
  }

  /** 渲染更新 (每帧调用) */
  update(pos: Vec2): void {
    this.container.x = pos.x;
    this.container.y = pos.y;

    // 受击白闪: 闪白后快速淡出
    if (this.flashTimer > 0) {
      this.flashTimer -= 1 / 60;
      this.flashGfx.visible = true;
      this.flashGfx.alpha = Math.max(0, this.flashTimer / 0.12) * 0.75;
    } else {
      this.flashGfx.visible = false;
    }

    // 血条
    const ratio = this.hero.hpRatio;
    this.hpBar.clear();
    if (ratio > 0) {
      const color = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
      this.hpBar.roundRect(-25, -38, 50 * ratio, 5, 2).fill(color);
    }

    // 死亡状态
    this.deadOverlay.visible = !this.hero.isAlive;
    this.container.alpha = this.hero.isAlive ? 1 : 0.5;

    // 普攻方向指示器 (按住攻击键 + 存活 + 有目标)
    const attacking = this.hero.attackIntent && this.hero.isAlive && !!this.hero.attackTarget;
    if (attacking) {
      const range = this.hero.stats.attackRange;

      // 射程圈
      this.attackRangeGfx.clear();
      this.attackRangeGfx.circle(0, 0, range).fill({ color: 0xffffff, alpha: 0.05 });
      this.attackRangeGfx.circle(0, 0, range).stroke({ width: 1, color: 0xffffff, alpha: 0.22 });

      // 方向线: 从英雄中心指向目标 (截断到射程)
      const target = this.hero.attackTarget!;
      const dx = target.pos.x - this.container.x;
      const dy = target.pos.y - this.container.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        const ux = dx / dist;
        const uy = dy / dist;
        const tip = Math.min(dist, range);
        const tx = ux * tip;
        const ty = uy * tip;

        this.attackDirGfx.clear();
        this.attackDirGfx.moveTo(0, 0).lineTo(tx, ty);
        // 箭头
        const ang = Math.atan2(uy, ux);
        const al = 9;
        this.attackDirGfx.moveTo(tx, ty).lineTo(tx + Math.cos(ang + 2.5) * al, ty + Math.sin(ang + 2.5) * al);
        this.attackDirGfx.moveTo(tx, ty).lineTo(tx + Math.cos(ang - 2.5) * al, ty + Math.sin(ang - 2.5) * al);
        this.attackDirGfx.stroke({ width: 2, color: this.teamColor, alpha: 0.7 });
      }
      this.attackRangeGfx.visible = true;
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
