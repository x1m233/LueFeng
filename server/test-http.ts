// HTTP 层测试 (P2 拆分 index.ts → api.ts / static.ts 之前补的安全网)
// 起一个真实 http.Server (127.0.0.1:0) + 临时 sqlite 库 + 临时 dist, 把 8 个 API handler + 静态服务全部过一遍
// 运行: cd server && npx tsx test-http.ts
import { createServer, request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { AuthDb, type UserRow } from './src/db';
import { AuthService } from './src/auth';
import { Matchmaking } from './src/matchmaking';
import { createApiHandler } from './src/api';
import { makeStaticHandler } from './src/static';
import { getCurrentSeason, nextSeasonTier, seasonRewardDiamond } from './src/season';

// ---------- 异步测试小架子 ----------
const cases: { name: string; fn: () => Promise<void> }[] = [];
function test(name: string, fn: () => Promise<void>): void { cases.push({ name, fn }); }
import { strict as assert } from 'node:assert';
function eq(actual: unknown, expected: unknown, msg?: string): void {
  assert.deepEqual(actual, expected, msg ?? `期望 ${JSON.stringify(expected)}, 实际 ${JSON.stringify(actual)}`);
}
function ok(cond: boolean, msg = '断言失败'): void {
  assert.ok(cond, msg);
}

// ---------- 环境装配 ----------
const root = mkdtempSync(join(tmpdir(), 'lf-http-'));
const dbPath = join(root, 'data', 'users.db');
const avatarDir = join(root, 'data', 'avatars');
const distDir = join(root, 'dist');
mkdirSync(join(distDir, 'assets'), { recursive: true });
writeFileSync(join(distDir, 'index.html'), '<!doctype html><title>掠锋</title>' + 'x'.repeat(700));
writeFileSync(join(distDir, 'version.json'), JSON.stringify({ version: '1.3.38-test' }));
writeFileSync(join(distDir, 'assets', 'index-abcdefgh1234.js'), 'console.log("hi");' + '//'.repeat(1000));
writeFileSync(join(root, 'secret.txt'), 'TOP_SECRET');

const db = new AuthDb(dbPath);
const auth = new AuthService(db);
const matchmaking = new Matchmaking(auth, db);
const apiH = createApiHandler({ authDb: db, matchmaking, avatarDir });
const staticH = makeStaticHandler(distDir, avatarDir);
const srv: Server = createServer((req, res) => {
  if (apiH(req, res)) return;
  staticH(req, res);
});
// dist 不存在的分支 (503)
const srvNoDist: Server = createServer(makeStaticHandler(join(root, 'no-such-dist'), avatarDir));
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
await new Promise<void>((r) => srvNoDist.listen(0, '127.0.0.1', r));
const port = (srv.address() as AddressInfo).port;
const portNoDist = (srvNoDist.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;

interface Res { status: number; headers: Headers; text: string; json: Record<string, unknown> | null; buf: Buffer }
async function call(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Res> {
  const headers: Record<string, string> = { ...extraHeaders };
  let payload: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(base + path, { method, headers, body: payload });
  const raw = Buffer.from(await res.arrayBuffer());
  const text = raw.toString('utf8');
  let json: Record<string, unknown> | null = null;
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* 非 JSON */ }
  return { status: res.status, headers: res.headers, text, json, buf: raw };
}
const get = (p: string, h?: Record<string, string>) => call('GET', p, undefined, h);
/** 原始路径请求: 不做 URL 归一化 (测目录穿越/畸形编码) */
function rawPath(path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (ch) => { t += ch; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: t }));
    });
    r.on('error', reject);
    r.end();
  });
}
const post = (p: string, b?: unknown) => call('POST', p, b);

function mkUser(account: string, nickname: string, token: string): UserRow {
  const { id } = db.insertRegisteredUser(account, 'salt', 'hash', nickname, Date.now());
  db.createSession(token, id, Date.now() + 3600_000);
  return db.getUser(id)!;
}
const u1 = mkUser('U100001', '甲', 'tok-u1');
const u2 = mkUser('U200002', '乙', 'tok-u2');
const u3 = mkUser('U300003', '丙', 'tok-u3');
db.createSession('tok-expired', u3.id, Date.now() - 1000);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

