// 掠锋 — 在线对战服务器入口 (TS 权威, 主开发线 game-主线)
// 职责: 托管 dist 静态文件 + WebSocket 网关 (匹配/对局)
// v0.73.0 转正: TS 服务器 5555 正式服, 静态响应 no-store + gzip (v0.76.0 起 gzip 缓存)
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, readFileSync, mkdirSync, existsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, extname, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { setupGateway } from './gateway';
import { getCurrentSeason } from './season';
import { HERO_COST_GOLD } from '../../src/config/heroes'; // v1.3.3 英雄解锁价 (单一真源, 与客户端一致)
import { Matchmaking } from './matchmaking';
import * as p2p from './p2pRelay';

import { AuthDb } from './db';
import { AuthService } from './auth';

// v0.99.0: 进程级兜底 — 未预期异常记录后退出, 由部署侧监督脚本自动拉起 (崩溃不再无声下线)
process.on('uncaughtException', (e) => {
  console.error('[fatal] uncaughtException', e);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  console.error('[fatal] unhandledRejection', e);
  process.exit(1);
});

// 端口参数化 (v0.99.0 测试服): PORT 环境变量指定监听端口, 未设置时默认 5555 正式服行为不变
// 用法: PORT=5560 TAG='掠锋 测试服' node src/index.ts → 独立进程跑测试服 (与正式服隔离匹配池)
const PORT = Number(process.env.PORT) || 5555;
const TAG = process.env.TAG || '掠锋 正式服 (TS 权威 60架构)';
const PORTS: { port: number; distName: string; ws: boolean; tag: string }[] = [
  { port: PORT, distName: 'dist', ws: true, tag: TAG },
];

// dist 静态目录: 从 server 所在位置逐级向上探测 (兼容 deploy 扁平/嵌套多种结构)
// 候选: {根}/{distName}, {根}/server/{distName} (向上最多 4 级), 或 {根} 本身
const SRC_DIR = fileURLToPath(new URL('.', import.meta.url));
const PROJECT_ROOT = resolve(SRC_DIR, '../..');
function findDist(start: string, distName: string): string {
  const cands: string[] = [];
  let p = start;
  for (let i = 0; i < 4; i++) {
    cands.push(resolve(p, distName), resolve(p, 'server', distName));
    p = resolve(p, '..');
  }
  cands.push(start);
  return cands.find((c) => existsSync(join(c, 'index.html'))) ?? start;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

/** 静态文件处理器 (多端口共享同一逻辑, 每端口绑定自己的 dist 目录) */
// v0.75.0 卡顿修复: ① gzip 结果按文件 mtime 缓存, 不再每次请求同步 gzipSync 阻塞事件循环
//                       (此前每个 JS/CSS 请求都实时压缩 → 玩家进游戏下载时, 正在进行的对局 tick 被卡死)
//                     ② vite 带 hash 产物 (assets/index-xxx.js 等) 改 long-cache immutable,
//                       浏览器本地缓存, 不再反复请求服务器; index.html/version.json 保持 no-store
const gzipCache = new Map<string, { mtimeMs: number; data: Buffer }>();
const MAX_GZIP_CACHE = 200; // 防内存无限增长
const HASHED_RE = /-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2)$/;
const makeHandler = (DIST_DIR: string) => (req: IncomingMessage, res: ServerResponse) => {
  if (!existsSync(DIST_DIR)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('dist 目录不存在，请先在项目根目录执行 npm run build');
    return;
  }

  let urlPath: string;
  try {
    urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  } catch {
    // v0.99.0: 畸形 URL 编码 (如 /%zz) 不再抛 URIError 打崩进程
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';

  // v1.1.0 头像静态访问: /avatars/{file} → server/data/avatars/ (仅白名单文件)
  if (urlPath.startsWith('/avatars/')) {
    const fname = urlPath.slice('/avatars/'.length);
    if (!/^[A-Za-z0-9-]+\.(?:png|jpe?g|webp)$/.test(fname)) { res.writeHead(404); res.end('Not Found'); return; }
    const file = join(AVATAR_DIR, fname);
    if (!existsSync(file)) { res.writeHead(404); res.end('Not Found'); return; }
    const data = readFileSync(file);
    const ct = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file)] ?? 'application/octet-stream';
    // v1.1.0: 头像 URL 固定 (avatars/{userId}.{ext), 必须 no-store 防旧图缓存 (上传新头像后立即生效)
    res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'no-store' });
    res.end(data);
    return;
  }

  const filePath = normalize(join(DIST_DIR, urlPath));
  // 防目录穿越
  if (!filePath.startsWith(resolve(DIST_DIR))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500);
      res.end('Internal Error');
      return;
    }
    // 禁止缓存: 每次部署后浏览器立即拿到最新版 (version.json 由前端版本检测使用)
    // gzip (v0.73.0 转正加固): 文本资源压缩传输, 静态总量 53MB → ~10MB, 手机加载大幅提速
    const ct = MIME[extname(filePath)] ?? 'application/octet-stream';
    const acceptGzip = (req.headers['accept-encoding'] ?? '').includes('gzip');
    const compressible =
      extname(filePath) === '.html' || extname(filePath) === '.js' ||
      extname(filePath) === '.css' || extname(filePath) === '.json' ||
      extname(filePath) === '.svg' || extname(filePath) === '.woff2' ||
      extname(filePath) === '.webmanifest';
    // v0.75.0: gzip 结果缓存 (mtime 校验), 避免重复同步压缩阻塞事件循环
    let gz: Buffer | null = null;
    if (acceptGzip && compressible && data.length > 512) {
      const hit = gzipCache.get(filePath);
      if (hit && hit.mtimeMs === statSync(filePath).mtimeMs) {
        gz = hit.data;
      } else {
        gz = gzipSync(data);
        gzipCache.set(filePath, { mtimeMs: statSync(filePath).mtimeMs, data: gz });
        if (gzipCache.size > MAX_GZIP_CACHE) {
          const oldest = gzipCache.keys().next().value;
          if (oldest) gzipCache.delete(oldest);
        }
      }
    }
    // v0.75.0: vite 带 hash 产物 → 长缓存 (内容不可变); index.html/version.json → no-store (版本检测用)
    const cacheControl = HASHED_RE.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-store';
    if (gz) {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': cacheControl,
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
      });
      res.end(gz);
    } else {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': cacheControl,
      });
      res.end(data);
    }
  });
};

