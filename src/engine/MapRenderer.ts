// 地图渲染 — 支持三种地图:
//   standard: 深色场地 + 中央双色圆徽记 + 左右出生光圈 (原有)
//   ring:     方案A 环形竞技场: 中央岛 + 环形跑道 (v0.53.7: 无空气墙/无禁区暗化, 跑道全通)
//   epoch:    时光裂隙: 三时代交错 (远古琥珀/裂隙紫/赛博青) + 中央裂隙徽记 (v0.74.0)
// 无塔/无水晶/无兵线

import { Container, Graphics } from 'pixi.js';
import type { MapDef } from '@core/MapDef';
import type { QualityConfig } from '@core/types';
import { Theme } from '@ui/theme/Theme';

export class MapRenderer {
  readonly container: Container;
  private bg: Graphics;
  private decor: Graphics;
  /** 仅 ring 地图用: 额外的禁区暗化/桥层 */
  private ringLayer?: Graphics;

  constructor(private mapDef: MapDef, private quality: QualityConfig) {
    this.container = new Container();
    this.bg = new Graphics();
    this.decor = new Graphics();
    this.container.addChild(this.bg);
    this.container.addChild(this.decor);

    if (mapDef.id === 'ring' && mapDef.ring) {
      this.ringLayer = new Graphics();
      this.container.addChild(this.ringLayer);
      this.drawRingBackground();
      this.drawRingArena();
    } else if (mapDef.id === 'epoch') {
      this.drawEpochBackground();
      this.drawEpochArena();
    } else {
      this.drawBackground();
      this.drawArena();
    }
  }

  // ============================================================
  //  standard 地图（保持原有外观不变）
  // ============================================================

  private drawBackground(): void {
    const { width, height } = this.mapDef;
    const margin = 60;

    // 深色底
    this.bg.rect(0, 0, width, height).fill(Theme.color.bgBase.pixi);
    // 场地内区 (留边)
    this.bg.rect(margin, margin, width - margin * 2, height - margin * 2).fill(Theme.color.bgSurface.pixi);

    // 画质分档: 非低画质加细微网格线 (场地感)
    if (this.quality.tier !== 'low') {
      const grid = 100;
      for (let x = margin; x <= width - margin; x += grid) {
        this.bg.moveTo(x, margin).lineTo(x, height - margin).stroke({ width: 1, color: 0xffffff, alpha: 0.03 });
      }
      for (let y = margin; y <= height - margin; y += grid) {
        this.bg.moveTo(margin, y).lineTo(width - margin, y).stroke({ width: 1, color: 0xffffff, alpha: 0.03 });
      }
    }

    // 场地边界描边
    this.bg.rect(margin, margin, width - margin * 2, height - margin * 2)
      .stroke({ width: 3, color: 0xffffff, alpha: 0.12 });
  }

  private drawArena(): void {
    const { height, center, arenaRadius } = this.mapDef;
    const { x: cx, y: cy } = center;
    const g = this.decor;

    // 中央徽记: 左蓝右红半圆 (蓝方左/红方右)
    g.moveTo(cx, cy);
    g.arc(cx, cy, arenaRadius, Math.PI / 2, Math.PI * 1.5);
    g.closePath();
    g.fill(Theme.color.allyTint.pixi);
    g.moveTo(cx, cy);
    g.arc(cx, cy, arenaRadius, -Math.PI / 2, Math.PI / 2);
    g.closePath();
    g.fill(Theme.color.enemyTint.pixi);
    // 徽记白色细环
    g.circle(cx, cy, arenaRadius).stroke({ width: 3, color: 0xffffff, alpha: 0.3 });
    g.circle(cx, cy, arenaRadius * 0.55).stroke({ width: 2, color: 0xffffff, alpha: 0.1 });

    // 中央分界线 (从徽记上下边缘延伸到场地边界)
    const margin = 60;
    g.moveTo(cx, margin).lineTo(cx, cy - arenaRadius).stroke({ width: 2, color: 0xffffff, alpha: 0.1 });
    g.moveTo(cx, cy + arenaRadius).lineTo(cx, height - margin).stroke({ width: 2, color: 0xffffff, alpha: 0.1 });

    this.drawSpawnRing(this.mapDef.blueSpawn, Theme.color.ally.pixi);
    this.drawSpawnRing(this.mapDef.redSpawn, Theme.color.enemy.pixi);
  }