// =====================================================================
// 1. 路由分派
// =====================================================================
test('未知 /api 路径交回静态服务 → 404 (不是挂起)', async () => {
  const r = await get('/api/nope');
  eq(r.status, 404);
});

// =====================================================================
// 2. 头像: /api/avatar + /avatars/{file}
// =====================================================================
test('头像上传: 缺 token / 缺字段 / 扩展名不允许 → 400; 坏 token → 401', async () => {
  eq((await post('/api/avatar', {})).json?.error, 'bad_request');
  eq((await post('/api/avatar', { token: 'tok-u1', data: PNG.toString('base64'), ext: 'svg' })).status, 400);
  eq((await post('/api/avatar', { token: 'nope', data: PNG.toString('base64'), ext: 'png' })).status, 401);
  eq((await post('/api/avatar', { token: 'tok-u1', data: PNG.toString('base64'), ext: 'png' })).status, 200);
  eq(db.getUser(u1.id)?.avatar, `avatars/${u1.id}.png`);
  ok(existsSync(join(avatarDir, `${u1.id}.png`)), '头像文件应落盘');
});

test('头像魔数校验: 伪装成 png 的文本被拒 (400 图片格式无效)', async () => {
  const r = await post('/api/avatar', { token: 'tok-u1', data: Buffer.from('not an image at all').toString('base64'), ext: 'png' });
  eq(r.status, 400);
  eq(r.json?.error, '图片格式无效');
});

test('头像换扩展名: 旧 .png 被删, 新 .jpg 生效; /avatars/ 静态读取带 no-store', async () => {
  const r = await post('/api/avatar', { token: 'tok-u1', data: 'data:image/jpeg;base64,' + JPG.toString('base64'), ext: 'jpg' });
  eq(r.status, 200);
  eq(r.json?.avatar, `avatars/${u1.id}.jpg`);
  ok(!existsSync(join(avatarDir, `${u1.id}.png`)), '旧 .png 应被清理');
  const img = await get(`/avatars/${u1.id}.jpg`);
  eq(img.status, 200);
  eq(img.headers.get('content-type'), 'image/jpeg');
  eq(img.headers.get('cache-control'), 'no-store');
  ok(img.buf.equals(JPG), '返回字节应与上传一致');
  eq((await get(`/avatars/${u1.id}.png`)).status, 404);
  eq((await get('/avatars/..%2F..%2Fsecret.txt')).status, 404); // 白名单正则拦截
});

// =====================================================================
// 3. 个人中心 GET /api/profile
// =====================================================================
test('profile 鉴权: 无 token / 坏 token / 过期 token → 401; 文案区分', async () => {
  eq((await get('/api/profile')).status, 401);
  eq((await get('/api/profile')).json?.error, '未登录');
  eq((await get('/api/profile?token=nope')).json?.error, '登录已过期');
  eq((await get('/api/profile?token=tok-expired')).json?.error, '登录已过期');
});

test('profile 初始形态: 0 场 / 1000 分 / unranked / 0 资产 / lastResult=null', async () => {
  const r = await get('/api/profile?token=tok-u1');
  eq(r.status, 200);
  eq(r.headers.get('cache-control'), 'no-store');
  const j = r.json!;
  eq(j.nickname, '甲');
  eq(j.uid, 'U100001');
  eq((j.summary as { matches: number }).matches, 0);
  eq((j.casualSummary as { matches: number }).matches, 0);
  eq(j.history, []);
  eq(j.achievements, []);
  const rating = j.rating as { points: number; tier: string; stars: number };
  eq(rating.points, 1000);
  eq(rating.tier, 'unranked');
  const season = j.season as { id: string; daysLeft: number; daysTotal: number; lastResult: unknown };
  eq(season.id, getCurrentSeason().id);
  eq(season.lastResult, null);
  eq(j.assets, { gold: 0, diamond: 0, owned: [] });
});

// =====================================================================
// 4. 人机对局上报 POST /api/match-local
// =====================================================================
test('match-local: 无 token→401; 非法 result→400; 坏 JSON→500 internal_error', async () => {
  eq((await post('/api/match-local', { result: 'win' })).status, 401);
  eq((await post('/api/match-local', { token: 'tok-u1', result: 'whatever' })).status, 400);
  eq((await post('/api/match-local', { token: 'tok-u1', result: 'whatever' })).json?.error, 'bad_result');
  const bad = await post('/api/match-local', '{not json');
  eq(bad.status, 500);
  eq(bad.json?.error, 'internal_error');
});

