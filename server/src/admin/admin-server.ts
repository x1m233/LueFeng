// 管理员后台服务 (v1.1.0, 集成者直做)
// 独立端口 (ADMIN_PORT, 默认 5566) + 管理员密码 session — 只对持有密码者开放
// 功能: 用户管理 (列表/改昵称/封禁) + 特权 uid 名单管理 + 运维 (状态/重启)
// 安全: 除 /api/login 外全部要求 session; 密码来源 ADMIN_PASSWORD env 或 server/data/admin.pass
// 铁律: 密码/用户数据不入日志; API 响应剥除密码字段
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, statSync, existsSync, unlinkSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { AuthDb } from '../db';
import { hashPassword } from '../auth';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png' };

export interface AdminServerOpts {
  db: AuthDb;
  /** 管理员密码 (来自 env 或 data/admin.pass) */
  adminPassword: string;
  /** 游戏服端口 (状态展示用) */
  gamePort: number;
}

interface AdminSession {
  expires: number;
}

const sessions = new Map<string, AdminSession>();
const SESSION_TTL = 12 * 3600 * 1000; // 12 小时
const MAX_SESSIONS = 32;

/** 从 cookie 头取 session token */
function getSessionToken(req: IncomingMessage): string | null {
  const raw = req.headers.cookie ?? '';
  const m = /admin_session=([A-Za-z0-9]+)/.exec(raw);
  return m ? m[1] : null;
}
function authed(req: IncomingMessage): boolean {
  const t = getSessionToken(req);
  if (!t) return false;
  const s = sessions.get(t);
  if (!s) return false;
  if (Date.now() > s.expires) { sessions.delete(t); return false; }
  return true;
}

function json(res: ServerResponse, code: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}
function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c; if (raw.length > 64 * 1024) { raw = raw.slice(0, 64 * 1024); } });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}') as Record<string, unknown>); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