/** 头像上传 (v1.1.0): POST /api/avatar, JSON {token, data(base64 或 dataURL), ext} → 校验 → 存 data/avatars/{userId}.{ext} */
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_EXTS = ['png', 'jpg', 'jpeg', 'webp'] as const;
/** 头像魔数校验: 按扩展名核对文件头, 拒绝伪装成图片的任意内容 (仅放行白名单扩展名的真实图片) */
function hasValidImageMagic(ext: string, buf: Buffer): boolean {
  if (buf.length < 8) return false;
  if (ext === 'png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === 'jpg' || ext === 'jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === 'webp') return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return false;
}
async function handleAvatarUpload(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c; if (raw.length > 3 * 1024 * 1024) req.destroy(); });
    await new Promise((resolve) => req.on('end', resolve));
    const body = JSON.parse(raw || '{}') as { token?: string; data?: string; ext?: string };
    const token = typeof body.token === 'string' ? body.token.slice(0, 128) : '';
    const data = typeof body.data === 'string' ? body.data : '';
    const ext = typeof body.ext === 'string' ? body.ext.toLowerCase().slice(0, 8) : '';
    if (!token || !data || !(AVATAR_EXTS as readonly string[]).includes(ext)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'bad_request' }));
      return;
    }
    const sess = authDb.findSession(token);
    if (!sess) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未登录' }));
      return;
    }
    const b64 = data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data;
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.length > MAX_AVATAR_BYTES) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '图片过大(≤2MB)' }));
      return;
    }
    // v1.2.1: 魔数校验 — 只校验扩展名可被任意内容伪装绕过, 核对文件头确保是真实图片
    if (!hasValidImageMagic(ext, buf)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '图片格式无效' }));
      return;
    }
    // 清旧头像文件
    const old = authDb.getUser(sess.userId)?.avatar;
    if (old?.startsWith('avatars/')) {
      try { const of = join(AVATAR_DIR, old.slice('avatars/'.length)); if (existsSync(of)) unlinkSync(of); } catch { /* ignore */ }
    }
    mkdirSync(AVATAR_DIR, { recursive: true });
    const fname = `${sess.userId}.${ext}`;
    writeFileSync(join(AVATAR_DIR, fname), buf);
    const path = `avatars/${fname}`;
    authDb.setAvatar(sess.userId, path);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, avatar: path }));
  } catch {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'internal_error' }));
  }
}