test('match-local casual: 只进 casualSummary, 不计排位统计/不入 ELO/不发成就; 给金币钻石', async () => {
  const r = await post('/api/match-local', { token: 'tok-u1', kind: 'casual', mode: '1v1', result: 'win', kills: 2, deaths: 1 });
  eq(r.status, 200);
  eq(r.json?.ok, true);
  eq(r.json?.kind, 'casual');
  eq(r.json?.opponent, 'ai-casual');
  eq(r.json?.rating, null);
  eq(r.json?.assets, { gold: 5400, diamond: 3 }); // 胜利 5000 + 2*200; kills<8 → 3 钻
  const p = (await get('/api/profile?token=tok-u1')).json!;
  eq((p.summary as { matches: number }).matches, 0);
  eq((p.casualSummary as { matches: number }).matches, 1);
  eq((p.rating as { points: number }).points, 1000);
  eq(p.achievements, []); // casual 不触发成就
});

test('match-local ranked ×5: 入排位统计 + 涨分 + 发成就 + 资产累计 (每场 5600 金 3 钻)', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await post('/api/match-local', { token: 'tok-u1', kind: 'ranked', mode: '1v1', result: 'win', kills: 3, deaths: 1, heroId: 'wuxiaojun', duration: 120, damage: 1500 });
    eq(r.status, 200);
    eq(r.json?.opponent, 'ai-ranked');
    ok(typeof r.json?.rating === 'number', 'ranked 应返回新 rating');
  }
  const p = (await get('/api/profile?token=tok-u1')).json!;
  eq((p.summary as { matches: number; wins: number }).matches, 5);
  eq((p.summary as { wins: number }).wins, 5);
  eq((p.casualSummary as { matches: number }).matches, 1); // 之前的 casual 仍单独计
  eq((p.history as unknown[]).length, 6);
  ok((p.rating as { points: number }).points > 1000, '5 连胜应涨分');
  eq((p.rating as { tier: string }).tier !== 'unranked', true);
  ok((p.achievements as unknown[]).length >= 2, '应解锁 初上战场/首胜 等成就');
  eq(p.assets && { gold: (p.assets as { gold: number }).gold, diamond: (p.assets as { diamond: number }).diamond }, { gold: 5400 + 5 * 5600, diamond: 3 + 5 * 3 });
  const hist0 = (p.history as { heroId: string | null; duration: number; damage: number; opponent: string }[])[0];
  eq(hist0.heroId, 'wuxiaojun');
  eq(hist0.duration, 120);
  eq(hist0.damage, 1500);
  eq(hist0.opponent, 'ai-ranked');
});

test('profile 惰性赛季结算: 旧赛季 S 段 → 退 A / 落点 2000 / 发 60 钻 / lastResult 落库', async () => {
  db.setRating(u1.id, 2600); // S 段 (stars 0 → 非精英 S)
  const raw = new Database(dbPath);
  raw.prepare("UPDATE user_ratings SET season_id = 'S3' WHERE user_id = ?").run(u1.id);
  raw.close();
  const beforeDiamond = db.getAssets(u1.id).diamond; // 直接读库: 避免 GET profile 先把结算触发掉
  const p = (await get('/api/profile?token=tok-u1')).json!;
  const rating = p.rating as { points: number; tier: string };
  eq(rating.tier, nextSeasonTier('S')); // S → A
  eq(rating.points, 2000);
  const season = p.season as { id: string; lastResult: { seasonId: string; finalTier: string; nextTier: string; rewardDiamond: number } };
  eq(season.id, getCurrentSeason().id);
  eq(season.lastResult.seasonId, getCurrentSeason().id);
  eq(season.lastResult.finalTier, 'S');
  eq(season.lastResult.nextTier, 'A');
  eq(season.lastResult.rewardDiamond, seasonRewardDiamond('S'));
  eq((p.assets as { diamond: number }).diamond, beforeDiamond + seasonRewardDiamond('S'));
  // 第二次读取幂等: 不再重复发奖
  const p2 = (await get('/api/profile?token=tok-u1')).json!;
  eq((p2.assets as { diamond: number }).diamond, beforeDiamond + seasonRewardDiamond('S'));
  eq((p2.rating as { points: number }).points, 2000);
});

