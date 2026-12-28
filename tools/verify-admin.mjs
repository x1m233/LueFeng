// uid 系统 + 管理后台冒烟 (v1.1.0, 集成者): 自拉起临时服 5558/5567, 全流程回归 (本地起服 5558 + 临时 DB + 管理端口 5567)
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

// 仓库根 = 本脚本所在 tools/ 的上一级 (不再硬编码旧仓库路径)
const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'server');
const TMP = process.env.TEMP + '\\g60-admin-smoke-' + Date.now();
mkdirSync(TMP, { recursive: true });
process.env.AUTH_DB_PATH = join(TMP, 'users.db');
process.env.ADMIN_PASSWORD = 'SmokePass2026';
process.env.ADMIN_PORT = '5567';
process.env.PORT = '5558';
process.env.TAG = '冒烟服';

const node = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/index.ts'], { cwd: SERVER, env: process.env, stdio: 'ignore' });
const results = [];
const ok = (name, cond) => { results.push({ name, pass: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + name); };

async function http(method, path, body, cookie) {
  const hasBody = method === 'POST' || method === 'PATCH' || method === 'DELETE';
  const res = await fetch('http://127.0.0.1:5567' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: hasBody && body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') ?? '' };
}
const WebSocket = globalThis.WebSocket; // Node 24 内置
function wsOp(msgs, timeout = 6000) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:5558/ws');
    const recv = [];
    const t = setTimeout(() => { try { ws.close(); } catch {} resolve(recv); }, timeout);
    ws.addEventListener('open', () => msgs.forEach((m) => ws.send(JSON.stringify(m))));
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      recv.push(m);
      if (recv.some((x) => x.type === 'auth_ok') && recv.some((x) => x.type === 'welcome')) { clearTimeout(t); try { ws.close(); } catch {} resolve(recv); }
    });
    ws.addEventListener('error', () => { clearTimeout(t); resolve(recv); });
  });
}