// v5 战绩/成就查询: GET /api/profile?token=xxx → 汇总 + 近 20 场 + 成就 (token 鉴权, 未登录返回 401)
async function handleProfileQuery(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const q = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
    const token = (q.get('token') ?? '').slice(0, 128);
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未登录' }));
      return;
    }
    const sess = authDb.findSession(token);
    if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '登录已过期' }));
      return;
    }
    const user = authDb.getUser(sess.userId);
    if (!user) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '用户不存在' }));
      return;
    }
    const settled = authDb.settleSeasonIfNeeded(sess.userId); // v1.3.38: 新赛季惰性结算 (重置段位 + 发荣誉奖励)
    const summary = authDb.getMatchSummary(sess.userId);
    const casualSummary = authDb.getCasualSummary(sess.userId); // v1.3.33 匹配(休闲)单独统计, 与排位分开
    const history = authDb.getMatchHistory(sess.userId, 20);
    const achievements = authDb.listAchievements(sess.userId);
    const rating = authDb.getRating(sess.userId);
    const tier = authDb.tierOf(rating, authDb.getStar(sess.userId), authDb.placementMatches(sess.userId));
    const season = getCurrentSeason(); // v1.3.2 赛季 (纯计算)
    const assets = authDb.getAssets(sess.userId); // v1.3.3 资产
    const owned = authDb.listOwned(sess.userId);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      nickname: user.nickname,
      uid: user.uid,
      avatar: user.avatar,
      summary,
      casualSummary, // v1.3.33 匹配统计 (与 summary=排位 分开)
      history,
      achievements,
      season: {
        id: season.id, daysLeft: season.daysLeft, daysTotal: season.daysTotal,
        lastResult: settled ?? authDb.getLastSeasonResult(sess.userId), // v1.3.38 上赛季结算结果 (段位重置 + 奖励)
      },
      assets: { gold: assets.gold, diamond: assets.diamond, owned },
      rating: { points: rating, tier: tier.tier, stars: tier.stars, elite: tier.elite },
    }));
  } catch (e) {
    console.error('[profile] 查询失败', e);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'internal_error' }));
  }
}

/** 查看他人个人中心主页 (v1.3.34): GET /api/user/{id}?token= → 公开资料 + 战绩 + 与我的好友关系
 *  仅公开非敏感字段(不含资产/成就/钻石金币); 需登录(游戏内全员注册) */
async function handleUserQuery(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const q = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
    const token = (q.get('token') ?? '').slice(0, 128);
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未登录' }));
      return;
    }
    const sess = authDb.findSession(token);
    if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '登录已过期' }));
      return;
    }
    const m = (req.url ?? '').split('?')[0].match(/^\/api\/user\/(\d+)$/);
    const id = m ? Number(m[1]) : NaN;
    if (!Number.isInteger(id)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '用户无效' }));
      return;
    }
    const target = authDb.getUser(id);
    if (!target) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '查无此玩家' }));
      return;
    }
    const rating = authDb.getRating(id);
    const tier = authDb.tierOf(rating, authDb.getStar(id), authDb.placementMatches(id));
    const summary = authDb.getMatchSummary(id);
    const history = authDb.getMatchHistory(id, 12);
    // 好友关系 (相对查看者 me): self / friend / pending(我发给他) / incoming(他发给我) / none
    // listFriendRequests(x) = x 收到的待接受请求
    let friendState: 'self' | 'friend' | 'pending' | 'incoming' | 'none' = 'none';
    if (id === sess.userId) friendState = 'self';
    else if (authDb.listFriends(sess.userId).some((f) => f.userId === id)) friendState = 'friend';
    else if (authDb.listFriendRequests(id).some((f) => f.userId === sess.userId)) friendState = 'pending'; // 我发给对方
    else if (authDb.listFriendRequests(sess.userId).some((f) => f.userId === id)) friendState = 'incoming'; // 对方发给我
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      userId: id,
      nickname: target.nickname,
      uid: target.uid,
      avatar: target.avatar,
      summary,
      history,
      rating: { points: rating, tier: tier.tier, stars: tier.stars, elite: tier.elite },
      friendState,
    }));
  } catch (e) {
    console.error('[user] 查询失败', e);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'internal_error' }));
  }
}

