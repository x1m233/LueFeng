// 掠锋 管理后台 Express 后端 API (v1.3 重做) — 复用游戏 server/src/db.ts 的 AuthDb
// 部署: 端口 5566 (同机 124.221.0.97), 共用游戏 users.db
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// 依赖: 优先从 admin 自身 node_modules 解析, 回退到游戏 server/node_modules (线上同机)
const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..', 'server'); // game-主线/server (线上同机)
// 游戏 server 的 require (线上 / 本地 admin 均有 better-sqlite3/express 时用 server 的)
const SERVER_REQUIRE = createRequire(resolve(ROOT, 'package.json'));
let express;
try { express = require('express'); } catch { express = SERVER_REQUIRE('express'); }

// 动态加载游戏 db.ts (支持 tsx 运行) + better-sqlite3 (统计查询用)
let AuthDb;
let SQLite;
try {
  const mod = await import(pathToFileURL(resolve(ROOT, 'src', 'db.ts')).href);
  AuthDb = mod.AuthDb;
  SQLite = SERVER_REQUIRE('better-sqlite3');
} catch (e) {
  console.error('[admin] 加载 db.ts 失败:', e.message);
  process.exit(1);
}

const PORT = Number(process.env.ADMIN_PORT) || 5566;
// 管理员密码: env ADMIN_PASSWORD 或 server/data/admin.pass (与旧版一致, 不进 git)
let adminPassword = process.env.ADMIN_PASSWORD ?? '';
if (!adminPassword) {
  const passFile = join(ROOT, 'data', 'admin.pass');
  if (existsSync(passFile)) adminPassword = readFileSync(passFile, 'utf8').trim();
}
if (!adminPassword) {
  console.error('[admin] 未配置管理员密码 (ADMIN_PASSWORD env 或 data/admin.pass)');
  process.exit(1);
}

// 游戏正式库路径 (可 AUTH_DB_PATH 覆盖)
const DB_PATH = process.env.AUTH_DB_PATH || join(ROOT, 'data', 'users.db');
const db = new AuthDb(DB_PATH);
console.log('[admin] DB:', DB_PATH, '用户:', db.countUsers());

const app = express();
app.use(express.json({ limit: '2mb' }));

// ---- 鉴权 (除 /api/login 外全部要求 session) ----
const SESSION_TTL = 12 * 3600 * 1000;
const sessions = new Map(); // token -> { expires }
function genToken() { return require('node:crypto').randomBytes(24).toString('hex'); }
function requireAuth(req, res, next) {
  const t = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const s = t && sessions.get(t);
  if (!s || s.expires < Date.now()) return res.status(401).json({ error: '未登录' });
  next();
}

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.post('/api/login', (req, res) => {
  const { password } = req.body ?? {};
  if (String(password ?? '') === String(adminPassword)) {
    const t = genToken();
    sessions.set(t, { expires: Date.now() + SESSION_TTL });
    return res.json({ token: t });
  }
  return res.status(401).json({ error: '密码错误' });
});

app.post('/api/logout', requireAuth, (req, res) => {
  const t = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (t) sessions.delete(t);
  res.json({ ok: true });
});

// ---- 用户管理 ----
app.get('/api/users', requireAuth, (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const search = String(req.query.search ?? '').slice(0, 64);
  const { rows, total } = db.listUsers({ search, limit, offset });
  res.json({ rows, total });
});

app.get('/api/users/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const user = db.getUser(id);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const summary = db.getMatchSummary(id);
  const history = db.getMatchHistory(id, 20);
  const achievements = db.listAchievements(id);
  const rating = db.getRating(id);
  const tier = db.tierOf(rating);
  const friends = db.listFriends(id);
  res.json({ user, summary, history, achievements, rating, tier, friends });
});

app.patch('/api/users/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const user = db.getUser(id);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const { banned, nickname } = req.body ?? {};
  if (typeof banned === 'boolean') db.setBanned(id, banned);
  if (typeof nickname === 'string' && nickname.length > 0 && nickname.length <= 24) db.setNickname(id, nickname);
  adminAudit('update_user', { id, banned, nickname });
  res.json({ ok: true });
});

