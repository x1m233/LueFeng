// 个人主页标签页验收 (AI-01 派工单 20260814): CDP 实测
// 覆盖: tab 切换无 JS 错误 / 主页零溢出 (scrollHeight ≤ clientHeight) / 游客与已登录两态 / 弹窗复用 / 截图证据
// 用法: 先 npm run build, 再 node tools/verify-profile-tab.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

// 仓库根 = 本脚本所在 tools/ 的上一级 (不再硬编码旧仓库路径); 依赖 dist/ 已构建
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9392;
const CHROME = 'C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe';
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
  '--headless=new', '--remote-debugging-port=9393',
  '--user-data-dir=' + process.env.TEMP + '\\g60-profile-' + Date.now(),
  '--no-first-run', '--window-size=844,390', '--use-gl=angle', '--use-angle=swiftshader-webgl',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });

let ws;
for (let i = 0; i < 40; i++) {
  try {
    const list = await (await fetch('http://127.0.0.1:9393/json/list')).json();
    const page = list.find((t) => t.type === 'page');
    if (page) { ws = page.webSocketDebuggerUrl; break; }
  } catch { /* retry */ }
  await sleep(250);
}
if (!ws) { console.error('FATAL: chrome CDP 未就绪'); process.exit(1); }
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
// 精确视口: 主目标 844×390 (手机横屏), 窄屏验证 640×360 (16:9 小屏) — 避免 headless window-size 失真
await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
const errs = [];
const exceptions = [];
sock.onmessage = ((orig) => (e) => {
  const msg = JSON.parse(e.data);
  if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
    errs.push(msg.params.type + ': ' + msg.params.args.map((a) => a.value ?? a.description ?? '?').join(' ').slice(0, 160));
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    exceptions.push((msg.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 160));
  }
  orig(e);
})(sock.onmessage);

const shot = async (file) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(ROOT, 'tools', file), Buffer.from(s.result.data, 'base64'));
  console.log('截图已保存:', join(ROOT, 'tools', file));
};

const FAILS = [];
const check = (name, cond, detail) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
  if (!cond) FAILS.push(name);
};

// 进入大厅 (intro: 点击全屏 → 点击开始)
const enterLobby = async () => {
  await sleep(7000);
  await evalv(`document.getElementById('btn-intro-fullscreen')?.click()`);
  await sleep(5500);
  await evalv(`document.getElementById('intro')?.click()`);
  await sleep(1800);
  check('进入大厅', await evalv(`!document.getElementById('lobby').classList.contains('hidden')`));
};

await send('Page.navigate', { url: `http://localhost:${PORT}/` });
await enterLobby();

// ===== ① 游客态主页 =====
await evalv(`document.getElementById('nav-profile')?.click()`);
await sleep(1200);
const guest = {
  profileOn: await evalv(`!document.getElementById('profile').classList.contains('hidden')`),
  lobbyOff: await evalv(`document.getElementById('lobby').classList.contains('hidden')`),
  topbarOn: await evalv(`!document.getElementById('topbar').classList.contains('hidden')`),
  bgOn: await evalv(`!document.getElementById('bg-shared').classList.contains('hidden')`),
  navOn: await evalv(`document.getElementById('nav-profile').classList.contains('on')`),
  stateTag: await evalv(`document.getElementById('pf-state-tag').textContent`),
  uid: await evalv(`document.getElementById('pf-uid').textContent`),
  name: await evalv(`document.getElementById('pf-name').textContent`),
  guideOn: await evalv(`!document.getElementById('pf-guide').classList.contains('hidden')`),
  logoutOff: await evalv(`document.getElementById('pf-btn-logout').classList.contains('hidden')`),
  avatarOff: await evalv(`document.getElementById('pf-avatar').classList.contains('hidden')`),
  heroSrc: await evalv(`document.getElementById('pf-hero-portrait').src`),
  viewport: await evalv(`[window.innerWidth, window.innerHeight]`),
  cardOver: await evalv(`(() => Array.from(document.querySelectorAll('.pf-card')).map(c => [c.className, c.scrollHeight, c.clientHeight]).filter(x => x[1] > x[2] + 1))()`),
  overflow: await evalv(`(() => { const p = document.getElementById('profile'); const l = document.querySelector('.pf-layout'); return { p: [p.scrollHeight, p.clientHeight, p.scrollWidth, p.clientWidth], l: [l.scrollHeight, l.clientHeight] }; })()`),
};
await sleep(1500);
guest.heroOk = await evalv(`document.getElementById('pf-hero-portrait').naturalWidth > 0`);

