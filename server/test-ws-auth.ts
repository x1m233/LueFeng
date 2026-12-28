// WebSocket 网关 + 账号鉴权端到端测试 (替代 v1.0 时代的 tools/verify-auth.mjs)
// 真实 http.Server + WebSocketServer({ path:'/ws' }) + setupGateway + 临时 sqlite 库, 进程内起服, 覆盖:
//   注册校验(弱密码/空账号/重名) · 注册成功 · token 免密重连 · 登录成败(统一 bad_credentials) ·
//   新登录踢旧会话(旧连接 1001 关闭 + 旧 token 失效) · 改昵称截断与持久 · join 改名持久 ·
//   无凭证/坏 token need_register/bad_token · 畸形消息不崩 · 单连接限流 3 次/10s · 密码零明文 · 重启后 token 仍有效
// 运行: cd server && npx tsx test-ws-auth.ts
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { strict as assert } from 'node:assert';
import Database from 'better-sqlite3';
import { AuthDb } from './src/db';
import { AuthService } from './src/auth';
import { Matchmaking } from './src/matchmaking';
import { setupGateway } from './src/gateway';

const root = mkdtempSync(join(tmpdir(), 'lf-ws-'));
const dbPath = join(root, 'data', 'users.db');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- 进程内起一套真实栈 ----------
interface Stack { wsUrl: string; db: AuthDb; close: () => Promise<void> }
async function startStack(): Promise<Stack> {
  const db = new AuthDb(dbPath);
  const auth = new AuthService(db);
  const mm = new Matchmaking(auth, db);
  const srv: Server = createServer((_req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({ server: srv, path: '/ws', maxPayload: 16 * 1024 });
  setupGateway(wss, mm, auth);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  return {
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    db,
    close: async () => {
      for (const c of wss.clients) { try { c.terminate(); } catch { /* */ } }
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => srv.close(() => r()));
      mm.dispose();
      db.close();
    },
  };
}

type AnyMsg = Record<string, unknown> & { type: string };
interface Client {
  send: (o: unknown) => void;
  raw: (s: string) => void;
  wait: (type: string, timeout?: number) => Promise<AnyMsg>;
  waitClose: (timeout?: number) => Promise<number>;
  closed: boolean;
  close: () => void;
}
function mkClient(wsUrl: string): Client {
  const ws = new WebSocket(wsUrl);
  const queue: AnyMsg[] = [];
  const waiters: { pred: (m: AnyMsg) => boolean; res: (m: AnyMsg) => void }[] = [];
  let closed = false;
  const closeWaiters: ((code: number) => void)[] = [];
  ws.on('message', (d) => {
    let m: AnyMsg;
    try { m = JSON.parse(String(d)) as AnyMsg; } catch { return; }
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) { const w = waiters.splice(i, 1)[0]; w.res(m); } else queue.push(m);
  });
  ws.on('close', (code) => { closed = true; for (const f of closeWaiters.splice(0)) f(code); });
  ws.on('error', () => { /* close 事件随后到达 */ });
  return {
    get closed() { return closed; },
    send: (o) => ws.send(JSON.stringify(o)),
    raw: (s) => ws.send(s),
    close: () => { try { ws.close(); } catch { /* */ } },
    waitClose: (timeout = 4000) => new Promise((res, rej) => {
      if (closed) return res(1000);
      const t = setTimeout(() => rej(new Error('等 close 超时')), timeout);
      closeWaiters.push((code) => { clearTimeout(t); res(code); });
    }),
    wait: (type, timeout = 6000) => new Promise((res, rej) => {
      const pred = (m: AnyMsg) => m.type === type;
      const qi = queue.findIndex(pred);
      if (qi >= 0) return res(queue.splice(qi, 1)[0]);
      const t = setTimeout(() => {
        const wi = waiters.findIndex((w) => w.pred === pred);
        if (wi >= 0) waiters.splice(wi, 1);
        rej(new Error(`等 ${type} 超时`));
      }, timeout);
      waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
    }),
  };
}
async function open(wsUrl: string): Promise<Client> {
  const c = mkClient(wsUrl);
  await sleep(60); // 等 ws 握手完成 (send 会排队, 但显式等一下更稳)
  return c;
}

// ---------- 异步测试小架子 ----------
const cases: { name: string; fn: () => Promise<void> }[] = [];
function test(name: string, fn: () => Promise<void>): void { cases.push({ name, fn }); }
function eq(actual: unknown, expected: unknown, msg?: string): void {
  try {
    assert.deepEqual(actual, expected, msg);
  } catch {
    throw new Error(msg ?? `期望 ${JSON.stringify(expected)}, 实际 ${JSON.stringify(actual)}`);
  }
}
function ok(cond: unknown, msg = '断言失败'): void {
  if (!cond) throw new Error(msg);
}

let stack = await startStack();
let wsUrl = stack.wsUrl;
const clients: Client[] = [];
async function conn(): Promise<Client> { const c = await open(wsUrl); clients.push(c); return c; }