try {
  await sleep(3500);
  const r1 = await wsOp([{ type: 'auth', guestId: 'smoke-guest-1' }]);
  const a1 = r1.find((m) => m.type === 'auth_ok');
  ok('游客 auth_ok 无 uid', !!a1 && a1.uid === null);
  ok('游客 auth_ok account=null(未登录)', !!a1 && a1.account === null);
  const r2 = await wsOp([{ type: 'auth', guestId: 'smoke-guest-1' }, { type: 'register', account: 'smoke1', password: 'pass1234', nickname: '冒烟甲' }]);
  const a2 = r2.filter((m) => m.type === 'auth_ok').at(-1); // 注册成功后的 auth_ok
  ok('注册后 auth_ok 带 8 位随机 uid', !!a2 && typeof a2.uid === 'string' && a2.uid.length === 8);
  ok('注册后 auth_ok account 有值(已登录)', !!a2 && a2.account === 'smoke1');
  const uid1 = a2?.uid;
  // 头像上传 (POST /api/avatar) + 静态访问 + auth_ok 下发 — 须在 uid 登录(踢旧会话)之前
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const up = await fetch('http://127.0.0.1:5558/api/avatar', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: a2.token, data: tinyPng, ext: 'png' }),
  });
  const upj = await up.json().catch(() => ({}));
  ok('头像上传', up.status === 200 && upj.ok === true && typeof upj.avatar === 'string');
  const avGet = await fetch('http://127.0.0.1:5558/' + upj.avatar);
  ok('头像静态访问', avGet.status === 200);
  const r6 = await wsOp([{ type: 'auth', guestId: 'smoke-guest-1' }]);
  const a6 = r6.filter((m) => m.type === 'auth_ok').at(-1);
  ok('auth_ok 带 avatar', !!a6 && a6.avatar === upj.avatar);
  // 未登录上传被拒
  const upBad = await fetch('http://127.0.0.1:5558/api/avatar', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'bad-token', data: tinyPng, ext: 'png' }),
  });
  ok('未登录上传被拒 401', upBad.status === 401);
  const r3 = await wsOp([{ type: 'auth', guestId: 'smoke-guest-2' }, { type: 'login', account: uid1, password: 'pass1234' }]);
  const a3 = r3.filter((m) => m.type === 'auth_ok').at(-1); // login 成功后的 auth_ok
  ok('uid 登录成功', !!a3 && a3.uid === uid1);
  const bad = await http('POST', '/api/login', { password: 'wrong' });
  ok('后台错误密码 401', bad.status === 401);
  const lg = await http('POST', '/api/login', { password: 'SmokePass2026' });
  ok('后台正确密码登录', lg.status === 200 && !!lg.setCookie);
  const ck = 'admin_session=' + /admin_session=([^;]+)/.exec(lg.setCookie)?.[1];
  const pu = await http('POST', '/api/privileged', { uid: 'T3ST1A2B', note: '冒烟特权' }, ck);
  ok('添加特权 uid', pu.status === 200);
  const r4 = await wsOp([{ type: 'auth', guestId: 'smoke-guest-3' }, { type: 'register', account: 'smoke2', password: 'pass1234', nickname: '冒烟乙' }]);
  const a4 = r4.filter((m) => m.type === 'auth_ok').at(-1);
  ok('特权名单 FIFO 优先分配', !!a4 && a4.uid === 'T3ST1A2B');
  const ul = await http('GET', '/api/users?search=smoke', undefined, ck);
  ok('用户列表搜索(无密码字段)', ul.status === 200 && Array.isArray(ul.data.rows) && ul.data.rows.length >= 2 && ul.data.rows.every((x) => !('passwordSalt' in x)));
  const pl = await http('GET', '/api/privileged', undefined, ck);
  ok('特权列表 used 标记', pl.status === 200 && pl.data.rows.some((x) => x.uid === 'T3ST1A2B' && x.used === true));
  const st = await http('GET', '/api/status', undefined, ck);
  ok('运维状态(版本/用户数)', st.status === 200 && st.data.dbUsers >= 3 && typeof st.data.version === 'string');
  const target = ul.data.rows.find((x) => x.account === 'smoke1');
  const ban = await http('PATCH', '/api/users/' + target.id, { banned: true }, ck);
  ok('封禁用户', ban.status === 200);
  const r5 = await wsOp([{ type: 'auth', guestId: 'smoke-guest-4' }, { type: 'login', account: 'smoke1', password: 'pass1234' }]);
  ok('封禁后登录被拒 banned', r5.some((m) => m.type === 'auth_fail' && m.reason === 'banned'));
  // 自定义 uid (管理后台): 修改 / 冲突 / 超长
  const t2 = ul.data.rows.find((x) => x.account === 'smoke2');
  const uidSet = await http('PATCH', '/api/users/' + t2.id, { uid: 'MYUID88' }, ck);
  ok('自定义 uid', uidSet.status === 200);
  const uidClash = await http('PATCH', '/api/users/' + target.id, { uid: 'MYUID88' }, ck);
  ok('uid 冲突 409', uidClash.status === 409);
  const uidBad = await http('PATCH', '/api/users/' + target.id, { uid: 'TOOLONGUID1234567' }, ck);
  ok('uid 超长拒绝 400', uidBad.status === 400);
  // 删除用户档案: 删除后 token 失效
  const del = await http('DELETE', '/api/users/' + t2.id, undefined, ck);
  ok('删除用户', del.status === 200);
  const r8 = await wsOp([{ type: 'auth', token: a4.token }]);
  ok('删除后旧 token 失效', r8.some((m) => m.type === 'auth_fail' && m.reason === 'bad_token'));
  // 账号=uid 合并: 注册不传账号 → 系统生成合并 ID (account=uid 同值) + 用合并 ID 登录
  const r9 = await wsOp([{ type: 'auth', guestId: 'smoke-merge-1' }, { type: 'register', password: 'pass1234', nickname: '合并玩家' }]);
  const a9 = r9.filter((m) => m.type === 'auth_ok').at(-1);
  ok('注册无账号→系统生成合并ID', !!a9 && typeof a9.uid === 'string' && a9.uid.length >= 5 && a9.account === a9.uid);
  const r10 = await wsOp([{ type: 'auth', guestId: 'smoke-merge-2' }, { type: 'login', account: a9.uid, password: 'pass1234' }]);
  const a10 = r10.filter((m) => m.type === 'auth_ok').at(-1);
  ok('合并 ID 登录', !!a10 && a10.account === a9.account && a10.uid === a9.uid);
  // 同一身份重复注册 → already_bound (客户端退出登录会重置 guestId 换新身份)
  const r12 = await wsOp([{ type: 'auth', guestId: 'smoke-merge-1' }, { type: 'register', password: 'pass1234' }]);
  ok('重复注册 already_bound', r12.some((m) => m.type === 'auth_fail' && m.reason === 'already_bound'));
  // 重置密码 (管理后台): 旧密码失效 → 新密码可登录 → 旧 token 被踢
  const rp1 = await wsOp([{ type: 'auth', guestId: 'smoke-rp-1' }, { type: 'register', password: 'oldpass1' }]);
  const rpA = rp1.filter((m) => m.type === 'auth_ok').at(-1);
  const rpList = await http('GET', '/api/users?search=' + encodeURIComponent(rpA.account), undefined, ck);
  const rpUser = rpList.data.rows[0];
  const rpSet = await http('PATCH', '/api/users/' + rpUser.id, { password: 'newpass9' }, ck);
  ok('管理员重置密码', rpSet.status === 200);
  const rpOld = await wsOp([{ type: 'auth', guestId: 'smoke-rp-2' }, { type: 'login', account: rpA.account, password: 'oldpass1' }]);
  ok('旧密码失效 bad_credentials', rpOld.some((m) => m.type === 'auth_fail' && m.reason === 'bad_credentials'));
  const rpNew = await wsOp([{ type: 'auth', guestId: 'smoke-rp-3' }, { type: 'login', account: rpA.account, password: 'newpass9' }]);
  const rpNewAuth = rpNew.filter((m) => m.type === 'auth_ok').at(-1);
  ok('新密码登录成功', !!rpNewAuth && rpNewAuth.account === rpA.account);
  const rpTok = await wsOp([{ type: 'auth', token: rpA.token }]);
  ok('重置后旧 token 失效', rpTok.some((m) => m.type === 'auth_fail' && m.reason === 'bad_token'));
  // token 过期 (v1.2.1): 签发后把 expires_at 改旧 → 重连 bad_token; 活跃 token 续期后仍有效
  const exp1 = await wsOp([{ type: 'auth', guestId: 'smoke-exp-1' }, { type: 'register', password: 'pass1234' }]);
  const expAuth = exp1.filter((m) => m.type === 'auth_ok').at(-1);
  const Database = (await import(pathToFileURL(join(SERVER, 'node_modules/better-sqlite3/lib/index.js')).href)).default;
  const dbb = new Database(process.env.AUTH_DB_PATH);
  dbb.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(Date.now() - 1000, expAuth.token);
  dbb.close();
  const expOld = await wsOp([{ type: 'auth', token: expAuth.token }]);
  ok('过期 token 被拒 bad_token', expOld.some((m) => m.type === 'auth_fail' && m.reason === 'bad_token'));
  const exp2 = await wsOp([{ type: 'auth', guestId: 'smoke-exp-1' }]);
  const expAuth2 = exp2.filter((m) => m.type === 'auth_ok').at(-1);
  ok('过期 token 重登后新 token 有效', !!expAuth2 && expAuth2.token !== expAuth.token);
} finally {
  try { node.kill(); } catch {}
  await sleep(600);
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
}

const fails = results.filter((r) => !r.pass);
console.log('===== uid+管理后台冒烟: ' + (results.length - fails.length) + '/' + results.length + ' 通过 =====');
process.exit(fails.length ? 1 : 0);