  private drawSpawnRing(pos: { x: number; y: number }, color: number): void {
    const g = this.decor;
    g.circle(pos.x, pos.y, 95).stroke({ width: 3, color, alpha: 0.55 });
    g.circle(pos.x, pos.y, 95).fill({ color, alpha: 0.06 });
    g.circle(pos.x, pos.y, 50).stroke({ width: 2, color, alpha: 0.25 });
  }

  // ============================================================
  //  ring 方案A 环形竞技场（新实现，不影响 standard）
  // ============================================================

  private drawRingBackground(): void {
    const { width, height, ring } = this.mapDef;
    if (!ring) return;
    const { innerRadius: R_IN, outerRadius: R_OUT } = ring;
    const cx = this.mapDef.center.x;
    const cy = this.mapDef.center.y;

    // v0.53.3: 暗色系配色 (HUD 可读性优先)
    // v0.53.5: 删除桥底色标识 + 空气墙改低调深色; v0.53.7: 空气墙/禁区暗化全部移除
    // 1) 外场禁区(背景): 深蓝黑底色 — 跑道外不可达, 仅作背景
    this.bg.rect(0, 0, width, height).fill(0x0a0e1a);

    // 2) 跑道环形区域: 暗灰蓝 (合法走位区, 深但不黑)
    this.bg.circle(cx, cy, R_OUT).fill(0x2a3142);

    // 3) 中央岛: 暗紫 (区别于跑道, 神秘感)
    this.bg.circle(cx, cy, R_IN).fill(0x3a2a4a);
  }

  private drawRingArena(): void {
    if (!this.ringLayer || !this.mapDef.ring) return;
    const cx = this.mapDef.center.x;
    const cy = this.mapDef.center.y;
    const g = this.ringLayer;
    const W = this.mapDef.width;
    const H = this.mapDef.height;

    // v0.53.7: 删除空气墙与禁区暗化/边界描边 — 跑道外即背景深色底, 地图干净无黑线
    // (跑道圆/岛圆已在 drawRingBackground 用颜色区分可走区域, 超出外圈会被拉回)

    // 画质中/高: 极淡网格线 (场地感)
    if (this.quality.tier !== 'low') {
      const grid = 100;
      for (let x = 0; x <= W; x += grid) {
        g.moveTo(x, 0).lineTo(x, H).stroke({ width: 1, color: 0x6a8aaa, alpha: 0.06 });
      }
      for (let y = 0; y <= H; y += grid) {
        g.moveTo(0, y).lineTo(W, y).stroke({ width: 1, color: 0x6a8aaa, alpha: 0.06 });
      }
    }

    // 中央岛中心徽记: 暗色系下用青金配色
    g.circle(cx, cy, 130).stroke({ width: 3, color: 0x3a6a8a, alpha: 0.85 });
    g.circle(cx, cy, 150).stroke({ width: 1, color: 0x5a8aaa, alpha: 0.4 });
    g.moveTo(cx - 90, cy).lineTo(cx + 90, cy).stroke({ width: 1, color: 0x5a8aaa, alpha: 0.5 });
    g.moveTo(cx, cy - 90).lineTo(cx, cy + 90).stroke({ width: 1, color: 0x5a8aaa, alpha: 0.5 });

    // 蓝/红出生光圈 (跑道内左右两侧)
    this.drawSpawnRing(this.mapDef.blueSpawn, Theme.color.ally.pixi);
    this.drawSpawnRing(this.mapDef.redSpawn, Theme.color.enemy.pixi);

    // 中央超级血包位点: 金色闪光 (暗色背景下更醒目)
    g.circle(cx, cy, 36).fill({ color: 0xffaa00, alpha: 0.22 });
    g.circle(cx, cy, 26).stroke({ width: 3, color: 0xffcc40, alpha: 0.9 });
    g.circle(cx, cy, 14).fill({ color: 0xffe070, alpha: 0.95 });
  }