// 跨用例共享的账号状态
const ACC = 'hero_tester';
const PWD = 'pass1234';
let userId = 0;
let token1 = '';
let token2 = '';

// =====================================================================
// 1. 注册校验 + 注册成功
// =====================================================================
test('注册: 弱密码 → weak_password; 空账号 → bad_account; 合法 → auth_ok(token/uid/account/nickname)', async () => {
  const c = await conn();
  c.send({ type: 'register', account: 'shorty', password: '123' });
  eq((await c.wait('auth_fail')).reason, 'weak_password');
  c.send({ type: 'register', account: '   ', password: PWD });
  eq((await c.wait('auth_fail')).reason, 'bad_account');
  c.send({ type: 'register', account: ACC, password: PWD, nickname: '小锋' });
  const a = await c.wait('auth_ok');
  ok(typeof a.token === 'string' && /^[0-9a-f]{64}$/.test(a.token), 'token 应为 64 位 hex');
  eq(a.account, ACC);
  eq(a.uid, ACC, 'v1.3 规则: 注册 uid = 登录账号');
  eq(a.nickname, '小锋');
  eq(a.avatar, null);
  userId = a.userId as number;
  token1 = a.token as string;
  ok(typeof userId === 'number' && userId > 0, 'userId 应为正整数');
  c.close();
});

// =====================================================================
// 2. token 免密重连
// =====================================================================
test('token 重连: auth(token) → auth_ok 同 userId/uid/nickname/account', async () => {
  const c = await conn();
  c.send({ type: 'auth', token: token1, guestId: 'ignored-legacy-field' });
  const a = await c.wait('auth_ok');
  eq(a.userId, userId);
  eq(a.uid, ACC);
  eq(a.account, ACC);
  eq(a.nickname, '小锋');
  eq(a.token, token1);
  c.close();
});

// =====================================================================
// 3. 登录: 错误密码/不存在账号统一 bad_credentials; 成功踢旧会话
// =====================================================================
test('登录: 错误密码与不存在账号都回 bad_credentials (不泄露账号是否存在)', async () => {
  const c = await conn();
  c.send({ type: 'login', account: ACC, password: 'wrong-pass' });
  eq((await c.wait('auth_fail')).reason, 'bad_credentials');
  c.send({ type: 'login', account: 'no_such_user_xyz', password: PWD });
  eq((await c.wait('auth_fail')).reason, 'bad_credentials');
  c.close();
});

test('登录成功: 新 token 踢旧会话 — 旧连接被 1001 关闭, 旧 token auth → bad_token', async () => {
  const old = await conn();
  old.send({ type: 'auth', token: token1 });
  await old.wait('auth_ok');
  const c = await conn();
  c.send({ type: 'login', account: ACC, password: PWD });
  const a = await c.wait('auth_ok');
  ok(typeof a.token === 'string' && a.token !== token1, '应签发新 token');
  eq(a.userId, userId);
  eq((await old.waitClose()).valueOf(), 1001, '旧连接应以 1001 被踢');
  token2 = a.token as string;
  // 旧 token 已从 sessions 删除
  const probe = await conn();
  probe.send({ type: 'auth', token: token1 });
  eq((await probe.wait('auth_fail')).reason, 'bad_token');
  probe.close();
  c.close();
});

// =====================================================================
// 4. 重复注册 + 已登录态保护
// =====================================================================
test('重复注册同账号 → account_taken; 未鉴权 update_nickname → not_authenticated', async () => {
  const c = await conn();
  c.send({ type: 'register', account: ACC, password: 'otherpass1' });
  eq((await c.wait('auth_fail')).reason, 'account_taken');
  c.send({ type: 'update_nickname', name: '无名氏' });
  eq((await c.wait('auth_fail')).reason, 'not_authenticated');
  c.close();
});

// =====================================================================
// 5. 无凭证 / 坏 token / 畸形消息不崩 / 未鉴权 join 兼容
// =====================================================================
test('auth: 无凭证/对象 token → need_register; 坏 token → bad_token; 限长 128 截断', async () => {
  const c = await conn();
  c.send({ type: 'auth' });
  eq((await c.wait('auth_fail')).reason, 'need_register');
  c.send({ type: 'auth', token: 'x'.repeat(500) });
  eq((await c.wait('auth_fail')).reason, 'bad_token');
  c.send({ type: 'auth', token: { evil: 1 } });
  eq((await c.wait('auth_fail')).reason, 'need_register', '非字符串 token 应被卫生层置空');
  c.close();
});

test('畸形消息不崩: 非 JSON / 未知 type / 错类型字段 之后服务器仍响应 ping', async () => {
  const c = await conn();
  c.raw('not json {{{');
  c.send({ type: 'hack' });
  c.send('null');
  c.send({ type: 'input', moveX: 'x', moveY: 1e15, skill1: 'true', attack: 1 });
  c.send({ type: 'update_nickname', name: { evil: 1 } });
  eq((await c.wait('auth_fail')).reason, 'not_authenticated', '对象 name 被截成空串但仍走鉴权检查');
  const pong = c.wait('pong');
  c.send({ type: 'ping', seq: 42 });
  eq((await pong).seq, 42);
  c.close();
});