check('主页显示', guest.profileOn);
check('大厅收起', guest.lobbyOff);
check('顶栏保留', guest.topbarOn);
check('共享背景可见', guest.bgOn);
check('nav-profile 激活态', guest.navOn);
check('游客态标签', guest.stateTag === '游客', guest.stateTag);
check('游客 uid 8 位', /^[0-9A-F]{8}$/.test(guest.uid), guest.uid);
check('游客昵称兜底', guest.name === '游客', guest.name);
check('游客引导可见', guest.guideOn);
check('退出登录隐藏', guest.logoutOff);
check('游客头像隐藏', guest.avatarOff);
check('最拿手立绘加载', guest.heroOk, guest.heroSrc.replace('http://localhost:9392', ''));
check('主页零溢出', guest.overflow.p[0] <= guest.overflow.p[1] && guest.overflow.p[2] <= guest.overflow.p[3]
  && guest.overflow.l[0] <= guest.overflow.l[1], JSON.stringify(guest.overflow));
check('卡片内容无裁切', guest.cardOver.length === 0, JSON.stringify(guest.cardOver) + ' 视口 ' + JSON.stringify(guest.viewport));
await shot('_tmp-profile-guest.png');

// ===== ①b 窄屏 640×360 (16:9 小屏): 零溢出 + 无裁切 + 立绘可见 =====
await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 360, deviceScaleFactor: 1, mobile: true });
await sleep(600);
const narrow = {
  overflow: await evalv(`(() => { const p = document.getElementById('profile'); return [p.scrollHeight, p.clientHeight, p.scrollWidth, p.clientWidth]; })()`),
  cardOver: await evalv(`(() => Array.from(document.querySelectorAll('.pf-card')).map(c => [c.className, c.scrollHeight, c.clientHeight]).filter(x => x[1] > x[2] + 1))()`),
  heroOk: await evalv(`document.getElementById('pf-hero-portrait').naturalWidth > 0 && document.getElementById('pf-hero-portrait').getBoundingClientRect().height > 60`),
};
check('窄屏零溢出', narrow.overflow[0] <= narrow.overflow[1] && narrow.overflow[2] <= narrow.overflow[3], JSON.stringify(narrow.overflow));
check('窄屏卡片无裁切', narrow.cardOver.length === 0, JSON.stringify(narrow.cardOver));
check('窄屏立绘可见', narrow.heroOk);
await shot('_tmp-profile-narrow.png');
await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
await sleep(400);

// ===== ② tab 切换 =====
await evalv(`document.getElementById('nav-settings')?.click()`);
await sleep(800);
check('切到设置', await evalv(`!document.getElementById('settings').classList.contains('hidden') && document.getElementById('profile').classList.contains('hidden')`));
await evalv(`document.getElementById('nav-lobby')?.click()`);
await sleep(800);
check('设置回大厅', await evalv(`!document.getElementById('lobby').classList.contains('hidden') && document.getElementById('settings').classList.contains('hidden')`));
await evalv(`document.getElementById('nav-profile')?.click()`);
await sleep(800);
check('再切回主页', await evalv(`!document.getElementById('profile').classList.contains('hidden')`));

