// WebSocket 大厅 / 房间 / 匹配 / 对局收尾端到端测试 (覆盖 matchmaking.ts + room.ts — 此前无任何自动化测试)
// 进程内真实 http.Server + WebSocketServer + setupGateway + 临时 sqlite 库:
//   1v1 建房→加入→match_start(双方视角)→state 快照(seq 递增/视角翻转)
//   掉线判负→match_end→match_history / user_ratings / 资产掉落落库→会话清理可立刻再建房
//   2v2 建房等待→room_update→离开→空槽回填→人数不足不开局
//   快速匹配 1v1(取消队列/自动配对/地图取首位/英雄分配) · 快速匹配 2v2(四人成局/me 视角/红队掉线判负/ELO)
//   非法英雄/不存在房间/已开局房间 错误码
// 运行: cd server && npx tsx test-ws-room.ts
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
import { PROTOCOL_VERSION } from '../src/net/protocol';

const root = mkdtempSync(join(tmpdir(), 'lf-room-'));
const dbPath = join(root, 'data', 'users.db');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- 进程内起栈 ----------
let db: AuthDb;
let mm: Matchmaking;
let srv: Server;
let wss: WebSocketServer;
let wsUrl = '';
async function startStack(): Promise<void> {
  db = new AuthDb(dbPath);
  const auth = new AuthService(db);
  mm = new Matchmaking(auth, db);
  srv = createServer((_req, res) => { res.writeHead(404); res.end(); });
  wss = new WebSocketServer({ server: srv, path: '/ws', maxPayload: 16 * 1024 });
  setupGateway(wss, mm, auth);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  wsUrl = `ws://127.0.0.1:${(srv.address() as AddressInfo).port}/ws`;
}
async function stopStack(): Promise<void> {
  for (const c of wss.clients) { try { c.terminate(); } catch { /* */ } }
  await new Promise<void>((r) => wss.close(() => r()));
  await new Promise<void>((r) => srv.close(() => r()));
  mm.dispose();
  db.close();
}

// ---------- 测试用小架子 ----------
const cases: { name: string; fn: () => Promise<void> }[] = [];
function test(name: string, fn: () => Promise<void>): void { cases.push({ name, fn }); }
function eq(actual: unknown, expected: unknown, msg?: string): void {
  try { assert.deepEqual(actual, expected, msg); } catch {
    throw new Error(msg ?? `期望 ${JSON.stringify(expected)}, 实际 ${JSON.stringify(actual)}`);
  }
}
function ok(cond: unknown, msg = '断言失败'): void { if (!cond) throw new Error(msg); }