// =====================================================================
// 5. 他人主页 GET /api/user/{id}
// =====================================================================
test('user/{id}: 鉴权 / 非法 id→400 / 不存在→404 / 公开字段不含资产 / self', async () => {
  eq((await get(`/api/user/${u1.id}`)).status, 401);
  eq((await get('/api/user/abc?token=tok-u1')).status, 400);
  eq((await get('/api/user/abc?token=tok-u1')).json?.error, '用户无效');
  eq((await get('/api/user/999999?token=tok-u1')).status, 404);
  eq((await get('/api/user/999999?token=tok-u1')).json?.error, '查无此玩家');
  const self = await get(`/api/user/${u1.id}?token=tok-u1`);
  eq(self.status, 200);
  eq(self.json?.friendState, 'self');
  eq(self.json?.nickname, '甲');
  ok(!('assets' in self.json!) && !('achievements' in self.json!), '他人主页不得暴露资产/成就');
  const other = await get(`/api/user/${u2.id}?token=tok-u1`);
  eq(other.json?.friendState, 'none');
});

// =====================================================================
// 6. 排行榜 GET /api/leaderboard
// =====================================================================
test('leaderboard: 游客可看 me=null; 带 token 返 me; limit 钳制到 [1,100]', async () => {
  const guest = await get('/api/leaderboard');
  eq(guest.status, 200);
  eq(guest.json?.me, null);
  ok(Array.isArray(guest.json?.list), 'list 应为数组');
  eq((guest.json?.season as { id: string }).id, getCurrentSeason().id);
  const mine = await get('/api/leaderboard?token=tok-u1&limit=2');
  const me = mine.json?.me as { userId: number; rank: number; rating: number; tier: { tier: string } };
  eq(me.userId, u1.id);
  eq(me.rank, 1); // 只有 u1 有评分记录
  eq(me.tier.tier, 'A');
  ok((mine.json!.list as unknown[]).length <= 2, 'limit=2 应生效');
  const zero = await get('/api/leaderboard?limit=0');
  eq((zero.json!.list as unknown[]).length, 1); // limit 0 → 钳到 1
});

// =====================================================================
// 7. 好友系统 /api/friends
// =====================================================================
test('friends: 未登录→401; 空列表; 发请求→对方 incoming / 自己 pending; 接受→friend; 删除→空', async () => {
  eq((await get('/api/friends')).status, 401);
  eq((await post('/api/friends', { uid: 'U200002' })).status, 401); // POST 无 token 也从 body/query 取不到
  eq((await get('/api/friends?token=tok-u1')).json, { friends: [], requests: [] });
  eq((await post('/api/friends', { token: 'tok-u1', uid: '' })).status, 400);
  eq((await post('/api/friends', { token: 'tok-u1', uid: 'NOPE999' })).status, 404);
  eq((await post('/api/friends', { token: 'tok-u1', uid: 'U100001' })).json?.status, 'self'); // 加自己
  eq((await post('/api/friends', { token: 'tok-u1', uid: 'U200002' })).json?.status, 'pending');
  eq((await get(`/api/user/${u2.id}?token=tok-u1`)).json?.friendState, 'pending');
  eq((await get(`/api/user/${u1.id}?token=tok-u2`)).json?.friendState, 'incoming');
  // 对方收到的待接受请求
  const reqs = (await get('/api/friends?token=tok-u2')).json!.requests as { userId: number }[];
  eq(reqs.length, 1);
  eq(reqs[0].userId, u1.id);
  // 接受
  eq((await post('/api/friends/accept', { token: 'tok-u2', friendId: u1.id })).json?.ok, true);
  const fl = (await get('/api/friends?token=tok-u1')).json!.friends as { userId: number; online: boolean; tier: string }[];
  eq(fl.length, 1);
  eq(fl[0].userId, u2.id);
  eq(fl[0].online, false); // matchmaking 无在线连接
  eq(typeof fl[0].tier, 'string');
  eq((await get(`/api/user/${u2.id}?token=tok-u1`)).json?.friendState, 'friend');
  eq((await get(`/api/user/${u1.id}?token=tok-u2`)).json?.friendState, 'friend');
  // 非法 friendId
  eq((await post('/api/friends/accept', { token: 'tok-u2', friendId: 'x' })).status, 400);
  eq((await post('/api/friends/remove', { token: 'tok-u2', friendId: 'x' })).status, 400);
  // 未知子路径 → 404 not_found
  eq((await post('/api/friends/zzz', { token: 'tok-u2' })).json?.error, 'not_found');
  // 删除
  eq((await post('/api/friends/remove', { token: 'tok-u1', friendId: u2.id })).json?.ok, true);
  eq(((await get('/api/friends?token=tok-u1')).json!.friends as unknown[]).length, 0);
});

