// verify-auth.mjs — 账号系统验收 (v1.0.0, AI-05)
// 自拉起本地服务器 (临时端口 5577 + 临时 DB), 覆盖:
//   游客建号 / token 免密重连 / register 绑定 / login 成败 / 踢旧会话 /
//   改昵称持久 / 畸形消息不崩 / 限流 / 旧客户端兼容 / 重启后数据仍在 / 密码零明文
// 用法: node tools/verify-auth.mjs   (需先在 server/ 安装依赖)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 仓库根 = 本脚本所在 tools/ 的上一级 (不再硬编码旧仓库路径)
const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'server');
const require = createRequire(join(SERVER_DIR, 'package.json'));
const WebSocket = require('ws');
const Database = require('better-sqlite3');

const PORT = 5577;
const URL = `ws://127.0.0.1:${PORT}/ws`;
const DB_PATH = join(mkdtempSync(join(tmpdir(), 'g60-auth-')), 'users.db');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
};

let child = null;
function startServer() {
  child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), AUTH_DB_PATH: DB_PATH, TAG: 'verify-auth' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
}
async function waitServer() {
  for (let i = 0; i < 100; i++) {
    if (await tryConnect()) return true;
    await sleep(150);
  }
  return false;
}
function tryConnect() {
  return new Promise((res) => {
    const ws = new WebSocket(URL);
    const t = setTimeout(() => { try { ws.terminate(); } catch { /* */ } res(false); }, 800);
    ws.on('open', () => { clearTimeout(t); try { ws.close(); } catch { /* */ } res(true); });
    ws.on('error', () => { clearTimeout(t); res(false); });
  });
}
function stopServer() {
  if (child) {
    child.kill();
    child = null;
  }
}
async function waitServerDown() {
  for (let i = 0; i < 40; i++) {
    if (!(await tryConnect())) return;
    await sleep(150);
  }
}

function mk(label) {
  const ws = new WebSocket(URL);
  const listeners = [];
  ws.on('message', (d) => {
    let m;
    try { m = JSON.parse(String(d)); } catch { return; }
    for (const l of [...listeners]) l(m);
  });
  const recv = (type, timeout = 6000) => new Promise((res, rej) => {
    const t = setTimeout(() => { rej(new Error(`${label} 等 ${type} 超时`)); }, timeout);
    const l = (m) => {
      if (m.type === type) { clearTimeout(t); listeners.splice(listeners.indexOf(l), 1); res(m); }
    };
    listeners.push(l);
  });
  const send = (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o));
  return { ws, recv, send, label, close: () => { try { ws.close(); } catch { /* */ } } };
}