// ---------- WS 客户端 ----------
type Msg = Record<string, any> & { type: string };
interface Client {
  send: (o: unknown) => void;
  wait: (type: string, timeout?: number, pred?: (m: Msg) => boolean) => Promise<Msg>;
  has: (type: string, pred?: (m: Msg) => boolean) => boolean;
  drain: () => void;
  close: () => void;
  closed: boolean;
}
const allClients: Client[] = [];
function mkClient(): Client {
  const ws = new WebSocket(wsUrl);
  const queue: Msg[] = [];
  const waiters: { pred: (m: Msg) => boolean; res: (m: Msg) => void }[] = [];
  let closed = false;
  ws.on('message', (d) => {
    let m: Msg;
    try { m = JSON.parse(String(d)) as Msg; } catch { return; }
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) { const w = waiters.splice(i, 1)[0]; w.res(m); } else queue.push(m);
  });
  ws.on('close', () => { closed = true; });
  ws.on('error', () => { /* close 随后到达 */ });
  const match = (type: string, pred?: (m: Msg) => boolean) => (m: Msg) => m.type === type && (!pred || pred(m));
  return {
    get closed() { return closed; },
    send: (o) => ws.send(JSON.stringify(o)),
    close: () => { try { ws.close(); } catch { /* */ } },
    has: (type, pred) => queue.some(match(type, pred)),
    drain: () => { queue.length = 0; },
    wait: (type, timeout = 5000, pred) => new Promise((res, rej) => {
      const p = match(type, pred);
      const qi = queue.findIndex(p);
      if (qi >= 0) return res(queue.splice(qi, 1)[0]);
      const t = setTimeout(() => {
        const wi = waiters.findIndex((w) => w.pred === p);
        if (wi >= 0) waiters.splice(wi, 1);
        rej(new Error(`等 ${type} 超时 (队列里有: ${[...new Set(queue.map((m) => m.type))].join(',') || '空'})`));
      }, timeout);
      waiters.push({ pred: p, res: (m) => { clearTimeout(t); res(m); } });
    }),
  };
}
let tokenSeq = 0;
/** 建一个已登录账号 + 已鉴权 + 已 join 大厅的客户端 */
async function player(nickname: string, heroId = 'wuxiaojun'): Promise<{ c: Client; userId: number; name: string }> {
  void heroId;
  const token = `tok-${++tokenSeq}-${Date.now()}`;
  const { id } = db.insertRegisteredUser(`u_${token}`, 'salt', 'hash', nickname, Date.now());
  db.createSession(token, id, Date.now() + 3600_000);
  const c = mkClient();
  allClients.push(c);
  await sleep(50);
  c.send({ type: 'auth', token });
  const a = await c.wait('auth_ok');
  eq(a.userId, id, '鉴权 userId 应为该账号');
  c.send({ type: 'join', name: nickname });
  const w = await c.wait('welcome');
  eq(w.name, nickname);
  eq(w.protocolVersion, PROTOCOL_VERSION);
  return { c, userId: id, name: nickname };
}
async function closeAll(): Promise<void> {
  for (const c of allClients) if (!c.closed) c.close();
  await sleep(140);
}
const raw = (() => { let r: Database.Database | null = null; return () => { if (!r) r = new Database(dbPath, { readonly: true }); return r; }; })();

// =====================================================================
// 1. 1v1 建房 → 加入 → 开局 → 双方视角 match_start + state 快照
// =====================================================================
test('1v1 建房/加入: room_created → room_joined → match_start(双方视角互换) → state 快照 seq 递增、蓝红视角正确', async () => {
  const a = await player('甲');
  const b = await player('乙');
  a.c.send({ type: 'create_room', mapId: 'standard', heroId: 'wuxiaojun', mode: '1v1' });
  const rc = await a.c.wait('room_created');
  eq(rc.mode, '1v1');
  const roomId = String(rc.roomId);
  ok(/^\d+$/.test(roomId), 'roomId 应为数字串');
  a.c.drain(); b.c.drain();

  b.c.send({ type: 'join_room', roomId, heroId: 'huyufan' });
  const rj = await b.c.wait('room_joined');
  eq(rj.playerIndex, 1);
  eq(rj.mode, '1v1');

  const sa = await a.c.wait('match_start');
  eq(sa.mode, '1v1'); eq(sa.mapId, 'standard');
  eq(sa.playerHeroId, 'wuxiaojun'); eq(sa.enemyHeroId, 'huyufan'); eq(sa.enemyName, '乙');
  const sb = await b.c.wait('match_start');
  eq(sb.playerHeroId, 'huyufan'); eq(sb.enemyHeroId, 'wuxiaojun'); eq(sb.enemyName, '甲');

  // 快照: 32Hz, 取连续两个 state 校验 seq 递增与字段结构
  const s1 = await a.c.wait('state');
  const s2 = await a.c.wait('state');
  eq(s1.mode, '1v1');
  ok(s2.seq > s1.seq, 'seq 应递增');
  ok(s1.snapshot.player && s1.snapshot.enemy, 'snapshot 应含 player/enemy');
  ok(typeof s1.snapshot.player.pos.x === 'number' && typeof s1.snapshot.player.pos.y === 'number', 'player.pos 应为数值坐标');
  ok(s1.snapshot.player.hp > 0 && s1.snapshot.enemy.hp > 0, '开局双方应存活');
  eq(s1.snapshot.playerKills, 0); eq(s1.snapshot.enemyKills, 0);
  ok(s1.snapshot.timeLeft > 290 && s1.snapshot.timeLeft <= 300, 'timeLeft 应接近 300');
  ok(Array.isArray(s1.snapshot.pickups), 'snapshot 应带 pickups');
  // 红方视角: player=红方英雄, enemy=蓝方英雄
  const rb = await b.c.wait('state');
  ok(typeof rb.snapshot.player.pos.x === 'number', '红方 snapshot.player 有效');
  // 红蓝出生点不同 (标准图左右两侧)
  ok(Math.abs(s1.snapshot.player.pos.x - rb.snapshot.player.pos.x) > 50, '双方出生点应不同');
  await closeAll();
});

