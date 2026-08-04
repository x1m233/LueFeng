// 地图渲染 — 大型 1v1 竞技场，扁平极简风格
// 深色场地 + 中央双色圆徽记 + 左右出生光圈 + 分界线
// 无塔/无水晶/无兵线

import { Container, Graphics } from 'pixi.js';
import type { MapDef } from '@core/MapDef';
import type { QualityConfig } from '@core/types';
import { Theme } from '@ui/theme/Theme';

export class MapRenderer {
  readonly container: Container;
  private bg: Graphics;
  private decor: Graphics;

  constructor(private mapDef: MapDef, private quality: QualityConfig) {
    this.container = new Container();
    this.bg = new Graphics();
    this.decor = new Graphics();
    this.container.addChild(this.bg);
    this.container.addChild(this.decor);

    this.drawBackground();
    this.drawArena();
  }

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
    // 左半圆 (蓝)
    g.moveTo(cx, cy);
    g.arc(cx, cy, arenaRadius, Math.PI / 2, Math.PI * 1.5);
    g.closePath();
    g.fill(Theme.color.allyTint.pixi);
    // 右半圆 (红)
    g.moveTo(cx, cy);
    g.arc(cx, cy, arenaRadius, -Math.PI / 2, Math.PI / 2);
    g.closePath();
    g.fill(Theme.color.enemyTint.pixi);
    // 徽记白色细环
    g.circle(cx, cy, arenaRadius).stroke({ width: 3, color: 0xffffff, alpha: 0.3 });
    // 徽记内辅助环
    g.circle(cx, cy, arenaRadius * 0.55).stroke({ width: 2, color: 0xffffff, alpha: 0.1 });

    // 中央分界线 (从徽记上下边缘延伸到场地边界)
    const margin = 60;
    g.moveTo(cx, margin).lineTo(cx, cy - arenaRadius).stroke({ width: 2, color: 0xffffff, alpha: 0.1 });
    g.moveTo(cx, cy + arenaRadius).lineTo(cx, height - margin).stroke({ width: 2, color: 0xffffff, alpha: 0.1 });

    // 左右出生点光圈 (蓝方左 / 红方右)
    this.drawSpawnRing(this.mapDef.blueSpawn, Theme.color.ally.pixi);
    this.drawSpawnRing(this.mapDef.redSpawn, Theme.color.enemy.pixi);
  }

  private drawSpawnRing(pos: { x: number; y: number }, color: number): void {
    const g = this.decor;
    g.circle(pos.x, pos.y, 95).stroke({ width: 3, color, alpha: 0.55 });
    g.circle(pos.x, pos.y, 95).fill({ color, alpha: 0.06 });
    g.circle(pos.x, pos.y, 50).stroke({ width: 2, color, alpha: 0.25 });
  }
}