/** 在线排行榜 (v1.2.11): GET /api/leaderboard?token=&limit= → {list, me?} 游客可看, 登录返回 myRank */
async function handleLeaderboard(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const token = (url.searchParams.get('token') ?? '').slice(0, 128);
    const limitRaw = Number(url.searchParams.get('limit') ?? '50');
    const limit = Math.max(1, Math.min(100, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 50));
    let me: number | null = null; let myRank: number | null = null; let myRating: number | null = null;
    if (token) {
      const sess = authDb.findSession(token);
      if (sess && (!sess.expiresAt || sess.expiresAt >= Date.now())) {
        me = sess.userId;
        myRank = authDb.getRank(me);
        myRating = authDb.getRating(me);
      }
    }
    const list = authDb.getLeaderboard(limit);
    const season = getCurrentSeason(); // v1.3.38: 榜单标注当前赛季
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ list, season: { id: season.id, daysLeft: season.daysLeft }, me: me == null ? null : { userId: me, rank: myRank, rating: myRating, tier: authDb.tierOf(myRating ?? 0, authDb.getStar(me), authDb.placementMatches(me)) } }));
  } catch (e) {
    console.error('[leaderboard] 查询失败', e);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'internal_error' }));
  }
}

/** P2P 局域网信令中继 (v1.3): 房间注册 + offer/answer/ice 转发, 轮询 ~1s
 *  POST /api/p2p/create {mode,mapId,heroId} → {roomId}
 *  GET  /api/p2p/rooms → {rooms}
 *  POST /api/p2p/join {roomId,heroId} → {peerId} | 404
 *  POST /api/p2p/signal {roomId,from,to,data} → {ok}
 *  GET  /api/p2p/poll?roomId=&peer= → {messages}
 *  POST /api/p2p/leave {roomId,peer} → {ok}
 *  无需鉴权 (信令仅房间内转发, 对局数据 WebRTC 直连; 统计上报走 /api/match-local 鉴权) */
async function handleP2pRelay(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const json = (code: number, obj: unknown): void => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const readBody = async (): Promise<Record<string, unknown>> => {
      let raw = '';
      req.on('data', (c: Buffer) => { raw += c; if (raw.length > 32 * 1024) req.destroy(); });
      await new Promise((resolve) => req.on('end', resolve));
      try { return JSON.parse(raw || '{}') as Record<string, unknown>; } catch { return {}; }
    };
    const s = (v: unknown, max = 64): string => (typeof v === 'string' ? v.slice(0, max) : '');

    if (req.method === 'POST' && path === '/api/p2p/create') {
      const b = await readBody();
      const mode = s(b.mode, 8) === '2v2' ? '2v2' : '1v1';
      const mapId = s(b.mapId, 32) || 'standard';
      const heroId = s(b.heroId, 32);
      if (!heroId) return json(400, { error: 'bad_hero' });
      const { roomId } = p2p.createRoom(mode, mapId, heroId);
      return json(200, { roomId });
    }
    if (req.method === 'GET' && path === '/api/p2p/rooms') {
      return json(200, { rooms: p2p.listRooms() });
    }
    if (req.method === 'POST' && path === '/api/p2p/join') {
      const b = await readBody();
      const roomId = s(b.roomId, 16);
      const heroId = s(b.heroId, 32);
      if (!roomId || !heroId) return json(400, { error: 'bad_request' });
      const r = p2p.joinRoom(roomId, heroId);
      if (!r) return json(404, { error: 'room_not_found' });
      return json(200, r);
    }
    if (req.method === 'POST' && path === '/api/p2p/signal') {
      const b = await readBody();
      const roomId = s(b.roomId, 16);
      const from = s(b.from, 16);
      const to = s(b.to, 16);
      if (!roomId || !from || !to || !(b.data && typeof b.data === 'object')) return json(400, { error: 'bad_request' });
      return json(200, { ok: p2p.signal(roomId, from, to, b.data) });
    }
    if (req.method === 'GET' && path === '/api/p2p/poll') {
      const roomId = s(url.searchParams.get('roomId'), 16);
      const peer = s(url.searchParams.get('peer'), 16);
      if (!roomId || !peer) return json(400, { error: 'bad_request' });
      return json(200, { messages: p2p.poll(roomId, peer) });
    }
    if (req.method === 'POST' && path === '/api/p2p/leave') {
      const b = await readBody();
      const roomId = s(b.roomId, 16);
      const peer = s(b.peer, 16);
      if (roomId && peer) p2p.leave(roomId, peer);
      return json(200, { ok: true });
    }
    json(404, { error: 'not_found' });
  } catch (e) {
    console.error('[p2p] 中继异常', e);
    json(500, { error: 'internal_error' });
  }
}