// =====================================================================
// 2. 掉线判负 → match_end → 战绩 / 天梯 ELO / 资产掉落落库 → 会话清理
// =====================================================================
test('掉线判负: 红方断开 → 蓝方收 match_end(winner=player) → 战绩/ELO/金币落库 → 蓝方可立刻再建房', async () => {
  const a = await player('胜者');
  const b = await player('掉线者');
  a.c.send({ type: 'create_room', mapId: 'standard', heroId: 'liuzezhong' });
  const roomId = String((await a.c.wait('room_created')).roomId);
  b.c.send({ type: 'join_room', roomId, heroId: 'wanghaozhe' });
  await a.c.wait('match_start');
  await b.c.wait('match_start');
  await sleep(80);
  b.c.close();
  const end = await a.c.wait('match_end', 4000);
  eq(end.mode, '1v1');
  eq(end.winner, 'player');
  eq(end.playerKills, 0); eq(end.enemyKills, 0);

  // 等落库完成 (match_end 在 onEnd 之前发送)
  await sleep(120);
  const rows = raw().prepare('SELECT user_id, mode, hero_id, result, kills, deaths, opponent FROM match_history WHERE user_id IN (?, ?) ORDER BY user_id').all(a.userId, b.userId) as
    { user_id: number; mode: string; hero_id: string; result: string; kills: number; deaths: number; opponent: string }[];
  eq(rows.length, 2, '双方都应写入 match_history');
  const ra = rows.find((r) => r.user_id === a.userId)!;
  const rb = rows.find((r) => r.user_id === b.userId)!;
  eq(ra.result, 'win'); eq(ra.mode, '1v1'); eq(ra.hero_id, 'liuzezhong'); eq(ra.opponent, 'human');
  eq(rb.result, 'lose'); eq(rb.mode, '1v1'); eq(rb.hero_id, 'wanghaozhe');

  // 天梯: 默认 1000, K=32 → 胜者 >1000, 负者 <1000, 总和守恒 2000
  const rateA = db.getRating(a.userId), rateB = db.getRating(b.userId);
  ok(rateA > 1000, `胜者应涨分, 实际 ${rateA}`);
  ok(rateB < 1000, `负者应扣分, 实际 ${rateB}`);
  eq(Math.round(rateA + rateB), 2000, '零和: 双方分数和应保持 2000');
  ok(db.getAssets(a.userId).gold > 0, '胜者应获得对局金币掉落');

  // 会话清理: 胜者同一连接可立刻再建房
  a.c.send({ type: 'create_room', mapId: 'ring', heroId: 'huyufan' });
  const rc2 = await a.c.wait('room_created', 3000);
  eq(rc2.mode, '1v1');
  await closeAll();
});

// =====================================================================
// 3. 2v2 建房等待: room_update 广播 / 离开 / 空槽回填 / 不满员不开局
// =====================================================================
test('2v2 建房等待: room_update 人数变化、离开后空槽回填 slot=1、未满 4 人不发 match_start', async () => {
  const a = await player('房主');
  const b = await player('过客');
  const c = await player('补位');
  a.c.send({ type: 'create_room', mapId: 'ring', heroId: 'wuxiaojun', mode: '2v2' });
  const rc = await a.c.wait('room_created');
  eq(rc.mode, '2v2');
  const roomId = String(rc.roomId);
  const u0 = await a.c.wait('room_update');
  eq(u0.players.length, 1); eq(u0.players[0].slot, 0);

  b.c.send({ type: 'join_room', roomId, heroId: 'huyufan' });
  const rj = await b.c.wait('room_joined');
  eq(rj.playerIndex, 1);
  const u1 = await a.c.wait('room_update');
  eq(u1.players.length, 2);
  eq(u1.players.map((p: any) => p.heroId).sort(), ['huyufan', 'wuxiaojun']);
  ok(!a.c.has('match_start') && !b.c.has('match_start'), '2 人不应开局');

  // 过客离开 → 房主收到人数回到 1 的 room_update
  b.c.send({ type: 'leave_room' });
  const u2 = await a.c.wait('room_update', 3000, (m) => m.players.length === 1);
  eq(u2.players[0].slot, 0);

  // 补位加入 → 应回填到空槽 1 (而非槽 2)
  c.c.send({ type: 'join_room', roomId, heroId: 'wanghaozhe' });
  const rj2 = await c.c.wait('room_joined');
  eq(rj2.playerIndex, 1, '离开后的空槽应被回填');
  const u3 = await a.c.wait('room_update');
  eq(u3.players.length, 2);
  await sleep(150);
  ok(!c.c.has('match_start'), '3 人仍未满 4 人, 不应开局');
  await closeAll();
});