// =====================================================================
// 8. 商城 POST /api/shop/buy
// =====================================================================
test('shop/buy: 未登录→401; 非英雄类→400 unsupported; 余额不足→insufficient; 成功扣 2000; 重复→already_owned', async () => {
  eq((await post('/api/shop/buy', { itemType: 'hero', itemId: 'huyufan' })).status, 401);
  eq((await post('/api/shop/buy', { token: 'tok-u1', itemType: 'skin', itemId: 'x' })).status, 400);
  eq((await post('/api/shop/buy', { token: 'tok-u1', itemType: 'skin', itemId: 'x' })).json, { ok: false, reason: 'unsupported' });
  // 余额不足 (u3 零资产)
  eq((await post('/api/shop/buy', { token: 'tok-u3', itemType: 'hero', itemId: 'huyufan' })).json, { ok: false, reason: 'insufficient' });
  ok(!db.ownsItem(u3.id, 'hero', 'huyufan'), '余额不足不得写入拥有物');
  // 成功
  const before = ((await get('/api/profile?token=tok-u1')).json!.assets) as { gold: number; diamond: number; owned: unknown[] };
  const r = await post('/api/shop/buy', { token: 'tok-u1', itemType: 'hero', itemId: 'huyufan' });
  eq(r.status, 200);
  eq(r.json?.ok, true);
  eq(r.json?.itemType, 'hero');
  eq(r.json?.itemId, 'huyufan');
  eq((r.json?.assets as { gold: number }).gold, before.gold - 2000);
  eq((r.json?.assets as { diamond: number }).diamond, before.diamond);
  ok(db.ownsItem(u1.id, 'hero', 'huyufan'), '应写入拥有物');
  eq((await post('/api/shop/buy', { token: 'tok-u1', itemType: 'hero', itemId: 'huyufan' })).json, { ok: false, reason: 'already_owned' });
  const after = ((await get('/api/profile?token=tok-u1')).json!.assets) as { owned: { item_id: string }[] };
  ok(after.owned.some((o) => o.item_id === 'huyufan'), 'profile.assets.owned 应包含已购英雄');
});