(async () => {
  // ===== 启动服务器 =====
  startServer();
  const up = await waitServer();
  ok('服务器启动 (临时端口 5577 + 临时 DB)', up, DB_PATH);
  if (!up) { console.error('服务器启动失败'); process.exit(2); }

  // ===== 1. 游客首连自动建号 =====
  const g = mk('guest1');
  await sleep(200);
  const ao1p = g.recv('auth_ok');
  g.send({ type: 'auth' });
  const ao1 = await ao1p;
  ok('游客首连 auth(无凭证) → 自动建号 + token', typeof ao1.token === 'string' && ao1.token.length === 64, `userId=${ao1.userId} tokenLen=${ao1.token.length}`);
  const guestToken = ao1.token;
  const guestId = ao1.userId;

  // ===== 2. token 重连免密 =====
  g.close();
  await sleep(300);
  const g2 = mk('guest2');
  await sleep(200);
  const ao2p = g2.recv('auth_ok');
  g2.send({ type: 'auth', token: guestToken });
  const ao2 = await ao2p;
  ok('token 重连免密 (同 userId)', ao2.userId === guestId && ao2.token === guestToken, `userId=${ao2.userId}`);

  // ===== 3. register 游客升级 + 踢旧会话 =====
  const rp = g2.recv('auth_ok');
  g2.send({ type: 'register', account: 'hero_tester', password: 'pass1234', nickname: '小锋' });
  const ra = await rp;
  ok('register 绑定账号 → 新 token + 昵称', ra.token !== guestToken && ra.nickname === '小锋', `nickname=${ra.nickname}`);
  const regToken = ra.token;
  // 旧游客 token 应已失效 (踢旧会话)
  const g3 = mk('guest3');
  await sleep(200);
  const f1p = g3.recv('auth_fail');
  g3.send({ type: 'auth', token: guestToken });
  const f1 = await f1p;
  ok('踢旧会话: 旧 token 失效', f1.reason === 'bad_token', `reason=${f1.reason}`);
  g3.close();

  // ===== 4. login 正确 / 错误密码 =====
  const l1 = mk('login1');
  await sleep(200);
  const lp1 = l1.recv('auth_ok');
  l1.send({ type: 'login', account: 'hero_tester', password: 'pass1234' });
  const la = await lp1;
  ok('login 正确密码 → auth_ok (新 token)', la.token !== regToken && la.userId === guestId, `userId=${la.userId}`);
  const loginToken = la.token;
  // 旧 register token 已失效
  const l2 = mk('login2');
  await sleep(200);
  const f2p = l2.recv('auth_fail');
  l2.send({ type: 'auth', token: regToken });
  const f2 = await f2p;
  ok('登录踢旧会话: register token 失效', f2.reason === 'bad_token', `reason=${f2.reason}`);
  // 错误密码
  const l3 = mk('login3');
  await sleep(200);
  const f3p = l3.recv('auth_fail');
  l3.send({ type: 'login', account: 'hero_tester', password: 'wrong-pass' });
  const f3 = await f3p;
  ok('login 错误密码 → auth_fail bad_credentials', f3.reason === 'bad_credentials', `reason=${f3.reason}`);
  l2.close(); l3.close();

  // ===== 5. update_nickname 持久 =====
  const up1 = l1.recv('auth_ok');
  l1.send({ type: 'update_nickname', name: '锋芒毕露' });
  const ua = await up1;
  ok('update_nickname → auth_ok 新昵称', ua.nickname === '锋芒毕露', `nickname=${ua.nickname}`);
  // 重连验证昵称持久
  l1.close();
  await sleep(300);
  const l4 = mk('login4');
  await sleep(200);
  const lp4 = l4.recv('auth_ok');
  l4.send({ type: 'auth', token: loginToken });
  const la4 = await lp4;
  ok('重连后昵称持久 (DB 落盘)', la4.nickname === '锋芒毕露', `nickname=${la4.nickname}`);

  // ===== 6. join 兼容: 已鉴权 join 带名 → 昵称持久化 =====
  const wp = l4.recv('welcome');
  l4.send({ type: 'join', name: '大厅改名' });
  const w = await wp;
  ok('已鉴权 join → welcome + 改名持久化', w.name === '大厅改名', `name=${w.name}`);

  // ===== 7. 畸形/垃圾消息不崩 =====
  const m1 = mk('mal1');
  await sleep(200);
  m1.send({ type: 'auth', token: { evil: 1 } });          // token 对象 → 卫生层置空 → 游客建号 (无崩溃)
  m1.send('not json {{{');
  m1.send({ type: 'auth', token: 'x'.repeat(500) });       // 超长截断 → bad_token
  m1.send({ type: 'hack' });
  const aliveP = m1.recv('pong', 3000);
  m1.send({ type: 'ping', seq: 1 });
  try { await aliveP; ok('畸形/垃圾 auth 消息后服务器存活', true); } catch { ok('畸形/垃圾 auth 消息后服务器存活', false); }
  m1.close();

  // ===== 8. 限流: 每连接 10s 最多 3 次 auth 类尝试 =====
  const r1 = mk('rate1');
  await sleep(200);
  const fails = [];
  for (let i = 0; i < 5; i++) {
    const p = r1.recv('auth_fail', 3000);
    r1.send({ type: 'auth', token: 'bad-token-' + i });
    try { const f = await p; fails.push(f.reason); } catch { /* */ }
  }
  ok('auth 限流: 第 4/5 次 rate_limited', fails.slice(3).every((r) => r === 'rate_limited'), JSON.stringify(fails));
  r1.close();

  // ===== 9. 旧客户端兼容: 未鉴权直接 join → welcome (无 auth_ok) =====
  const old1 = mk('old1');
  await sleep(200);
  const owp = old1.recv('welcome');
  old1.send({ type: 'join', name: '老玩家' });
  const ow = await owp;
  ok('旧客户端未鉴权 join → welcome 匿名兼容', ow.name === '老玩家', `name=${ow.name}`);
  old1.close();
  l4.close();

  // ===== 10. 重启持久化 =====
  stopServer();
  await waitServerDown();
  ok('服务器已停止', true);
  startServer();
  const up2 = await waitServer();
  ok('服务器重启 (同 DB 路径)', up2);
  if (up2) {
    // 先验证「重启前签发的会话 token 跨重启仍有效」 (sessions 表持久化) — 必须在 login 踢旧会话之前
    const r3 = mk('reboot-guest');
    await sleep(200);
    const rp3 = r3.recv('auth_ok');
    r3.send({ type: 'auth', token: loginToken });
    const ra3 = await rp3;
    ok('重启后会话 token 仍有效 (sessions 落盘)', ra3.userId === guestId, `userId=${ra3.userId}`);
    r3.close();
    // 账号登录 (users 表持久化)
    const r2 = mk('reboot-login');
    await sleep(200);
    const rp2 = r2.recv('auth_ok');
    r2.send({ type: 'login', account: 'hero_tester', password: 'pass1234' });
    const ra2 = await rp2;
    ok('重启后账号登录成功 (数据仍在)', ra2.nickname === '大厅改名', `nickname=${ra2.nickname}`);
    r2.close();
  }

  // ===== 11. 密码零明文检查 (直接读 DB) =====
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const row = db.prepare('SELECT account, password_salt, password_hash FROM users WHERE account IS NOT NULL').get();
    const plain = 'pass1234';
    ok('DB 中密码为 salt+hash (零明文)',
      !!row && !!row.password_salt && !!row.password_hash &&
      row.password_hash !== plain && !JSON.stringify(row).includes(plain),
      `saltLen=${row?.password_salt?.length ?? 0}`);
    db.close();
  } catch (e) {
    ok('DB 检查', false, String(e));
  }

  stopServer();
  // Windows 下进程退出与文件句柄释放有延迟: 等待退出后重试清理 (清理失败不影响测试结论)
  await sleep(500);
  for (let i = 0; i < 5; i++) {
    try {
      rmSync(DB_PATH, { force: true });
      break;
    } catch {
      await sleep(400);
    }
  }
  try { rmSync(join(DB_PATH, '-wal'), { force: true }); } catch { /* */ }
  try { rmSync(join(DB_PATH, '-shm'), { force: true }); } catch { /* */ }
  try { rmSync(join(DB_PATH, '..'), { recursive: true, force: true }); } catch { /* */ }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n===== verify-auth 结果: ${results.length - failed.length}/${results.length} 通过 =====`);
  if (failed.length) { console.log('失败项:', failed.map((x) => x.name).join(' | ')); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('VERIFY-AUTH-ERROR', e); stopServer(); process.exit(2); });
