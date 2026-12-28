// 终结演出立绘对齐验证: 转场测量算法 == 结算立绘动画终态, fly 终态 rect == 立绘 rect (1v1 + 2v2)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

// 仓库根 = 本脚本所在 tools/ 的上一级 (不再硬编码旧仓库路径); 依赖 dist/ 已构建
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9394;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.json': 'application/json', '.png': 'image/png', '.mp3': 'audio/mpeg' };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = join(ROOT, 'dist', p);
    await stat(file);
    res.writeHead(200, { 'Content-Type': mime[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => server.listen(PORT, r));

const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=9395',
  '--user-data-dir=' + process.env.TEMP + '\\g60-fly2-' + Date.now(),
  '--no-first-run', '--window-size=844,390', '--use-gl=angle', '--use-angle=swiftshader-webgl',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });

let ws;
for (let i = 0; i < 40; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:9395/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (page) { ws = page.webSocketDebuggerUrl; break; }
  } catch { /* retry */ }
  await sleep(250);
}
const sock = new WebSocket(ws);
let id = 0;
const pending = new Map();
sock.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
await new Promise((r) => { sock.onopen = r; });
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); sock.send(JSON.stringify({ id: i, method, params })); });
const evalv = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

await send('Runtime.enable');
await send('Page.navigate', { url: `http://localhost:${PORT}/` });
await sleep(5000);

// 页面内验证 (测量算法与 result.ts startFinisherFly 一致)
const out = await evalv(`(async () => {
  const results = [];
  const panel = document.getElementById('match-result');
  const heroesEl = document.getElementById('mrHeroes');
  const fly = document.getElementById('finisher-fly');
  const H = window.innerHeight;
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { left: +r.left.toFixed(2), bottom: +r.bottom.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) }; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // —— 场景 1: 1v1 (wuxiaojun) ——
  heroesEl.className = 'mr-heroes';
  heroesEl.innerHTML = '<div class="mr-hero-big"><img src="/assets/heroes/wuxiaojun-portrait.webp" alt=""></div>';
  panel.dataset['2v2'] = '0';
  await new Promise((res) => { const im = heroesEl.querySelector('img'); if (im.complete && im.naturalWidth) res(); else im.onload = res; });
  // [1] 冻结动画 → 测量 (startFinisherFly 算法)
  panel.classList.remove('hidden');
  const els1 = Array.from(panel.querySelectorAll('.mr-hero, .mr-hero-big, .mr-2v2hero-main'));
  els1.forEach((el) => { el.style.animation = 'none'; el.style.transform = 'none'; });
  const frozen = rectOf(heroesEl.querySelector('.mr-hero-big img'));
  els1.forEach((el) => { el.style.animation = ''; el.style.transform = ''; });
  panel.classList.add('hidden');
  // [2] 独立对照: 不冻结, 面板显示等动画播完 (~800ms), 测终态
  panel.classList.remove('hidden');
  await sleep(800);
  const settled = rectOf(heroesEl.querySelector('.mr-hero-big img'));
  panel.classList.add('hidden');
  results.push({ case: '1v1 冻结测量 vs 动画终态', frozen, settled, dx: Math.abs(frozen.left - settled.left), dy: Math.abs(frozen.bottom - settled.bottom), dw: Math.abs(frozen.width - settled.width), dh: Math.abs(frozen.height - settled.height) });
  // [3] fly 终态赋值 → rect 对齐
  fly.src = '/assets/heroes/wuxiaojun-portrait.webp';
  await new Promise((res) => { if (fly.complete && fly.naturalWidth) res(); else fly.onload = res; });
  fly.style.transition = 'none';
  fly.style.left = frozen.left + 'px';
  fly.style.top = frozen.bottom + 'px';
  fly.style.width = frozen.width + 'px';
  fly.style.height = frozen.height + 'px';
  const flyR = rectOf(fly);
  results.push({ case: '1v1 fly 终态 vs 立绘', flyR, target: frozen, dx: Math.abs(flyR.left - frozen.left), dy: Math.abs(flyR.bottom - frozen.bottom), dw: Math.abs(flyR.width - frozen.width), dh: Math.abs(flyR.height - frozen.height) });

  // —— 场景 2: 2v2 (main = wuxiaojun 胜方蓝队) ——
  heroesEl.className = 'mr-heroes mr-heroes-2v2';
  heroesEl.innerHTML = '<div class="mr-2v2hero-main"><img src="/assets/heroes/wuxiaojun-portrait.webp" alt=""></div>' +
    '<div class="mr-2v2hero-sub"><img src="/assets/heroes/huyufan-portrait.webp" alt=""></div>' +
    '<div class="mr-2v2hero-mini"><img src="/assets/heroes/zhangxuanhao-portrait.webp" alt=""><img src="/assets/heroes/liuzezhong-portrait.webp" alt=""></div>';
  panel.dataset['2v2'] = '1';
  await new Promise((res) => { const im = heroesEl.querySelector('.mr-2v2hero-main img'); if (im.complete && im.naturalWidth) res(); else im.onload = res; });
  panel.classList.remove('hidden');
  const els2 = Array.from(panel.querySelectorAll('.mr-hero, .mr-hero-big, .mr-2v2hero-main'));
  els2.forEach((el) => { el.style.animation = 'none'; el.style.transform = 'none'; });
  const frozen2 = rectOf(heroesEl.querySelector('.mr-2v2hero-main img'));
  els2.forEach((el) => { el.style.animation = ''; el.style.transform = ''; });
  panel.classList.add('hidden');
  panel.classList.remove('hidden');
  await sleep(800);
  const settled2 = rectOf(heroesEl.querySelector('.mr-2v2hero-main img'));
  panel.classList.add('hidden');
  results.push({ case: '2v2 冻结测量 vs 动画终态', frozen: frozen2, settled: settled2, dx: Math.abs(frozen2.left - settled2.left), dy: Math.abs(frozen2.bottom - settled2.bottom), dw: Math.abs(frozen2.width - settled2.width), dh: Math.abs(frozen2.height - settled2.height) });
  fly.src = '/assets/heroes/wuxiaojun-portrait.webp';
  await new Promise((res) => { if (fly.complete && fly.naturalWidth) res(); else fly.onload = res; });
  fly.style.transition = 'none';
  fly.style.left = frozen2.left + 'px';
  fly.style.top = frozen2.bottom + 'px';
  fly.style.width = frozen2.width + 'px';
  fly.style.height = frozen2.height + 'px';
  const flyR2 = rectOf(fly);
  results.push({ case: '2v2 fly 终态 vs 立绘', flyR: flyR2, target: frozen2, dx: Math.abs(flyR2.left - frozen2.left), dy: Math.abs(flyR2.bottom - frozen2.bottom), dw: Math.abs(flyR2.width - frozen2.width), dh: Math.abs(flyR2.height - frozen2.height) });

  return { innerH: H, results };
})()`);
console.log(JSON.stringify(out, null, 2));
const ok = out && out.results && out.results.every((c) => c.dx < 2 && c.dy < 2 && c.dw < 2 && c.dh < 2);
console.log(ok ? 'PASS: 测量算法=动画终态, fly 终态与结算立绘完全对齐 (<2px)' : 'FAIL');
sock.close(); chrome.kill(); server.close();
process.exit(ok ? 0 : 1);
