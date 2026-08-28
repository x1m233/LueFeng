// 地图预览工具（AI-2 地图域，独立入口）
// map-preview.html 渲染入口：并排展示「标准竞技场 / 环形竞技场」的游戏内真实地图渲染，
// 支持主题（电竞蓝/无畏红）与画质档切换，可一键导出 PNG（地图原始像素尺寸），
// 供截图/导出作为游戏素材（如选地图界面卡片预览图）。
// 素材接入游戏侧由集成者/AI-1 处理，本页只产出素材来源。
// 边界：只读使用 Theme 配色与 QualityConfig，不修改任何共享模块。

import { Application, Container, Rectangle } from 'pixi.js';
import { createStandardMap, createRingArenaMap, createEpochRiftMap, createCanyonMap, type MapDef } from '@core/MapDef';
import { MapRenderer } from '@engine/MapRenderer';
import { getQualityConfig, setQualityTier } from '@engine/QualityTier';
import { setPalette, getPaletteKey, PALETTE_NAMES, type PaletteKey } from '@ui/theme/palette';
import type { QualityConfig, QualityTier } from '@core/types';

interface MapView {
  /** 文件名标识（standard / ring） */
  id: string;
  def: MapDef;
  container: Container;
}

/** 顶部工具条高度（DOM 覆盖在 canvas 上方，布局需避让） */
const TOOLBAR_H = 48;
const PAD = 16;

let app: Application;
let quality: QualityConfig = getQualityConfig();
let views: MapView[] = [];

const DEFS: { id: string; def: MapDef }[] = [
  { id: 'standard', def: createStandardMap() },
  { id: 'ring', def: createRingArenaMap() },
  { id: 'epoch', def: createEpochRiftMap() },
  { id: 'canyon', def: createCanyonMap() },
];

async function init(): Promise<void> {
  app = new Application();
  await app.init({
    canvas: document.getElementById('stage-canvas') as HTMLCanvasElement,
    resizeTo: window,
    resolution: 1,
    antialias: quality.tier !== 'low',
    background: 0x0f172a,
    powerPreference: 'high-performance',
  });

  rebuildViews();

  // 主题选择（与游戏 setPalette 共用，切换即时生效）
  const paletteSel = document.getElementById('sel-palette') as HTMLSelectElement;
  for (const [k, name] of Object.entries(PALETTE_NAMES)) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = name;
    paletteSel.appendChild(opt);
  }
  paletteSel.value = getPaletteKey();
  paletteSel.addEventListener('change', () => {
    setPalette(paletteSel.value as PaletteKey);
    rebuildViews();
  });

  // 画质选择
  const qualitySel = document.getElementById('sel-quality') as HTMLSelectElement;
  qualitySel.value = quality.tier;
  qualitySel.addEventListener('change', () => {
    setQualityTier(qualitySel.value as QualityTier);
    quality = getQualityConfig();
    rebuildViews();
  });

  document.getElementById('btn-export-standard')!.addEventListener('click', () => exportPNG(views[0]));
  document.getElementById('btn-export-ring')!.addEventListener('click', () => exportPNG(views[1]));
  document.getElementById('btn-export-epoch')!.addEventListener('click', () => exportPNG(views[2]));
  document.getElementById('btn-export-canyon')?.addEventListener('click', () => exportWebp(views[3]));

  window.addEventListener('resize', layout);
  layout();
}

/** 主题/画质变更后重建地图渲染器（Graphics 静态绘制，重建即可） */
function rebuildViews(): void {
  for (const v of views) app.stage.removeChild(v.container);
  views = DEFS.map(({ id, def }) => {
    const renderer = new MapRenderer(def, quality);
    app.stage.addChild(renderer.container);
    return { id, def, container: renderer.container };
  });
  layout();
}

/** 三张地图并排，各自适配 1/3 屏幕区域并居中 */
function layout(): void {
  if (!app || views.length === 0) return;
  const availW = app.screen.width - PAD * (views.length + 1);
  const availH = app.screen.height - TOOLBAR_H - PAD * 2;
  if (availW <= 0 || availH <= 0) return;
  const regionW = availW / views.length;
  views.forEach((v, i) => {
    const s = Math.min(regionW / v.def.width, availH / v.def.height);
    v.container.scale.set(s);
    v.container.position.set(
      PAD + i * (regionW + PAD) + (regionW - v.def.width * s) / 2,
      TOOLBAR_H + PAD + (availH - v.def.height * s) / 2,
    );
  });
}

/** 导出地图整图 PNG（地图原始像素尺寸） */
function exportPNG(view: MapView): void {
  // 临时还原 transform，保证按地图原始像素导出（extract 不受屏幕缩放影响）
  const pos = view.container.position.clone();
  const sx = view.container.scale.x;
  const sy = view.container.scale.y;
  view.container.scale.set(1);
  view.container.position.set(0, 0);

  const canvas = app.renderer.extract.canvas({
    target: view.container,
    frame: new Rectangle(0, 0, view.def.width, view.def.height),
    resolution: 1,
  });

  view.container.scale.set(sx, sy);
  view.container.position.set(pos.x, pos.y);

  canvas.toBlob?.((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `map-${view.id}-${getPaletteKey()}-${quality.tier}.png`;
    a.click();
    URL.revokeObjectURL(url);
  }, 'image/png');
}

/** 导出地图 webp 到 #export-out (供 headless 捕获 base64; 选图预览图用 webp) */
function exportWebp(view: MapView): void {
  const pos = view.container.position.clone();
  const sx = view.container.scale.x;
  view.container.scale.set(1);
  view.container.position.set(0, 0);
  const canvas = (app.renderer as unknown as { extract: { canvas: (o: unknown) => HTMLCanvasElement } }).extract.canvas({
    target: view.container,
    frame: new Rectangle(0, 0, view.def.width, view.def.height),
    resolution: 1,
  });
  view.container.scale.set(sx);
  view.container.position.set(pos.x, pos.y);
  const out = document.getElementById('export-out') as HTMLDivElement | null;
  if (out && canvas) { out.textContent = canvas.toDataURL('image/webp', 0.9); out.dataset.ready = '1'; }
}

void init();