// 弹窗复用: 改名 / 注册面板 (主页保留, 顶栏保留)
await evalv(`document.getElementById('pf-btn-rename')?.click()`);
await sleep(600);
check('主页打开改名弹窗', await evalv(`!document.getElementById('rename-dialog').classList.contains('hidden') && !document.getElementById('profile').classList.contains('hidden')`));
await evalv(`document.getElementById('btn-rename-cancel')?.click()`);
await sleep(400);
await evalv(`document.getElementById('pf-btn-register')?.click()`);
await sleep(600);
check('主页打开注册面板', await evalv(`!document.getElementById('account-dialog').classList.contains('hidden')`));
await evalv(`document.getElementById('btn-acct-cancel')?.click()`);
await sleep(400);

// ===== ③ 已登录态 (localStorage 注入 → 刷新 → 两态断言) =====
await evalv(`(() => {
  localStorage.setItem('luefeng.account.account', JSON.stringify('tester'));
  localStorage.setItem('luefeng.account.nickname', JSON.stringify('掠锋使'));
  localStorage.setItem('luefeng.account.avatar', JSON.stringify('assets/heroes/wuxiaojun-avatar.webp'));
  localStorage.setItem('luefeng.account.uid', JSON.stringify('A7K2M9QX'));
  location.reload();
})()`);
await enterLobby();
await evalv(`document.getElementById('nav-profile')?.click()`);
await sleep(1500);
const logged = {
  stateTag: await evalv(`document.getElementById('pf-state-tag').textContent`),
  stateOn: await evalv(`document.getElementById('pf-state-tag').classList.contains('on')`),
  uid: await evalv(`document.getElementById('pf-uid').textContent`),
  name: await evalv(`document.getElementById('pf-name').textContent`),
  guideOff: await evalv(`document.getElementById('pf-guide').classList.contains('hidden')`),
  logoutOn: await evalv(`!document.getElementById('pf-btn-logout').classList.contains('hidden')`),
  avatarOn: await evalv(`!document.getElementById('pf-avatar').classList.contains('hidden') && document.getElementById('pf-avatar').src.includes('wuxiaojun-avatar')`),
  badge: await evalv(`document.getElementById('btn-account-badge').textContent`),
  overflow: await evalv(`(() => { const p = document.getElementById('profile'); return [p.scrollHeight, p.clientHeight, p.scrollWidth, p.clientWidth]; })()`),
};
check('已登录标签', logged.stateTag === '已登录' && logged.stateOn, logged.stateTag);
check('服务器 uid 展示', logged.uid === 'A7K2M9QX', logged.uid);
check('登录昵称展示', logged.name === '掠锋使', logged.name);
check('引导区隐藏', logged.guideOff);
check('退出登录可见', logged.logoutOn);
check('头像显示', logged.avatarOn);
check('顶栏角标同步', logged.badge === '掠锋使', logged.badge);
check('登录态零溢出', logged.overflow[0] <= logged.overflow[1] && logged.overflow[2] <= logged.overflow[3], JSON.stringify(logged.overflow));
await shot('_tmp-profile-logged.png');

// 退出登录 → 回游客态
await evalv(`document.getElementById('pf-btn-logout')?.click()`);
await sleep(600);
check('退出回游客态', await evalv(`document.getElementById('pf-state-tag').textContent === '游客' && !document.getElementById('pf-guide').classList.contains('hidden')`));

// ===== 控制台 / 异常 =====
const realErrs = errs.filter((e) => !/\[在线\] 连接失败|net::ERR|favicon/i.test(e));
check('无 JS 异常', exceptions.length === 0, exceptions.slice(0, 3).join(' || '));
check('无控制台错误', realErrs.length === 0, realErrs.slice(0, 3).join(' || '));
if (errs.length) console.log('(环境噪音, 不计失败):', errs.slice(0, 3).join(' || '));

console.log(FAILS.length ? `\n== 失败 ${FAILS.length} 项: ${FAILS.join(' / ')} ==` : '\n== 全部通过 ==');
sock.close(); chrome.kill(); server.close();
process.exit(FAILS.length ? 1 : 0);