/** 人机对局上报 (v1.3): POST /api/match-local, JSON {token, kind('casual'|'ranked'), mode, result, kills, deaths, difficulty?}
 *  匹配(casual): recordMatch(opponent='ai-casual') — 只记录, 不入统计(K/D/胜率), 不涨ELO, 不触发成就
 *  排位(ranked): recordMatch(opponent='ai-ranked') + evaluateAchievements + applyRatingLocal(K=16, oppAvg=段位门槛) */
async function handleMatchLocal(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c; if (raw.length > 16 * 1024) req.destroy(); });
    await new Promise((resolve) => req.on('end', resolve));
    const body = JSON.parse(raw || '{}') as {
      token?: string; kind?: string; mode?: string; result?: string; kills?: number; deaths?: number; heroId?: string; duration?: number; damage?: number;
    };
    const token = typeof body.token === 'string' ? body.token.slice(0, 128) : '';
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未登录' }));
      return;
    }
    const sess = authDb.findSession(token);
    if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '登录已过期' }));
      return;
    }
    const kind = body.kind === 'ranked' ? 'ranked' : 'casual';
    const mode = body.mode === '2v2' ? '2v2' : '1v1';
    const result = body.result === 'win' || body.result === 'lose' || body.result === 'draw' ? body.result : null;
    if (!result) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'bad_result' }));
      return;
    }
    const kills = Math.max(0, Math.floor(Number(body.kills) || 0));
    const deaths = Math.max(0, Math.floor(Number(body.deaths) || 0));
    const userId = sess.userId;
    const opponent = kind === 'ranked' ? 'ai-ranked' : 'ai-casual';
    const heroId = typeof body.heroId === 'string' && body.heroId ? body.heroId.slice(0, 40) : null; // v1.3.25 记录英雄
    const duration = Math.max(0, Math.floor(Number(body.duration) || 0)); // v1.3.25 记录时长(秒)
    const damage = Math.max(0, Math.floor(Number(body.damage) || 0));     // v1.3.25 记录伤害
    authDb.recordMatch(userId, { mode, heroId, result, kills, deaths, opponent, duration, damage });
    let rating: number | null = null;
    if (kind === 'ranked') {
      authDb.evaluateAchievements(userId);
      rating = authDb.applyRatingLocal(userId, result, kills); // v1.3 定级期用击杀表现定级
    }
    const assets = authDb.rewardMatch(userId, result, kills); // v1.3.3 对局资产掉落
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, kind, opponent, rating, assets }));
  } catch (e) {
    console.error('[match-local] 上报失败', e);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'internal_error' }));
  }
}

/** 商城购买 (v1.3.3): POST /api/shop/buy, JSON {token, itemType('hero'), itemId}
 *  校验: 登录 + 价格(权威表) + 余额足 + 未已拥有 → 扣币 + 写拥有物, 返最新资产 */
async function handleShopBuy(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c; if (raw.length > 16 * 1024) req.destroy(); });
    await new Promise((resolve) => req.on('end', resolve));
    const body = JSON.parse(raw || '{}') as { token?: string; itemType?: string; itemId?: string };
    const token = typeof body.token === 'string' ? body.token.slice(0, 128) : '';
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未登录' }));
      return;
    }
    const sess = authDb.findSession(token);
    if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '登录已过期' }));
      return;
    }
    const itemType = typeof body.itemType === 'string' ? body.itemType : '';
    const itemId = typeof body.itemId === 'string' ? body.itemId : '';
    if (itemType === 'hero' && (itemId in HERO_COST_GOLD)) {
      if (authDb.ownsItem(sess.userId, 'hero', itemId)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, reason: 'already_owned' }));
        return;
      }
      const gold = HERO_COST_GOLD[itemId as keyof typeof HERO_COST_GOLD];
      const bal = authDb.buyItem(sess.userId, 'hero', itemId, gold, 0);
      if (!bal) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, reason: 'insufficient' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, itemType, itemId, assets: bal }));
      return;
    }
    // 皮肤/装饰暂未上架
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, reason: 'unsupported' }));
  } catch (e) {
    console.error('[shop-buy] 购买失败', e);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'internal_error' }));
  }
}