app.delete('/api/users/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (id === 1 && db.getUser(id)?.account === '917813') return res.status(400).json({ error: '不能删除主账号' });
  const r = db.deleteUser(id);
  if (r === 'not_found') return res.status(404).json({ error: '用户不存在' });
  if (r === 'protected') return res.status(400).json({ error: '不能删除自己' });
  adminAudit('delete_user', { id, account: db.getUser(id)?.account });
  res.json({ ok: true });
});

// ---- 管理员重置用户密码 (Q7-5) ----
app.post('/api/users/:id/password', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const user = db.getUser(id);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const { password } = req.body ?? {};
  if (!password || String(password).length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  const { randomBytes, scrypt } = require('node:crypto');
  const salt = randomBytes(16);
  const hash = await new Promise((resolve, reject) =>
    scrypt(String(password), salt.toString('hex'), 64, { N: 16384, r: 8, p: 1 }, (e, h) => e ? reject(e) : resolve(h.toString('hex'))));
  db.setPassword(id, salt.toString('hex'), hash);
  adminAudit('reset_password', { id, account: db.getUser(id)?.account });
  res.json({ ok: true });
});

// ---- 总览统计 ----
app.get('/api/stats', requireAuth, (_req, res) => {
  let totalUsers = 0, registered = 0, matchCount = 0, liveSessions = 0;
  try {
    totalUsers = db.countUsers();
    const ro = new SQLite(DB_PATH, { readonly: true });
    registered = ro.prepare("SELECT COUNT(*) c FROM users WHERE account IS NOT NULL AND account != ''").get().c;
    try { matchCount = ro.prepare('SELECT COUNT(*) c FROM match_history').get().c; } catch { matchCount = 0; }
    try { liveSessions = ro.prepare('SELECT COUNT(*) c FROM sessions').get().c; } catch { liveSessions = 0; }
    ro.close();
  } catch { /* 统计尽力而为 */ }
  res.json({ totalUsers, registered, matchCount, liveSessions });
});

// ---- 特权 uid ----
app.get('/api/privileged', requireAuth, (_req, res) => res.json(db.listPrivilegedUids()));

// ---- 登录日志 (Q7-10): sessions 表 JOIN users, 按登录时间倒序 ----
app.get('/api/logs', requireAuth, (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  try {
    const ro = new SQLite(DB_PATH, { readonly: true });
    const rows = ro.prepare(
      `SELECT s.token, s.user_id, s.created_at, u.nickname, u.account, u.uid
       FROM sessions s JOIN users u ON u.id = s.user_id
       ORDER BY s.created_at DESC LIMIT ?`
    ).all(limit);
    ro.close();
    res.json({ rows });
  } catch { res.json({ rows: [] }); }
});

// ---- 操作审计 (Q7-11): 管理后台自己的记录文件, 不动游戏 DB ----
const AUDIT_LOG = join(__dirname, '..', 'data', 'admin-audit.jsonl');
const adminAudit = (op, detail) => {
  try {
    const { mkdirSync, appendFileSync } = require('node:fs');
    mkdirSync(join(__dirname, '..', 'data'), { recursive: true });
    appendFileSync(AUDIT_LOG, JSON.stringify({ at: Date.now(), op, detail }) + '\n');
  } catch { /* 审计失败不应影响主流程 */ }
};
app.get('/api/audit', requireAuth, (_req, res) => {
  try {
    const { readFileSync } = require('node:fs');
    const lines = readFileSync(AUDIT_LOG, 'utf8').split('\n').filter(Boolean).slice(-100);
    res.json({ rows: lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) });
  } catch { res.json({ rows: [] }); }
});

// ---- 静态托管 React 构建产物 (admin/client 构建后) ----
const clientDist = join(__dirname, '..', 'client', 'dist');
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => res.sendFile(join(clientDist, 'index.html')));
}

app.listen(PORT, () => console.log(`[admin] 管理后台 http://0.0.0.0:${PORT}`));
