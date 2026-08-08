// 全屏 + 横屏锁定集中处理 (v0.64.1 修复: 强制全屏后再锁横屏的时序; iOS 平台限制引导)
// 背景: 旧实现 requestFullscreen 与 orientation.lock('landscape') 同步调用,
//       lock 在进入全屏前执行被浏览器拒绝(规范要求 lock 仅全屏状态可用) → 只全屏不横屏。
// iOS Safari (iPhone): 无 Fullscreen API 且 screen.orientation.lock 只读,
//       唯一全屏方案是「添加到主屏幕」以 standalone 模式启动 → 检测并引导。

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
/** iPhone (排除 iPad: iPadOS 16.4+ 支持全屏 + 锁横屏) */
export const IS_IPHONE = /iPhone/i.test(ua);

type RequestFS = { requestFullscreen?: () => Promise<void>; webkitRequestFullscreen?: () => void };
type OrientationAny = { lock?: (o: string) => Promise<void> };

/** 是否支持全屏 API (iPhone Safari 不支持) */
export function fullscreenSupported(): boolean {
  const el = document.documentElement as RequestFS;
  return !!el.requestFullscreen || !!el.webkitRequestFullscreen;
}

/** 是否支持横屏锁定 (iPhone Safari 只读; Android Chrome / 桌面支持) */
export function canLockLandscape(): boolean {
  if (IS_IPHONE) return false;
  const o = screen.orientation as OrientationAny | undefined;
  return typeof o?.lock === 'function';
}

/** 锁横屏 (失败静默: 平台不支持则靠物理旋转 + #rotate-tip 提示) */
export function lockLandscape(): void {
  try {
    const o = screen.orientation as OrientationAny | undefined;
    if (o?.lock) o.lock('landscape').catch(() => {});
  } catch {
    /* ignore */
  }
}

/** 进入全屏并锁横屏: 先 await 全屏成功, 再 lock('landscape') — 修复"只全屏不横屏" */
export async function enterFullscreenLandscape(): Promise<boolean> {
  const el = document.documentElement as RequestFS;
  let entered = false;
  try {
    if (el.requestFullscreen) {
      await el.requestFullscreen();
      entered = true;
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
      entered = true;
    }
  } catch {
    entered = !!document.fullscreenElement; // 用户拒绝 / 平台不支持
  }
  // 全屏成功才锁横屏; 部分浏览器全屏事件异步, 延时兜底重试一次
  if (entered || document.fullscreenElement) {
    lockLandscape();
  } else {
    setTimeout(() => {
      if (document.fullscreenElement) lockLandscape();
    }, 300);
  }
  return entered;
}

/** iPhone Safari 无法自动全屏: 弹出一次性引导 (添加到主屏幕 = 全屏 + 自动横屏), 点击关闭 */
export function showIosFullscreenTip(): void {
  if (!IS_IPHONE || document.getElementById('ios-fs-tip')) return;
  const tip = document.createElement('div');
  tip.id = 'ios-fs-tip';
  tip.textContent = 'iPhone 上 Safari 无法自动全屏：点右上角「分享」→「添加到主屏幕」，从桌面图标进入即可全屏 + 横屏。';
  tip.style.cssText =
    'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:92%;z-index:9999;' +
    'background:rgba(15,23,42,.95);color:#fff;font:600 13px/1.6 system-ui,sans-serif;' +
    'padding:10px 16px;border:1px solid rgba(255,255,255,.2);border-radius:8px;text-align:center;cursor:pointer;' +
    'animation:iosTipIn .25s ease-out';
  const style = document.createElement('style');
  style.textContent = '@keyframes iosTipIn{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}';
  document.head.appendChild(style);
  tip.addEventListener('click', () => tip.remove());
  document.body.appendChild(tip);
}