// =====================================================================
// 9. P2P 信令中继 /api/p2p/*
// =====================================================================
test('p2p: create→rooms→join→signal→poll→leave 全链路 + 各错误码', async () => {
  eq((await post('/api/p2p/create', {})).status, 400);
  eq((await post('/api/p2p/create', {})).json?.error, 'bad_hero');
  const c = await post('/api/p2p/create', { mode: '2v2', mapId: 'ring', heroId: 'wuxiaojun' });
  eq(c.status, 200);
  const roomId = c.json!.roomId as string;
  ok(typeof roomId === 'string' && roomId.length > 0, '应返回 roomId');
  const rooms = (await get('/api/p2p/rooms')).json!.rooms as { id: string; mode: string; mapId: string; hostHeroId: string }[];
  const room = rooms.find((x) => x.id === roomId);
  ok(!!room, '房间列表应包含新房间');
  eq(room!.mode, '2v2');
  eq(room!.mapId, 'ring');
  eq(room!.hostHeroId, 'wuxiaojun');
  // join
  eq((await post('/api/p2p/join', { roomId: 'NOPE00', heroId: 'wuxiaojun' })).status, 404);
  eq((await post('/api/p2p/join', { roomId: 'NOPE00', heroId: 'wuxiaojun' })).json?.error, 'room_not_found');
  eq((await post('/api/p2p/join', { roomId })).status, 400);
  const j = await post('/api/p2p/join', { roomId, heroId: 'zhangxuanhao' });
  eq(j.status, 200);
  const g1 = j.json!.peerId as string;
  eq(g1, 'g1');
  // signal: g1 → host
  eq((await post('/api/p2p/signal', { roomId, from: g1, to: 'host' })).status, 400); // 缺 data
  eq((await post('/api/p2p/signal', { roomId, from: g1, to: 'host', data: { sdp: 'offer' } })).json, { ok: true });
  eq((await post('/api/p2p/signal', { roomId, from: g1, to: 'ghost', data: { x: 1 } })).json, { ok: false }); // 目标对端不存在 → 丢弃, ok=false
  // poll
  eq((await get('/api/p2p/poll?roomId=' + roomId)).status, 400);
  const pollHost = await get(`/api/p2p/poll?roomId=${roomId}&peer=host`);
  eq(pollHost.status, 200);
  const msgs = pollHost.json!.messages as { from: string; data: unknown }[];
  eq(msgs.length, 1);
  eq(msgs[0].from, 'g1');
  eq(msgs[0].data, { sdp: 'offer' });
  // 未知房间 poll → 空
  eq((await get('/api/p2p/poll?roomId=NOPE00&peer=host')).json, { messages: [] });
  // leave
  eq((await post('/api/p2p/leave', { roomId, peer: g1 })).json, { ok: true });
  // host 离开 → 房间销毁
  eq((await post('/api/p2p/leave', { roomId, peer: 'host' })).json, { ok: true });
  const after = (await get('/api/p2p/rooms')).json!.rooms as { id: string }[];
  ok(!after.some((x) => x.id === roomId), 'host 离开后房间应销毁');
  // 未知子路径
  const nf = await get('/api/p2p/whatever');
  eq(nf.status, 404);
  eq(nf.json?.error, 'not_found');
});

// =====================================================================
// 10. 静态服务 (static.ts)
// =====================================================================
test('静态: 根路径 index.html → gzip + no-store; hash 资源 → immutable; version.json → no-store', async () => {
  const idx = await get('/');
  eq(idx.status, 200);
  eq(idx.headers.get('content-type'), 'text/html; charset=utf-8');
  eq(idx.headers.get('cache-control'), 'no-store');
  eq(idx.headers.get('content-encoding'), 'gzip'); // fetch 默认带 accept-encoding: gzip
  ok(idx.text.includes('<title>掠锋</title>'), 'gzip 解压后正文应为 index.html');
  const asset = await get('/assets/index-abcdefgh1234.js');
  eq(asset.status, 200);
  eq(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
  eq(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  eq(asset.headers.get('content-encoding'), 'gzip');
  ok(asset.text.startsWith('console.log("hi");'), 'JS 正文一致');
  const asset2 = await get('/assets/index-abcdefgh1234.js'); // 第二次命中 gzip 缓存
  eq(asset2.status, 200);
  eq(asset2.text, asset.text);
  const ver = await get('/version.json');
  eq(ver.status, 200);
  eq(ver.headers.get('cache-control'), 'no-store');
  eq(ver.json, { version: '1.3.38-test' });
});

test('静态: 不存在→404; 目录穿越→403; dist 缺失→503', async () => {
  eq((await get('/nope.txt')).status, 404);
  eq((await get('/assets/')).status, 404); // 目录按 404
  // 目录穿越: 必须用原始 http.request 发未归一化的路径 (fetch/WHATWG URL 会先把 /../ 归一化掉)
  eq((await rawPath('/../secret.txt')).status, 403);
  eq((await rawPath('/assets/../../secret.txt')).status, 403);
  eq((await rawPath('/%zz')).status, 400); // 畸形 URL 编码 → 400 不打崩进程
  const nd = await fetch(`http://127.0.0.1:${portNoDist}/`);
  eq(nd.status, 503);
  ok((await nd.text()).includes('dist 目录不存在'), '503 文案应提示构建');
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
console.log(`\n=== test-http: ${passed}/${cases.length} 通过 ===`);
if (failed.length) { console.log('失败项:', failed.join(' | ')); process.exitCode = 1; }

// 清理
await new Promise<void>((r) => srv.close(() => r()));
await new Promise<void>((r) => srvNoDist.close(() => r()));
db.close();
rmSync(root, { recursive: true, force: true });
