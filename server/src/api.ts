// HTTP API 路由 — 从 index.ts 按 handler 边界抽出 (2026-12 P2)
// 9 个 handler: 头像上传 / 个人中心 / 他人主页 / 排行榜 / P2P 中继 / 人机上报 / 商城购买 / 好友 / (P2P 多端点)
// 本模块无任何启动副作用: 只导出 createApiHandler(ctx), 供 index.ts 注入真实依赖、test-http.ts 注入临时库
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HERO_COST_GOLD } from '../../src/config/heroes'; // v1.3.3 英雄解锁价 (单一真源, 与客户端一致)
import { getCurrentSeason } from './season';
import * as p2p from './p2pRelay';
import type { AuthDb } from './db';
import type { Matchmaking } from './matchmaking';

export interface ApiContext {
  authDb: AuthDb;
  /** 好友列表的在线状态用 (matchmaking.onlineUserIds) */
  matchmaking: Matchmaking;
  /** 头像文件目录 (server/data/avatars) */
  avatarDir: string;
}

const JSON_CT = 'application/json; charset=utf-8';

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

/** 处理 /api/* 请求: 命中返回 true (已应答), 未命中返回 false (调用方交回静态服务) */
export function createApiHandler(ctx: ApiContext): (req: IncomingMessage, res: ServerResponse) => boolean {
  const { authDb, matchmaking, avatarDir: AVATAR_DIR } = ctx;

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
        res.writeHead(400, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: 'bad_request' }));
        return;
      }
      const sess = authDb.findSession(token);
      if (!sess) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '未登录' }));
        return;
      }
      const b64 = data.startsWith('data:') ? data.slice(data.indexOf(',') + 1) : data;
      const buf = Buffer.from(b64, 'base64');
      if (buf.length === 0 || buf.length > MAX_AVATAR_BYTES) {
        res.writeHead(400, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '图片过大(≤2MB)' }));
        return;
      }
      // v1.2.1: 魔数校验 — 只校验扩展名可被任意内容伪装绕过, 核对文件头确保是真实图片
      if (!hasValidImageMagic(ext, buf)) {
        res.writeHead(400, { 'Content-Type': JSON_CT });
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
      res.writeHead(200, { 'Content-Type': JSON_CT });
      res.end(JSON.stringify({ ok: true, avatar: path }));
    } catch {
      res.writeHead(500, { 'Content-Type': JSON_CT });
      res.end(JSON.stringify({ error: 'internal_error' }));
    }
  }

  // v5 战绩/成就查询: GET /api/profile?token=xxx → 汇总 + 近 20 场 + 成就 (token 鉴权, 未登录返回 401)
  async function handleProfileQuery(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const q = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
      const token = (q.get('token') ?? '').slice(0, 128);
      if (!token) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '未登录' }));
        return;
      }
      const sess = authDb.findSession(token);
      if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '登录已过期' }));
        return;
      }
      const user = authDb.getUser(sess.userId);
      if (!user) {
        res.writeHead(404, { 'Content-Type': JSON_CT });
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
      res.writeHead(200, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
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
      res.writeHead(500, { 'Content-Type': JSON_CT });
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
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '未登录' }));
        return;
      }
      const sess = authDb.findSession(token);
      if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '登录已过期' }));
        return;
      }
      const m = (req.url ?? '').split('?')[0].match(/^\/api\/user\/(\d+)$/);
      const id = m ? Number(m[1]) : NaN;
      if (!Number.isInteger(id)) {
        res.writeHead(400, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '用户无效' }));
        return;
      }
      const target = authDb.getUser(id);
      if (!target) {
        res.writeHead(404, { 'Content-Type': JSON_CT });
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
      res.writeHead(200, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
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
      res.writeHead(500, { 'Content-Type': JSON_CT });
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
      res.writeHead(200, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ list, season: { id: season.id, daysLeft: season.daysLeft }, me: me == null ? null : { userId: me, rank: myRank, rating: myRating, tier: authDb.tierOf(myRating ?? 0, authDb.getStar(me), authDb.placementMatches(me)) } }));
    } catch (e) {
      console.error('[leaderboard] 查询失败', e);
      res.writeHead(500, { 'Content-Type': JSON_CT });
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
      res.writeHead(code, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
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
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '未登录' }));
        return;
      }
      const sess = authDb.findSession(token);
      if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '登录已过期' }));
        return;
      }
      const kind = body.kind === 'ranked' ? 'ranked' : 'casual';
      const mode = body.mode === '2v2' ? '2v2' : '1v1';
      const result = body.result === 'win' || body.result === 'lose' || body.result === 'draw' ? body.result : null;
      if (!result) {
        res.writeHead(400, { 'Content-Type': JSON_CT });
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
      res.writeHead(200, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, kind, opponent, rating, assets }));
    } catch (e) {
      console.error('[match-local] 上报失败', e);
      res.writeHead(500, { 'Content-Type': JSON_CT });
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
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '未登录' }));
        return;
      }
      const sess = authDb.findSession(token);
      if (!sess || (sess.expiresAt !== null && sess.expiresAt < Date.now())) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '登录已过期' }));
        return;
      }
      const itemType = typeof body.itemType === 'string' ? body.itemType : '';
      const itemId = typeof body.itemId === 'string' ? body.itemId : '';
      if (itemType === 'hero' && (itemId in HERO_COST_GOLD)) {
        if (authDb.ownsItem(sess.userId, 'hero', itemId)) {
          res.writeHead(200, { 'Content-Type': JSON_CT });
          res.end(JSON.stringify({ ok: false, reason: 'already_owned' }));
          return;
        }
        const gold = HERO_COST_GOLD[itemId as keyof typeof HERO_COST_GOLD];
        const bal = authDb.buyItem(sess.userId, 'hero', itemId, gold, 0);
        if (!bal) {
          res.writeHead(200, { 'Content-Type': JSON_CT });
          res.end(JSON.stringify({ ok: false, reason: 'insufficient' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, itemType, itemId, assets: bal }));
        return;
      }
      // 皮肤/装饰暂未上架
      res.writeHead(400, { 'Content-Type': JSON_CT });
      res.end(JSON.stringify({ ok: false, reason: 'unsupported' }));
    } catch (e) {
      console.error('[shop-buy] 购买失败', e);
      res.writeHead(500, { 'Content-Type': JSON_CT });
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
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '未登录' }));
        return;
      }
      const sess = authDb.findSession(token);
      if (!sess) {
        res.writeHead(401, { 'Content-Type': JSON_CT });
        res.end(JSON.stringify({ error: '登录已过期' }));
        return;
      }
      const me = sess.userId;
      const json = (code: number, obj: unknown) => {
        res.writeHead(code, { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store' });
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
      res.writeHead(500, { 'Content-Type': JSON_CT });
      res.end(JSON.stringify({ error: '服务器开小差了' }));
    }
  }

  // 路由分派 (与拆分前 index.ts 的分支顺序/前缀匹配语义完全一致)
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = req.url ?? '';
    // v1.1.0 头像上传 (POST /api/avatar) — 独立于静态服务
    if (req.method === 'POST' && url.startsWith('/api/avatar')) {
      void handleAvatarUpload(req, res);
      return true;
    }
    // v5 战绩/成就查询 (GET /api/profile)
    if (req.method === 'GET' && url.startsWith('/api/profile')) {
      void handleProfileQuery(req, res);
      return true;
    }
    // v1.3.34 查看他人个人中心主页 (GET /api/user/{id})
    if (req.method === 'GET' && url.startsWith('/api/user/')) {
      void handleUserQuery(req, res);
      return true;
    }
    // v1.2.5 好友系统 (GET/POST /api/friends[...])
    if (url.startsWith('/api/friends')) {
      void handleFriends(req, res);
      return true;
    }
    // v1.2.11 在线排行榜 (GET /api/leaderboard)
    if (req.method === 'GET' && url.startsWith('/api/leaderboard')) {
      void handleLeaderboard(req, res);
      return true;
    }
    // v1.3 人机对局上报 (POST /api/match-local): 匹配(casual)只记录不入统计/ELO; 排位(ranked)入统计+K=16
    if (req.method === 'POST' && url.startsWith('/api/match-local')) {
      void handleMatchLocal(req, res);
      return true;
    }
    // v1.3.3 商城购买 (POST /api/shop/buy)
    if (req.method === 'POST' && url.startsWith('/api/shop/buy')) {
      void handleShopBuy(req, res);
      return true;
    }
    // v1.3 局域网联机信令中继 (POST/GET /api/p2p/*): 房间注册 + offer/answer 转发
    if (url.startsWith('/api/p2p/')) {
      void handleP2pRelay(req, res);
      return true;
    }
    return false;
  };
}