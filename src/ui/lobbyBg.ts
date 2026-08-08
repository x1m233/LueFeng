// 掠锋 — 大厅背景灯明暗闪烁 (lobby-bg demo 实装到正式版)
// 蓝黑方案默认 (蓝灯闪烁), 呼吸 5 秒一个轮回; 背景整体亮度随呼吸 (UI 按钮/标题不动)
// 无畏红主题 (Palette D): 红图整图明暗呼吸 (与蓝灯一致) — 跟随主题自动切换
// 只渲染不改判定 (改动铁律: UI 层不动核心)

import { getPaletteKey } from '@ui/theme/Theme';

/** 亮层最大亮度 (背景灯上限, 照片整体压暗) */
const MAX_LIGHT = 0.7;
/** 呼吸速率倍率 (呼吸周期 = 10 / speedMul 秒; 2 → 5 秒一个轮回) */
const SPEED_MUL = 2;

interface Dust {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  a: number;
  tw: number;
  tws: number;
}

/** 初始化大厅背景: 主题感知的呼吸灯 + 粒子微尘 (页面加载后调用一次, 运行中跟随主题切换) */
export function initLobbyBg(): void {
  const stage = document.getElementById('bg-stage');
  if (!stage) return;
  const imgDarkEl = document.getElementById('imgDark') as HTMLImageElement | null;
  const imgRedDarkEl = document.getElementById('imgRedDark') as HTMLImageElement | null;
  const imgBlueEl = document.getElementById('imgBlue') as HTMLImageElement | null;
  const imgRedEl = document.getElementById('imgRed') as HTMLImageElement | null;
  const redGlowEl = document.getElementById('red-glow') as HTMLElement | null;

  // 主题应用: 无畏红 (D) → 黑红暗图 + 红图呼吸 + 红光晕; 电竞蓝 (A) → 普通暗图 + 蓝灯呼吸
  const applyTheme = (): void => {
    const isRed = getPaletteKey() === 'D';
    imgDarkEl?.classList.toggle('on', !isRed);
    imgRedDarkEl?.classList.toggle('on', isRed);
    imgBlueEl?.classList.toggle('on', !isRed);
    imgRedEl?.classList.toggle('on', isRed);
    redGlowEl?.classList.toggle('on', isRed);
  };
  applyTheme();

  let cur = MAX_LIGHT;
  let t = 0;
  let lastTs = 0;
  let theme = getPaletteKey();
  const period = 10 / SPEED_MUL;
  const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

  /* 呼吸: 正弦缓变 (0.2~MAX_LIGHT 明暗呼吸) */
  const frame = (ts: number): void => {
    requestAnimationFrame(frame);
    const key = getPaletteKey();
    if (key !== theme) {
      theme = key; // 主题运行中切换 → 背景方案即时跟随
      applyTheme();
    }
    const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0.016);
    lastTs = ts;
    t += dt;
    const s = (Math.sin((t / period) * Math.PI * 2 - Math.PI / 2) + 1) / 2;
    const goal = 0.2 + (MAX_LIGHT - 0.2) * s;
    const k = 1 - Math.exp(-dt * 6 * SPEED_MUL);
    cur = lerp(cur, goal, k);
    // 亮层: 蓝主题→蓝图 opacity 呼吸; 红主题→红图 opacity 呼吸 (与蓝一致), 光晕停用
    if (theme === 'D') {
      if (imgRedEl) imgRedEl.style.opacity = String(cur);
      if (redGlowEl) redGlowEl.style.opacity = '0';
      if (imgBlueEl) imgBlueEl.style.opacity = '0';
    } else if (imgBlueEl) {
      imgBlueEl.style.opacity = String(cur);
      if (redGlowEl) redGlowEl.style.opacity = '0';
      if (imgRedEl) imgRedEl.style.opacity = '0';
    }
    // 背景整体亮度随呼吸 (仅背景层, UI 不动): 0.6~1.0
    const B = 0.6 + 0.4 * (cur / MAX_LIGHT);
    stage.style.filter = `brightness(${B.toFixed(2)})`;
  };
  requestAnimationFrame(frame);

  initParticles();
}

/** 极淡粒子微尘 (蓝灯氛围, 克制不抢 UI; 无畏红主题下改红色微尘) */
function initParticles(): void {
  const canvas = document.getElementById('bg-particles') as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let W = 0;
  let H = 0;
  let DPR = 1;
  const resize = (): void => {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    const parent = canvas.parentElement;
    if (!parent) return;
    W = parent.clientWidth;
    H = parent.clientHeight;
    canvas.width = W * DPR;
    canvas.height = H * DPR;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  };
  // lobby 初始 hidden (display:none) → clientWidth=0; ResizeObserver 在恢复显示时刷新尺寸
  const parent = canvas.parentElement;
  if (parent && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(resize).observe(parent);
  }
  window.addEventListener('resize', resize);
  resize();
  const parts: Dust[] = [];
  for (let i = 0; i < 40; i++) {
    parts.push({
      x: Math.random() * W,
      y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.15,
      vy: -(0.05 + Math.random() * 0.2),
      r: 0.6 + Math.random() * 1.5,
      a: 0.04 + Math.random() * 0.1,
      tw: Math.random() * Math.PI * 2,
      tws: 0.008 + Math.random() * 0.02,
    });
  }
  const frame = (): void => {
    requestAnimationFrame(frame);
    ctx.clearRect(0, 0, W, H);
    // 粒子色跟随主题: 蓝 (170,200,255) / 无畏红 (255,90,100)
    const rgb = getPaletteKey() === 'D' ? '255, 90, 100' : '170, 200, 255';
    for (const p of parts) {
      p.x += p.vx;
      p.y += p.vy;
      p.tw += p.tws;
      if (p.y < -10) {
        p.y = H + 10;
        p.x = Math.random() * W;
      }
      if (p.x < -10) p.x = W + 10;
      else if (p.x > W + 10) p.x = -10;
      const alpha = p.a * (0.6 + 0.4 * Math.sin(p.tw));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${rgb},${alpha.toFixed(3)})`;
      ctx.fill();
    }
  };
  requestAnimationFrame(frame);
}