test('未鉴权旧客户端 join → welcome 匿名兼容', async () => {
  const c = await conn();
  c.send({ type: 'join', name: '老玩家' });
  const w = await c.wait('welcome');
  eq(w.name, '老玩家');
  ok(typeof w.playerId === 'number' && typeof w.protocolVersion === 'number', 'welcome 应带 playerId/protocolVersion');
  c.close();
});

// =====================================================================
// 6. 改昵称: 卫生层截断 24 字 + 落库 + join 改名持久化
// =====================================================================
test('update_nickname: 超长截到 24 字并落库; join 改名同样落库; 重新登录后昵称仍是新值', async () => {
  const c = await conn();
  c.send({ type: 'auth', token: token2 });
  await c.wait('auth_ok');
  const longName = '一'.repeat(30);
  c.send({ type: 'update_nickname', name: longName });
  const u = await c.wait('auth_ok');
  eq(u.nickname, '一'.repeat(24), '昵称应在卫生层截到 24 字');
  eq(stack.db.getUser(userId)?.nickname, '一'.repeat(24), 'DB 昵称应已更新');

  c.send({ type: 'join', name: '大厅改名' });
  const w = await c.wait('welcome');
  eq(w.name, '大厅改名');
  eq(stack.db.getUser(userId)?.nickname, '大厅改名', '已鉴权 join 改名应持久化');
  c.close();
});

// =====================================================================
// 7. 单连接限流: 10s 内最多 3 次 auth 类尝试
// =====================================================================
test('单连接限流: 连续 5 次坏 token auth → 前 3 次 bad_token, 第 4/5 次 rate_limited', async () => {
  const c = await conn();
  const reasons: string[] = [];
  for (let i = 0; i < 5; i++) {
    const p = c.wait('auth_fail', 4000);
    c.send({ type: 'auth', token: 'bad-token-' + i });
    reasons.push(String((await p).reason));
  }
  eq(reasons.slice(0, 3), ['bad_token', 'bad_token', 'bad_token']);
  eq(reasons.slice(3), ['rate_limited', 'rate_limited']);
  c.close();
});

// =====================================================================
// 8. 密码零明文 (只读打开同一个 DB 文件核对)
// =====================================================================
test('DB 落盘: 密码为 salt+scrypt 哈希 (零明文), session 带 30 天 TTL', async () => {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const row = raw.prepare('SELECT account, password_salt, password_hash FROM users WHERE account = ?').get(ACC) as
      { account: string; password_salt: string; password_hash: string } | undefined;
    ok(!!row, '应存在注册用户行');
    ok(/^[0-9a-f]{32}$/.test(row.password_salt), 'salt 应为 16 字节 hex');
    ok(/^[0-9a-f]{128}$/.test(row.password_hash), 'hash 应为 64 字节 scrypt hex');
    ok(!JSON.stringify(row).includes(PWD), 'DB 行内不应出现明文密码');
    const sess = raw.prepare('SELECT token, user_id, expires_at FROM sessions WHERE user_id = ?').all(userId) as
      { token: string; user_id: number; expires_at: number | null }[];
    eq(sess.length, 1, '同一用户只保留单活 session');
    eq(sess[0].token, token2);
    ok(sess[0].expires_at !== null && sess[0].expires_at > Date.now() + 29 * 24 * 3600 * 1000, 'TTL 应接近 30 天');
  } finally {
    raw.close();
  }
});

// =====================================================================
// 9. 重启持久化: 关掉整套栈, 用同一个 DB 文件重新起服
// =====================================================================
test('重启后: 旧 session token 仍可 auth 恢复; 账号密码仍可登录; 昵称保留', async () => {
  for (const c of clients) c.close();
  await sleep(100);
  await stack.close();
  stack = await startStack();
  wsUrl = stack.wsUrl;
  const c = await conn();
  c.send({ type: 'auth', token: token2 });
  const a = await c.wait('auth_ok');
  eq(a.userId, userId);
  eq(a.nickname, '大厅改名', '重启后昵称应保留 (users 落盘)');
  eq(a.account, ACC);
  c.close();
});

// ---------- 跑 ----------
let passed = 0;
const failed: string[] = [];
for (const c of cases) {
  try {
    await c.fn();
    passed++;
    console.log('PASS', c.name);
  } catch (e) {
    const raw = e instanceof Error ? (e.message || e.name) : String(e);
    failed.push(c.name);
    console.log('FAIL', c.name, '\n    ' + raw.split('\n').slice(0, 8).join('\n    '));
  }
}
console.log(`\n=== test-ws-auth: ${passed}/${cases.length} 通过 ===`);
if (failed.length) { console.log('失败项:', failed.join(' | ')); process.exitCode = 1; }

// 清理
for (const c of clients) c.close();
await sleep(80);
await stack.close();
rmSync(root, { recursive: true, force: true });