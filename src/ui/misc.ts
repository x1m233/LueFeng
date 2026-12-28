// AI-1 独占 (ADR-0006): 通用小工具 — 字体/质感开关 + 全屏 + toast
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { enterFullscreenLandscape, fullscreenSupported, showIosFullscreenTip } from '@ui/fullscreen';
import { IS_TOUCH } from '../main';

/** v0.70.3: 字体设置 — misans=内置 MiSans / system=跟随系统 (设置→主题); DOM 由 html.font-system 类控制 */
export const FONT_KEY = 'yjh-font';
export function applyFontSelection(): void {
  document.documentElement.classList.toggle('font-system', (localStorage.getItem(FONT_KEY) ?? 'misans') === 'system');
}
/** v0.71.8: 界面质感 — on=毛玻璃(测试版, 吃性能) / off=标准(默认, 实色背景); DOM 由 html.glass 类控制 */
export const GLASS_KEY = 'yjh-glass';
export function applyGlassSelection(): void {
  document.documentElement.classList.toggle('glass', (localStorage.getItem(GLASS_KEY) ?? 'off') === 'on');
}

/** 移动端进入全屏 (仅触屏设备); v0.64.1: 全屏后自动锁横屏 */
export function enterFullscreen(): void {
  if (!IS_TOUCH) return;
  void enterFullscreenLandscape().then((entered) => {
    if (!entered && !fullscreenSupported()) showIosFullscreenTip();
  });
}

let toastTimer = 0;
/** 底部 toast 提示 */
export function toast(msg: string): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2600);
}
