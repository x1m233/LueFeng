// 刘泽中二技能充能环截图验证 (v0.97.7 圆点方案): 截取按钮区域确认无蛛丝连线
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = 'E:\\掠锋\\game-主线';
const PORT = 9390;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.json': 'application/json', '.png': 'image/png' };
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
  '--headless=new', '--remote-debugging-port=9391',
  '--user-data-dir=' + process.env.TEMP + '\\g60-lzz-' + Date.now(),
  '--no-first-run', '--window-size=844,390', '--use-gl=angle', '--use-angle=swiftshader-webgl',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });

let ws;
for (let i = 0; i < 40; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:9391/json/list`)).json();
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
const errs = [];
sock.onmessage = ((orig) => (e) => {
  const msg = JSON.parse(e.data);
  if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
    errs.push(msg.params.type + ': ' + msg.params.args.map((a) => a.value ?? a.description ?? '?').join(' ').slice(0, 160));
  }
  orig(e);
})(sock.onmessage);
await send('Page.navigate', { url: `http://localhost:${PORT}/` });
await sleep(7000);
await evalv(`document.getElementById('btn-intro-fullscreen')?.click()`);
console.log('[1] intro clicked');
await sleep(5500);
await evalv(`document.getElementById('intro')?.click()`);
await sleep(1500);
// 单人 → 选人 → 刘泽中 (第 5 个卡)
console.log('[2] hs:', await evalv(`!document.getElementById('hero-select').classList.contains('hidden')`));
await evalv(`document.getElementById('btn-play')?.click()`);
await sleep(1500);
console.log('[3] hs now:', await evalv(`!document.getElementById('hero-select').classList.contains('hidden')`), 'cards:', await evalv(`document.querySelectorAll('#hs2-list .hs2-item').length`));
await sleep(1500);
await evalv(`(() => { const cards = document.querySelectorAll('#hs2-list .hs2-item'); const c = cards[4]; if (c) c.click(); return cards.length; })()`);
console.log('[4] clicked card4, active hero:', await evalv(`document.querySelector('#hs2-list .hs2-item.active')?.dataset.heroId`));
await sleep(1200);
await evalv(`document.getElementById('btn-hs2-confirm')?.click()`);
console.log('[5] confirm clicked');
await sleep(1500);
// 地图确认 → 进对局
console.log('[6] map visible:', await evalv(`!document.getElementById('map-select').classList.contains('hidden')`));
await evalv(`document.getElementById('btn-map-confirm')?.click()`);
console.log('[7] map confirmed');
await sleep(6000);
console.log('[8] canvas:', await evalv(`!!document.querySelector('canvas')`), 'webgl:', await evalv(`!!(document.querySelector('canvas')?.getContext('webgl2') || document.querySelector('canvas')?.getContext('webgl'))`));
await sleep(3000);
console.log('[9] console errs:', errs.length ? errs.slice(0, 5).join(' || ') : '(无)');
// 截取全屏 (含 HUD 二技能按钮)
const shot = await send('Page.captureScreenshot', { format: 'png' });
const out = 'E:\\掠锋\\_tmp-lzz-hud.png';
await writeFile(out, Buffer.from(shot.result.data, 'base64'));
console.log('截图已保存:', out);
sock.close(); chrome.kill(); server.close();
process.exit(0);