  // ============================================================
  //  epoch 时光裂隙: 三时代交错 (v0.74.0) — 纯视觉, 无碰撞
  // ============================================================

  private drawEpochBackground(): void {
    const { width: W, height: H } = this.mapDef;
    const Z1 = W / 3;   // 1000 — 远古/裂隙 分界
    const Z2 = (W * 2) / 3; // 2000 — 裂隙/赛博 分界
    const margin = 60;

    // 深底 + 场地 (与 standard 同底色)
    this.bg.rect(0, 0, W, H).fill(Theme.color.bgBase.pixi);
    this.bg.rect(0, 0, W, H).fill(Theme.color.bgSurface.pixi);

    // 三区时代色带: 色相常量 + alpha 叠加派生 (暗底上区分时代, HUD 可读性优先)
    // 远古琥珀 / 裂隙紫 / 赛博青
    this.bg.rect(0, 0, Z1, H).fill({ color: 0xffb84d, alpha: 0.14 });
    this.bg.rect(Z1, 0, Z2 - Z1, H).fill({ color: 0x7c5cff, alpha: 0.12 });
    this.bg.rect(Z2, 0, W - Z2, H).fill({ color: 0x3fd0ff, alpha: 0.12 });

    // 区界分隔线 (纯视觉)
    this.bg.moveTo(Z1, 0).lineTo(Z1, H).stroke({ width: 2, color: 0xffffff, alpha: 0.15 });
    this.bg.moveTo(Z2, 0).lineTo(Z2, H).stroke({ width: 2, color: 0xffffff, alpha: 0.15 });

    // 画质分档: 非低画质加细微网格线 (场地感, 同 standard)
    if (this.quality.tier !== 'low') {
      const grid = 100;
      for (let x = margin; x <= W - margin; x += grid) {
        this.bg.moveTo(x, margin).lineTo(x, H - margin).stroke({ width: 1, color: 0xffffff, alpha: 0.03 });
      }
      for (let y = margin; y <= H - margin; y += grid) {
        this.bg.moveTo(margin, y).lineTo(W - margin, y).stroke({ width: 1, color: 0xffffff, alpha: 0.03 });
      }
    }

    // 场地边界描边
    this.bg.rect(margin, margin, W - margin * 2, H - margin * 2)
      .stroke({ width: 3, color: 0xffffff, alpha: 0.12 });
  }