export function startAdminServer(opts: AdminServerOpts): void {
  const { db, adminPassword, gamePort } = opts;
  const ADMIN_PORT = Number(process.env.ADMIN_PORT) || 5566;

  const srv = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    try {
      // ===== API =====
      if (path.startsWith('/api/')) {
        // 登录 (唯一免鉴权接口)
        if (path === '/api/login' && req.method === 'POST') {
          const body = await readBody(req);
          if (typeof body.password === 'string' && body.password === adminPassword) {
            const token = randomBytes(24).toString('hex');
            sessions.set(token, { expires: Date.now() + SESSION_TTL });
            if (sessions.size > MAX_SESSIONS) {
              const oldest = sessions.keys().next().value;
              if (oldest) sessions.delete(oldest);
            }
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Set-Cookie': `admin_session=${token}; HttpOnly; Path=/; Max-Age=${SESSION_TTL / 1000}`,
            });
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          return json(res, 401, { error: '密码错误' });
        }
        // 退出登录
        if (path === '/api/logout' && req.method === 'POST') {
          const t = getSessionToken(req);
          if (t) sessions.delete(t);
          res.writeHead(200, { 'Set-Cookie': 'admin_session=; HttpOnly; Path=/; Max-Age=0' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        // 其余 API 全部要求登录
        if (!authed(req)) return json(res, 401, { error: '未登录' });

        // 用户列表
        if (path === '/api/users' && req.method === 'GET') {
          const search = typeof url.searchParams.get('search') === 'string' ? (url.searchParams.get('search') ?? '').trim().slice(0, 64) : undefined;
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 20, 1), 100);
          const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
          const { rows, total } = db.listUsers({ search: search || undefined, limit, offset });
          // 剥除密码字段
          const safe = rows.map((r) => ({ id: r.id, guestId: r.guestId, account: r.account, uid: r.uid, banned: r.banned, nickname: r.nickname, createdAt: r.createdAt, lastLoginAt: r.lastLoginAt }));
          return json(res, 200, { rows: safe, total });
        }
        // 改昵称/封禁/自定义 uid
        const userMatch = /^\/api\/users\/(\d+)$/.exec(path);
        if (userMatch && req.method === 'PATCH') {
          const id = Number(userMatch[1]);
          const body = await readBody(req);
          if (typeof body.nickname === 'string') db.setNickname(id, body.nickname.slice(0, 24));
          if (typeof body.banned === 'boolean') db.setBanned(id, body.banned);
          if (typeof body.uid === 'string') {
            const uid = body.uid.toUpperCase().trim();
            if (!/^[A-Z0-9]{5,16}$/.test(uid)) return json(res, 400, { error: 'uid 须为 5-16 位字母数字' });
            const clash = db.findByUid(uid);
            if (clash && clash.id !== id) return json(res, 409, { error: '该 uid 已被其他玩家使用' });
            db.setUid(id, uid);
          }
          // 重置密码 (管理员设新密码): 哈希写入 + 踢全部旧会话 (原密码不可查看, 哈希单向)
          if (typeof body.password === 'string') {
            const pw = body.password;
            if (pw.length < 6 || pw.length > 32) return json(res, 400, { error: '密码须为 6-32 位' });
            const salt = randomBytes(16);
            const hash = await hashPassword(pw, salt);
            db.setPassword(id, salt.toString('hex'), hash);
            db.deleteUserSessions(id);
          }
          return json(res, 200, { ok: true });
        }
        // 删除用户档案 (含会话与头像文件)
        if (userMatch && req.method === 'DELETE') {
          const id = Number(userMatch[1]);
          const avatar = db.deleteUser(id);
          if (avatar?.startsWith('avatars/')) {
            try {
              const AVATAR_DIR = join(process.cwd(), 'data', 'avatars');
              const f = join(AVATAR_DIR, avatar.slice('avatars/'.length));
              if (existsSync(f)) unlinkSync(f);
            } catch { /* 头像文件清理失败不阻塞 */ }
          }
          return json(res, 200, { ok: true });
        }
        // 特权 uid 名单
        if (path === '/api/privileged' && req.method === 'GET') {
          const list = db.listPrivilegedUids();
          return json(res, 200, { rows: list });
        }
        if (path === '/api/privileged' && req.method === 'POST') {
          const body = await readBody(req);
          const uid = typeof body.uid === 'string' ? body.uid.toUpperCase().trim() : '';
          const note = typeof body.note === 'string' ? body.note.slice(0, 64) : '';
          if (!/^[A-Z0-9]{5,16}$/.test(uid)) return json(res, 400, { error: 'uid 须为 5-16 位字母数字' });
          return json(res, db.addPrivilegedUid(uid, note) ? 200 : 409, { ok: true, error: '已存在' });
        }
        const priMatch = /^\/api\/privileged\/([A-Za-z0-9]+)$/.exec(path);
        if (priMatch && req.method === 'DELETE') {
          db.removePrivilegedUid(priMatch[1]);
          return json(res, 200, { ok: true });
        }
        // 运维状态
        if (path === '/api/status' && req.method === 'GET') {
          // 版本: 向上 3 级探测 dist/version.json (部署扁平/嵌套结构)
          let version = 'unknown';
          try {
            let base = process.cwd();
            for (let i = 0; i < 3 && version === 'unknown'; i++) {
              const vp = join(base, 'dist', 'version.json');
              if (existsSync(vp)) version = (JSON.parse(readFileSync(vp, 'utf8')) as { version?: string }).version ?? version;
              base = join(base, '..');
            }
          } catch { /* ignore */ }
          let online = 0;
          try {
            const out = await new Promise<string>((resolve, reject) => {
              execFile('netstat', ['-ano'], { timeout: 3000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
            });
            // 统计 ws 活跃: 简化用 5555 端口 ESTABLISHED 连接数 (粗粒度在线量)
            const re = new RegExp(`\\s${gamePort}\\s.*ESTABLISHED`, 'g');
            online = (out.match(re) ?? []).length;
          } catch { /* netstat 失败忽略 */ }
          let dbSize = 0;
          try {
            const dbPath = process.env.AUTH_DB_PATH ?? join(process.cwd(), 'data', 'users.db');
            if (existsSync(dbPath)) dbSize = statSync(dbPath).size;
          } catch { /* ignore */ }
          return json(res, 200, {
            version, port: gamePort, uptime: Math.round(process.uptime()), online,
            dbUsers: db.countUsers(),
            dbSize, pid: process.pid, adminPort: ADMIN_PORT,
          });
        }
        // 重启 (schtasks 触发正式服守护任务, 同进程重启)
        if (path === '/api/restart' && req.method === 'POST') {
          execFile('schtasks', ['/run', '/tn', 'g60restart'], { timeout: 5000 }, () => { /* 结果由守护任务体现 */ });
          return json(res, 200, { ok: true, message: '重启已触发 (管理后台将短暂不可用)' });
        }
        return json(res, 404, { error: 'Not Found' });
      }

      // ===== 静态页面 =====
      let file = path === '/' ? '/index.html' : path;
      const full = join(PUBLIC_DIR, file);
      if (!full.startsWith(PUBLIC_DIR) || !existsSync(full) || statSync(full).isDirectory()) {
        res.writeHead(404); res.end('Not Found'); return;
      }
      const body = readFileSync(full);
      res.writeHead(200, { 'Content-Type': MIME[extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch (e) {
      console.error('[admin] 处理异常', e);
      json(res, 500, { error: 'internal_error' });
    }
  });

  srv.listen(ADMIN_PORT, () => {
    console.log(`[admin] 管理后台已启动 http://localhost:${ADMIN_PORT} (端口 ${ADMIN_PORT})`);
  });
  srv.on('error', (e: NodeJS.ErrnoException) => {
    console.error(`[admin] 端口 ${ADMIN_PORT} 启动失败:`, e.code === 'EADDRINUSE' ? '已被占用' : e.message);
  });
}
