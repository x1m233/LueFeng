// 地图渲染 — 支持两种地图:
//   standard: 深色场地 + 中央双色圆徽记 + 左右出生光圈 (原有)
//   ring:     方案A 环形竞技场: 中央岛 + 环形跑道 (v0.53.7: 无空气墙/无禁区暗化, 跑道全通)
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
}