  private drawEpochArena(): void {
    const { center, arenaRadius } = this.mapDef;
    const { x: cx, y: cy } = center;
    const g = this.decor;
    const W = this.mapDef.width;

    // v0.75.0 掩体: 实心墙 (深色填充 + 三区边框色 + 顶面高光), 不可穿过 + 挡普攻
    // 视觉明显区别于可穿装饰 (图腾柱/楼宇剪影为细线条)
    const obsColor = (x: number): number => (x < 1000 ? 0xffc76b : x < 2000 ? 0xa78bfa : 0x3fd0ff);
    if (this.mapDef.obstacles) {
      for (const o of this.mapDef.obstacles) {
        const col = obsColor(o.x);
        g.rect(o.x, o.y, o.w, o.h).fill({ color: 0x141c2b, alpha: 0.9 }).stroke({ width: 3, color: col, alpha: 0.85 });
        g.rect(o.x + 6, o.y + 8, o.w - 12, 10).fill({ color: col, alpha: 0.28 });
        g.moveTo(o.x + 6, o.y + 26).lineTo(o.x + o.w - 6, o.y + 26).stroke({ width: 1, color: col, alpha: 0.18 });
      }
    }

    // 1) 远古区: 图腾柱 ×2 (金色, 避开血包/出生点)
    const drawPillar = (px: number): void => {
      g.rect(px - 13, cy - 100, 26, 200).fill({ color: 0xffc76b, alpha: 0.05 }).stroke({ width: 2, color: 0xffc76b, alpha: 0.5 });
      g.rect(px - 20, cy - 118, 40, 12).stroke({ width: 2, color: 0xffc76b, alpha: 0.5 });
      g.moveTo(px, cy - 90).lineTo(px, cy + 90).stroke({ width: 1, color: 0xffc76b, alpha: 0.25 });
      g.moveTo(px - 10, cy - 40).lineTo(px + 10, cy - 40).stroke({ width: 1, color: 0xffc76b, alpha: 0.2 });
      g.moveTo(px - 10, cy + 40).lineTo(px + 10, cy + 40).stroke({ width: 1, color: 0xffc76b, alpha: 0.2 });
    };
    drawPillar(240);
    drawPillar(730);

    // 风化纹: 远古区短斜线 (alpha 极低)
    for (const [x, y, l] of [[180, 420, 120], [620, 320, 90], [880, 520, 110], [300, 1250, 100], [660, 1380, 130]] as const) {
      g.moveTo(x, y).lineTo(x + l * 0.6, y + l * 0.8).stroke({ width: 2, color: 0xffc76b, alpha: 0.12 });
    }

    // 2) 中央裂隙徽记: 比 standard 更大 + 放射裂纹 (60° 间隔折线)
    g.circle(cx, cy, arenaRadius).stroke({ width: 3, color: 0xa78bfa, alpha: 0.5 });
    g.circle(cx, cy, arenaRadius * 0.55).stroke({ width: 2, color: 0xa78bfa, alpha: 0.18 });
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 + Math.PI / 6;
      const r1 = 150;
      const r2 = arenaRadius * 0.92;
      const rMid = r1 + (r2 - r1) * 0.55;
      const ax = cx + Math.cos(a) * r1;
      const ay = cy + Math.sin(a) * r1;
      const bx = cx + Math.cos(a + 0.14) * rMid;
      const by = cy + Math.sin(a + 0.14) * rMid;
      const ex = cx + Math.cos(a) * r2;
      const ey = cy + Math.sin(a) * r2;
      g.moveTo(ax, ay).lineTo(bx, by).lineTo(ex, ey).stroke({ width: 2, color: 0xa78bfa, alpha: 0.35 });
    }

    // 3) 赛博区: 霓虹楼宇剪影 + 光带 (青色)
    const buildings = [
      { x: 2160, y: cy + 40, w: 70, h: 210 },
      { x: 2260, y: cy - 120, w: 90, h: 300 },
      { x: 2400, y: cy + 60, w: 60, h: 150 },
    ];
    for (const b of buildings) {
      g.rect(b.x, b.y, b.w, b.h).fill({ color: 0x3fd0ff, alpha: 0.06 }).stroke({ width: 2, color: 0x3fd0ff, alpha: 0.4 });
      for (let yy = b.y + 20; yy < b.y + b.h - 10; yy += 34) {
        g.moveTo(b.x + 8, yy).lineTo(b.x + b.w - 8, yy).stroke({ width: 1, color: 0x3fd0ff, alpha: 0.15 });
      }
    }
    g.moveTo(2050, cy + 340).lineTo(W - 50, cy + 340).stroke({ width: 3, color: 0x3fd0ff, alpha: 0.25 });
    g.moveTo(2080, cy - 340).lineTo(W - 80, cy - 340).stroke({ width: 2, color: 0x3fd0ff, alpha: 0.15 });

    // 蓝/红出生光圈
    this.drawSpawnRing(this.mapDef.blueSpawn, Theme.color.ally.pixi);
    this.drawSpawnRing(this.mapDef.redSpawn, Theme.color.enemy.pixi);

    // 中央超级血包 (时间水晶): 金色闪光标记 (同 ring)
    g.circle(cx, cy, 36).fill({ color: 0xffaa00, alpha: 0.22 });
    g.circle(cx, cy, 26).stroke({ width: 3, color: 0xffcc40, alpha: 0.9 });
    g.circle(cx, cy, 14).fill({ color: 0xffe070, alpha: 0.95 });
  }
}