/** 好友系统 (v1.2.5): token 鉴权
 *  GET /api/friends?token= → {friends, requests}
 *  POST /api/friends {token, uid} → 发好友请求
 *  POST /api/friends/accept {token, friendId} → 接受请求
 *  POST /api/friends/remove {token, friendId} → 删除好友 */
async function handleFriends(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    let token = (url.searchParams.get('token') ?? '').slice(0, 128);
    let body: Record<string, unknown> = {};
    if (req.method === 'POST') {
      body = await new Promise<Record<string, unknown>>((resolve) => {
        let raw = '';
        req.on('data', (c: Buffer) => { raw += c; if (raw.length > 64 * 1024) req.destroy(); });
        req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
        req.on('error', () => resolve({}));
      });
      if (typeof body.token === 'string') token = body.token.slice(0, 128);
    }
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '未登录' }));
      return;
    }
    const sess = authDb.findSession(token);
    if (!sess) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '登录已过期' }));
      return;
    }
    const me = sess.userId;
    const json = (code: number, obj: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };

    if (req.method === 'GET') {
      const online = matchmaking.onlineUserIds();
      const friends = authDb.listFriends(me).map((f) => {
        const t = authDb.tierOf(f.rating, authDb.getStar(f.userId), authDb.placementMatches(f.userId));
        return { ...f, tier: t.tier, stars: t.stars, elite: t.elite, online: online.has(f.userId) };
      });
      json(200, { friends, requests: authDb.listFriendRequests(me) });
      return;
    }
    if (path === '/api/friends') {
      const uid = typeof body.uid === 'string' ? body.uid.trim().slice(0, 32) : '';
      if (!uid) return json(400, { error: 'uid 不能为空' });
      const target = authDb.findByUid(uid);
      if (!target) return json(404, { error: '查无此玩家' });
      const status = authDb.sendFriendRequest(me, target.id);
      return json(200, { status });
    }
    if (path === '/api/friends/accept') {
      const fid = Number(body.friendId);
      if (!Number.isInteger(fid)) return json(400, { error: 'friendId 无效' });
      return json(200, { ok: authDb.acceptFriend(me, fid) });
    }
    if (path === '/api/friends/remove') {
      const fid = Number(body.friendId);
      if (!Number.isInteger(fid)) return json(400, { error: 'friendId 无效' });
      authDb.removeFriend(me, fid);
      return json(200, { ok: true });
    }
    json(404, { error: 'not_found' });
  } catch (e) {
    console.error('[好友] 查询失败', e);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '服务器开小差了' }));
  }
}

