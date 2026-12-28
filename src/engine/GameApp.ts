// PixiJS 应用封装 — 管理渲染器、舞台、画质配置
// ADR-0002: PixiJS 渲染，性能第一

import { Application, Container } from 'pixi.js';
import { getQualityConfig } from './QualityTier';
import type { QualityConfig } from '@core/types';

export class GameApp {
  readonly app: Application;
  readonly world: Container;   // 游戏世界层 (地图、英雄、小兵)
  readonly hud: Container;     // HUD 层 (血条、技能按钮)
  readonly quality: QualityConfig;

  private constructor(app: Application, world: Container, hud: Container, quality: QualityConfig) {
    this.app = app;
    this.world = world;
    this.hud = hud;
    this.quality = quality;
  }

  static async create(canvas: HTMLCanvasElement): Promise<GameApp> {
    const quality = getQualityConfig();

    const app = new Application();
    await app.init({
      canvas,
      resizeTo: window,
      resolution: quality.resolution,
      autoDensity: true,
      antialias: quality.tier !== 'low',
      powerPreference: 'high-performance',
    });
    // 不设 ticker.maxFPS 锁帧: PixiJS v8 的 maxFPS 用 `|0` 截断时间戳做跳帧判断,
    // 在 90Hz/144Hz 屏上会让回调间隔变成 11/22ms、13.9/20.8ms 交替 → 移动一卡一顿。
    // 渲染跟随屏幕刷新率, 模拟仍由 FixedTimestepLoop 固定 60Hz + alpha 插值保证一致。
    app.ticker.maxFPS = 0;

    const world = new Container();
    world.sortableChildren = true; // 按 z-index 自动排序
    app.stage.addChild(world);

    const hud = new Container();
    hud.sortableChildren = true;
    app.stage.addChild(hud);

    return new GameApp(app, world, hud, quality);
  }

  get screen() {
    return this.app.screen;
  }

  destroy(): void {
    this.app.destroy(true);
  }
}
