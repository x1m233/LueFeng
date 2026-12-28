// AI-1 独占 (ADR-0006): 加载页水印 (版本/浏览器/系统/IP/机型) + 加载进度
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { CURRENT_VERSION } from '@config/changelog';

/** 全局水印: 左下角两行 (版本/浏览器/系统 + IP/机型)，贯穿加载页到结算 */
export function initWatermark(): void {
  const el = document.getElementById('watermark');
  if (!el) return;
  const ua = navigator.userAgent;

  let browser = '浏览器未知';
  if (/MicroMessenger/i.test(ua)) browser = '微信内置浏览器';
  else if (/QQBrowser\//.test(ua)) browser = `QQ浏览器 ${ua.match(/QQBrowser\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Edg\//.test(ua)) browser = `Edge ${ua.match(/Edg\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Chrome\//.test(ua)) browser = `Chrome ${ua.match(/Chrome\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Firefox\//.test(ua)) browser = `Firefox ${ua.match(/Firefox\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Safari\//.test(ua) && !/CriOS|Edg/.test(ua)) browser = `Safari ${ua.match(/Version\/([\d.]+)/)?.[1] ?? ''}`;

  let os = '系统未知';
  if (/Android/.test(ua)) os = `Android ${ua.match(/Android ([\d.]+)/)?.[1] ?? ''}`;
  else if (/iPhone|iPad|iPod/.test(ua)) os = `iOS ${ua.match(/OS ([\d_]+)/)?.[1]?.replace(/_/g, '.') ?? ''}`;
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = `macOS ${ua.match(/Mac OS X ([\d_.]+)/)?.[1]?.replace(/_/g, '.') ?? ''}`;
  else if (/Linux/.test(ua)) os = 'Linux';

  const device = detectDevice(ua);

  // 第一行: 版本/浏览器/系统; 第二行: IP/机型 (IP 异步获取, 失败显示未知)
  const row1 = `掠锋 · v${CURRENT_VERSION} · ${browser} · ${os}`;
  const setRow2 = (ip: string): void => {
    el.textContent = `${row1}\nIP ${ip} · ${device}`;
  };
  setRow2('获取中');
  // 多源尝试: icanhazip(纯文本) 为主, ipify(JSON) 兜底; 总超时 6s
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  const ipv4ish = (t: string): boolean => /(\d{1,3}\.){3}\d{1,3}/.test(t);
  (async () => {
    try {
      const r1 = await fetch('https://ipv4.icanhazip.com', { signal: ctrl.signal });
      if (r1.ok) {
        const t = (await r1.text()).trim();
        if (t && ipv4ish(t)) { setRow2(t); return; }
      }
    } catch { /* 尝试下一源 */ }
    try {
      const r2 = await fetch('https://api.ipify.org?format=json', { signal: ctrl.signal });
      if (r2.ok) {
        const d = await r2.json();
        if (d && typeof d.ip === 'string' && d.ip) { setRow2(d.ip); return; }
      }
    } catch { /* 兜底 */ }
    setRow2('未知');
  })().finally(() => clearTimeout(timer));
}

/** 从 UA 识别设备机型: 品牌型号 → Android 括号段裸型号 → 设备类型兜底 (保证有值) */
export function detectDevice(ua: string): string {
  // 1) 品牌 + 型号 (品牌与型号以空格/连字符分隔; 纯裸型号交给第 2 步)
  const known = ua.match(
    /(iPhone[\d,A-Z]*|iPad[\d,A-Z]*|Pixel \d+(?: [A-Za-z]+)?|SM-[A-Z]\d{3}[A-Z]?|Xiaomi \d+[\w]*|Redmi \w+|HUAWEI [\w\-]+|HONOR \d+|MI \d+|OPPO \w+|vivo \w+|realme \w+|OnePlus \w+|MEIZU \w+)/i,
  );
  if (known) return known[0].trim();
  // 2) Android 括号段: 逐段取第一个像型号的 token (允许数字开头, 跳过系统/内核词)
  const seg = ua.match(/Android \d+;([^)]+)/)?.[1] ?? '';
  const tok = seg.split(';').map((s) => s.trim().split(/\s+/)[0]).find((t) =>
    /^[A-Za-z0-9][A-Za-z0-9\-]{3,23}$/.test(t)
    && !/^(MIUI|Xiaomi|Build|SamsungBrowser|wv|rv|AppleWebKit|Kernel|Linux)\b/i.test(t),
  );
  if (tok) return tok;
  // 3) 设备类型兜底
  if (/iPad|Tablet/.test(ua)) return '平板';
  if (/Mobile|Android|iPhone/.test(ua)) return '手机';
  return 'PC';
}

/** v0.71: 加载进度数字定时器 (模拟 0→88%, 真实加载完成后收满 100%) */
export let ldPctTimer = 0;
export function setLdPctTimer(v: number): void { ldPctTimer = v; }

/** v0.71: 加载完成 — 进度条收满 100% → 短暂定格 → 淡出加载页 (进入片头「点击全屏开始」界面) */
export function finishLoading(): void {
  clearInterval(ldPctTimer);
  const fill = document.getElementById('ld-bar-fill');
  const pct = document.getElementById('ld-pct');
  const status = document.getElementById('load-status');
  if (fill) fill.style.width = '100%';
  if (pct) pct.textContent = '100%';
  if (status) status.textContent = '加载完成';
  setTimeout(() => {
    document.getElementById('loading')?.classList.add('hidden');
  }, 500);
}
