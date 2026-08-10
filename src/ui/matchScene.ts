// AI-1 独占 (ADR-0006): 对局公共场景 — 地图/相机/特效/血包层 + 清理 + 血包同步
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { Container, Graphics } from 'pixi.js';
import { createStandardMap, createRingArenaMap, createEpochRiftMap, createCampaignMap, createBossArenaMap } from '@core/MapDef';
import type { MapDef, MapId } from '@core/MapDef';
import { MapRenderer } from '@engine/MapRenderer';
import { Camera } from '@engine/Camera';
import { EffectRenderer } from '@engine/EffectRenderer';
import { gameApp, currentLoop, lastHud, setCurrentLoop, setLastHud } from '../main';
import { setCurrentEffectRenderer } from './result';
import { setActiveTrainingCamp } from './training';

/** 清理当前对局 (停循环 + 释放 HUD 监听 + 清空 world/hud 层 + 重置训练营) */
export function cleanupMatch(): void {
  currentLoop?.stop();
  setCurrentLoop(null);
  lastHud?.destroy(); // 移除 resize 监听，避免跨对局累积
  setLastHud(null);
  setCurrentEffectRenderer(null);
  // 训练营 (ADR-0008): 清理一键结束按钮 + 重置对局内训练营标志
  const endBtn = document.getElementById('btn-training-end');
  if (endBtn) {
    endBtn.onclick = null;
    endBtn.classList.add('hidden');
  }
  setActiveTrainingCamp(false);
  gameApp.world.removeChildren().forEach((c) => c.destroy({ children: true }));
  gameApp.hud.removeChildren().forEach((c) => c.destroy({ children: true }));
}

// --- v0.80.0 重构: 1v1/2v2 对局公共场景与反馈系统 (原 startMatch/startMatch2v2 逐行重复) ---

/** 创建对局场景: 地图渲染 + 相机 + 特效层 + 血包层 (行为与两处旧实现完全一致) */
export function createMatchScene(mapId: MapId): { mapDef: MapDef; camera: Camera; effectRenderer: EffectRenderer; pickupLayer: Container } {
  const mapDef = mapId === 'ring' ? createRingArenaMap() : mapId === 'epoch' ? createEpochRiftMap() : mapId === 'bossarena' ? createBossArenaMap() : mapId === 'campaign' ? createCampaignMap() : createStandardMap();
  const mapRenderer = new MapRenderer(mapDef, gameApp.quality);
  gameApp.world.addChild(mapRenderer.container);
  const camera = new Camera(gameApp.screen, mapDef.width, mapDef.height);
  camera.zoom = Math.min(1, gameApp.screen.width / 1150);
  const effectRenderer = new EffectRenderer(gameApp.quality);
  setCurrentEffectRenderer(effectRenderer);
  gameApp.world.addChild(effectRenderer.container);
  const pickupLayer = new Container();
  pickupLayer.zIndex = 40;
  gameApp.world.addChild(pickupLayer);
  return { mapDef, camera, effectRenderer, pickupLayer };
}

/** 血包层上一帧数据快照 (脏检查: 未变化则跳过重建, 避免每帧销毁/创建 Graphics 拖垮主线程) */
let lastPickupKey = '';

/** 同步血包地面图标 (数据源: 驱动快照; 仅数据变化时重建) */
export function syncPickupLayer(layer: Container, pickups: { x: number; y: number; isSuper: boolean }[]): void {
  const key = pickups.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)},${p.isSuper ? 1 : 0}`).join('|');
  if (key === lastPickupKey) return;
  lastPickupKey = key;
  layer.removeChildren().forEach((c) => c.destroy({ children: true }));
  for (const p of pickups) {
    const g = new Graphics();
    if (p.isSuper) {
      // 超级血包: 金色光环 + 大十字 + 橘金色
      g.circle(0, 0, 42).fill({ color: 0x663300, alpha: 0.28 });
      g.circle(0, 0, 34).stroke({ width: 3, color: 0xffaa00, alpha: 0.9 });
      g.circle(0, 0, 20).fill({ color: 0xffcc40, alpha: 0.5 });
      // 十字 (橘金)
      g.rect(-5, -22, 10, 44).fill({ color: 0xffcc40, alpha: 0.95 });
      g.rect(-22, -5, 44, 10).fill({ color: 0xffcc40, alpha: 0.95 });
    } else {
      // 普通血包: 绿十字
      g.circle(0, 0, 28).fill({ color: 0x224422, alpha: 0.3 });
      g.circle(0, 0, 22).stroke({ width: 2, color: 0x40ff60, alpha: 0.6 });
      g.rect(-4, -16, 8, 32).fill({ color: 0x40ff60, alpha: 0.9 });
      g.rect(-16, -4, 32, 8).fill({ color: 0x40ff60, alpha: 0.9 });
    }
    g.x = p.x;
    g.y = p.y;
    layer.addChild(g);
  }
}