// =====================================================================
// 4. 快速匹配 1v1: 取消队列 / 自动配对 / 地图取首位 / 非法英雄
// =====================================================================
test('快速匹配 1v1: cancel_queue 生效; 两人入队自动开局(地图取首名, 英雄按各自选择); 非法英雄报 bad_hero', async () => {
  const a = await player('排队甲');
  const b = await player('排队乙');
  const c = await player('排队丙');
  a.c.send({ type: 'queue', heroId: 'not_a_hero', mapId: 'standard' });
  eq((await a.c.wait('error')).code, 'bad_hero');

  b.c.send({ type: 'queue', heroId: 'zhangxuanhao', mapId: 'standard' });
  await b.c.wait('queueing');
  b.c.send({ type: 'cancel_queue' });
  await b.c.wait('queue_cancelled');

  a.c.send({ type: 'queue', heroId: 'wuxiaojun', mapId: 'epoch', mode: '1v1' });
  await a.c.wait('queueing');
  await sleep(80);
  c.c.send({ type: 'queue', heroId: 'liuzezhong', mapId: 'canyon', mode: '1v1' });
  await c.c.wait('queueing');

  // 自动建房开局: 房主=a (首位入队), 地图取 a 的 epoch
  await a.c.wait('room_created');
  const cj = await c.c.wait('room_joined');
  eq(cj.playerIndex, 1);
  const sa = await a.c.wait('match_start');
  const sc = await c.c.wait('match_start');
  eq(sa.mapId, 'epoch'); eq(sc.mapId, 'epoch');
  eq(sa.playerHeroId, 'wuxiaojun'); eq(sa.enemyHeroId, 'liuzezhong');
  eq(sc.playerHeroId, 'liuzezhong'); eq(sc.enemyHeroId, 'wuxiaojun');
  await closeAll();
});