// v1.2.1 游客孤儿数据清理: 启动时 + 每 6 小时 (未绑定账号且 7 天未活跃的游客行 + 头像文件)
const ORPHAN_GUEST_MS = 7 * 24 * 3600 * 1000;
function cleanupOrphans(): void {
  try {
    const { removed, avatars } = authDb.cleanupOrphanGuests(ORPHAN_GUEST_MS);
    for (const a of avatars) {
      try { const f = join(AVATAR_DIR, a.slice('avatars/'.length)); if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
    if (removed > 0) console.log(`[清理] 游客孤儿数据: 删除 ${removed} 行`);
  } catch (e) {
    console.error('[清理] 游客孤儿数据失败', e);
  }
}
setInterval(cleanupOrphans, 6 * 3600 * 1000).unref();
// v1.2.1: 清理过期 session (token 30 天 TTL 滑动续期; 每日清理防 sessions 表无限增长)
setInterval(() => {
  try {
    const n = authDb.deleteExpiredSessions();
    if (n > 0) console.log(`[清理] 过期 session: ${n} 条`);
  } catch (e) {
    console.error('[清理] 过期 session 失败', e);
  }
}, 24 * 3600 * 1000).unref();

// 每个端口独立 server + (可选)WebSocket 网关，共享同一匹配池
// v1.0.0 账号系统: 鉴权服务 + sqlite 落盘 (AUTH_DB_PATH 可覆盖, 默认 server/data/users.db; 两服各自 server/ 天然隔离)
const authDbPath = process.env.AUTH_DB_PATH || resolve(SRC_DIR, '..', 'data', 'users.db');
const AVATAR_DIR = resolve(SRC_DIR, '..', 'data', 'avatars'); // v1.1.0 头像存储
const authDb = new AuthDb(authDbPath);
const auth = new AuthService(authDb);
const matchmaking = new Matchmaking(auth, authDb);
// v1.3.11 修复: 启动时游客孤儿清理必须在 authDb 初始化之后 (此前顶层调用早于 authDb 声明, TDZ 抛错被 catch, 启动清理从未生效)
cleanupOrphans();
// v1.3 管理后台由 admin/ 独立 React+Express 工程接管 (端口 5566), 旧内置 startAdminServer 已废弃不再启动
for (const cfg of PORTS) {
  const distDir = findDist(PROJECT_ROOT, cfg.distName);
  const srv = createServer((req, res) => {
    // v1.1.0 头像上传 (POST /api/avatar) — 独立于静态服务
    if (req.method === 'POST' && (req.url ?? '').startsWith('/api/avatar')) {
      void handleAvatarUpload(req, res);
      return;
    }
    // v5 战绩/成就查询 (GET /api/profile)
    if (req.method === 'GET' && (req.url ?? '').startsWith('/api/profile')) {
      void handleProfileQuery(req, res);
      return;
    }
    // v1.3.34 查看他人个人中心主页 (GET /api/user/{id})
    if (req.method === 'GET' && (req.url ?? '').startsWith('/api/user/')) {
      void handleUserQuery(req, res);
      return;
    }
    // v1.2.5 好友系统 (GET/POST /api/friends[...])
    if ((req.url ?? '').startsWith('/api/friends')) {
      void handleFriends(req, res);
      return;
    }
    // v1.2.11 在线排行榜 (GET /api/leaderboard)
    if (req.method === 'GET' && (req.url ?? '').startsWith('/api/leaderboard')) {
      void handleLeaderboard(req, res);
      return;
    }
    // v1.3 人机对局上报 (POST /api/match-local): 匹配(casual)只记录不入统计/ELO; 排位(ranked)入统计+K=16
    if (req.method === 'POST' && (req.url ?? '').startsWith('/api/match-local')) {
      void handleMatchLocal(req, res);
      return;
    }
    // v1.3.3 商城购买 (POST /api/shop/buy)
    if (req.method === 'POST' && (req.url ?? '').startsWith('/api/shop/buy')) {
      void handleShopBuy(req, res);
      return;
    }
    // v1.3 局域网联机信令中继 (POST/GET /api/p2p/*): 房间注册 + offer/answer 转发
    if ((req.url ?? '').startsWith('/api/p2p/')) {
      void handleP2pRelay(req, res);
      return;
    }
    makeHandler(distDir)(req, res);
  });
  if (cfg.ws) {
    // v0.94.5-fix: 开 WS 压缩 (permessage-deflate) — 快照 JSON 高度可压缩, 带宽降 70%+ (小带宽服务器多人对局不拥塞)
    // v0.99.0: maxPayload 16KB (最大合法消息仅 ~1KB 的 input; 此前缺省 ws 默认 100MB, 恶意大包可直通 JSON.parse 吃满内存)
    const wss = new WebSocketServer({
      server: srv,
      path: '/ws',
      maxPayload: 16 * 1024,
      perMessageDeflate: { threshold: 128 },
    });
    setupGateway(wss, matchmaking, auth); // 心跳/失联扫描在 matchmaking 内 (P0-4 协议层 ping)
  }

  // 端口被占用时给出明确提示（如 5555 被旧静态服务占用）
  srv.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`[错误] 端口 ${cfg.port} 已被占用，请先停止该端口的其他服务`);
    } else {
      console.error(`[错误] 端口 ${cfg.port}:`, e.message);
    }
  });

  srv.listen(cfg.port, () => {
    console.log(`[掠锋] ${cfg.tag} 已启动 (端口 ${cfg.port})`);
    console.log(`  静态页面: http://localhost:${cfg.port}/`);
    console.log(`  [静态] 目录: ${distDir} (存在: ${existsSync(distDir)})`);
    console.log(`  [账号] DB: ${authDbPath}`);
    if (cfg.ws) console.log(`  WebSocket: ws://localhost:${cfg.port}/ws`);
  });
}