// =====================================================================
// 5. 快速匹配 2v2: 四人成局 / me 视角 / 红队掉线判负 / ELO 双方队伍
// =====================================================================
test('快速匹配 2v2: 四人入队成局 → match_start(heroes/me) + state(2v2 快照) → 红队一人掉线 → 蓝队胜、战绩 4 条', async () => {
  const ps = [await player('蓝0'), await player('蓝1'), await player('红0'), await player('红1')];
  const heroes = ['wuxiaojun', 'huyufan', 'zhangxuanhao', 'wanghaozhe'];
  for (let i = 0; i < 3; i++) {
    ps[i].c.send({ type: 'queue', heroId: heroes[i], mapId: 'ring', mode: '2v2' });
    await ps[i].c.wait('queueing');
  }
  await sleep(60);
  // 前 3 人入队后不应开局
  for (let i = 0; i < 3; i++) ok(!ps[i].c.has('match_start'), `第 ${i + 1} 人入队时不应开局`);
  ps[3].c.send({ type: 'queue', heroId: heroes[3], mapId: 'ring', mode: '2v2' });
  await ps[3].c.wait('queueing');
  // 第 4 人入队才是满员瞬间; 等待每个人各自的 match_start
  for (let i = 0; i < 4; i++) {
    const ms = await ps[i].c.wait('match_start', 4000);
    eq(ms.mode, '2v2'); eq(ms.mapId, 'ring'); eq(ms.me, i, `玩家 ${i} 的 me 应等于自己的槽位`);
    eq(ms.heroes.length, 4);
    eq(ms.heroes.map((h: any) => h.heroId), heroes);
    eq(ms.heroes.map((h: any) => h.team), ['blue', 'blue', 'red', 'red']);
    eq(ms.heroes.map((h: any) => h.slot), [0, 1, 2, 3]);
  }
  for (let i = 0; i < 4; i++) {
    const s = await ps[i].c.wait('state', 4000);
    eq(s.mode, '2v2');
    ok(s.snap2v2 && s.snap2v2.me === i, 'snap2v2.me 应为个人视角');
    eq(s.snap2v2.heroes.length, 4);
    eq(s.snap2v2.teamScores, [0, 0]);
    ok(s.seq >= 1 && s.snap2v2.timeLeft > 290, 'seq/timeLeft 正常');
  }
  // 红队 红0 (槽 2) 掉线 → 其余 3 人收到 match_end winner='blue'
  ps[2].c.close();
  for (const i of [0, 1, 3]) {
    const end = await ps[i].c.wait('match_end', 4000);
    eq(end.mode, '2v2'); eq(end.winner, 'blue');
    ok(Array.isArray(end.teamScores) && Array.isArray(end.totalDamage) && Array.isArray(end.kills), 'match_end 应带 teamScores/totalDamage/kills');
  }
  await sleep(150);
  const ids = ps.map((p) => p.userId);
  const rows = raw().prepare(`SELECT user_id, result, mode, hero_id FROM match_history WHERE user_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as
    { user_id: number; result: string; mode: string; hero_id: string }[];
  eq(rows.length, 4, '4 名登录玩家都应写入战绩');
  const res = ids.map((id) => rows.find((r) => r.user_id === id)!.result);
  eq(res, ['win', 'win', 'lose', 'lose']);
  ok(rows.every((r) => r.mode === '2v2'), '模式应为 2v2');
  // ELO: 蓝队涨、红队跌, 四人和 ≈ 4000
  const r0 = db.getRating(ids[0]), r2 = db.getRating(ids[2]);
  ok(r0 > 1000 && r2 < 1000, `蓝队应涨/红队应跌, 实际 ${r0}/${r2}`);
  eq(Math.round(ids.reduce((s, id) => s + db.getRating(id), 0)), 4000, '零和: 四人和应保持 4000');
  await closeAll();
});

// =====================================================================
// 6. 房间错误码
// =====================================================================
test('错误码: join_room 不存在 → room_not_found; join_room 已开局 → room_not_found; create_room bad_hero → bad_hero', async () => {
  const a = await player('房主丙');
  const b = await player('路人丙');
  a.c.send({ type: 'join_room', roomId: '9999', heroId: 'wuxiaojun' });
  eq((await a.c.wait('room_not_found')).type, 'room_not_found');
  a.c.send({ type: 'create_room', mapId: 'standard', heroId: 'nope' });
  eq((await a.c.wait('error')).code, 'bad_hero');

  a.c.send({ type: 'create_room', mapId: 'standard', heroId: 'wuxiaojun', mode: '1v1' });
  const roomId = String((await a.c.wait('room_created')).roomId);
  b.c.send({ type: 'join_room', roomId, heroId: 'huyufan' });
  await a.c.wait('match_start');
  await b.c.wait('match_start');
  const c = await player('迟到丙');
  c.c.send({ type: 'join_room', roomId, heroId: 'wuxiaojun' });
  eq((await c.c.wait('room_not_found')).type, 'room_not_found');
  await closeAll();
});

// ---------- 跑 ----------
await startStack();
let passed = 0;
const failed: string[] = [];
for (const c of cases) {
  try {
    await c.fn();
    passed++;
    console.log('PASS', c.name);
  } catch (e) {
    const msg = e instanceof Error ? (e.message || e.name) : String(e);
    failed.push(c.name);
    console.log('FAIL', c.name, '\n    ' + msg.split('\n').slice(0, 8).join('\n    '));
  }
}
console.log(`\n=== test-ws-room: ${passed}/${cases.length} 通过 ===`);
if (failed.length) { console.log('失败项:', failed.join(' | ')); process.exitCode = 1; }

await closeAll();
await stopStack();
raw().close();
for (let i = 0; i < 5; i++) {
  try { rmSync(root, { recursive: true, force: true }); break; } catch { await sleep(300); }
}