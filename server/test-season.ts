// 赛季结算单测 (v1.3.11): 纯逻辑映射 + DB 惰性结算幂等
// 运行: cd server && npx tsx test-season.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { AuthDb } from './src/db';
import { settleSeasonIfNeeded } from './src/seasonSettle';
import { getCurrentSeason, nextSeasonTier, seasonResetPlan, seasonRewardDiamond, TIER_MIN } from './src/season';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = ''): void {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

// ---------- 纯逻辑 ----------
const cur = getCurrentSeason();
ok('赛季 id 格式 S<n>', /^S\d+$/.test(cur.id), cur.id);
ok('daysLeft 在 0..30', cur.daysLeft >= 0 && cur.daysLeft <= 30, String(cur.daysLeft));
ok('赛季总天数 30', cur.daysTotal === 30);

const map: [string, string][] = [
  ['S', 'A'], ['A+', 'B+'], ['A', 'B'], ['B+', 'C+'], ['B', 'C'],
  ['C+', 'D+'], ['C', 'D'], ['D+', 'D'], ['D', 'D'], ['unranked', 'unranked'],
];
for (const [from, to] of map) ok(`nextSeasonTier ${from}->${to}`, nextSeasonTier(from) === to, nextSeasonTier(from));

ok('奖励 S=60', seasonRewardDiamond('S') === 60);
ok('奖励 unranked=0', seasonRewardDiamond('unranked') === 0);
ok('plan(S) 落点=TIER_MIN[A]', seasonResetPlan('S').nextRating === TIER_MIN['A']);
ok('plan(unranked) 保持原分', seasonResetPlan('unranked').nextRating === null);

// ---------- DB 惰性结算 ----------
const dir = mkdtempSync(join(tmpdir(), 'season-test-'));
const dbPath = join(dir, 'test.db');
const db = new AuthDb(dbPath);
const u = db.createUser({ nickname: 'tester' });

ok('无评分记录不结算', db.settleSeasonIfNeeded(u.id) === null);

for (let i = 0; i < 5; i++) {
  db.recordMatch(u.id, { mode: '1v1', heroId: 'wuxiaojun', result: 'win', kills: 3, deaths: 1, opponent: 'ai-ranked' });
}
db.setRating(u.id, 2600);
for (let i = 0; i < 12; i++) db.applyStar(u.id, 'win');
ok('前置: 当前 S 段', db.tierOf(2600, db.getStar(u.id), db.placementMatches(u.id)).tier === 'S');
ok('前置: 星=12', db.getStar(u.id) === 12);

// 模拟上一赛季: 迁移前老行 season_id 为 NULL, 这里直接改成 'S3'
const raw = new Database(dbPath);
raw.prepare("UPDATE user_ratings SET season_id = 'S3' WHERE user_id = ?").run(u.id);
raw.close();

const s1 = db.settleSeasonIfNeeded(u.id);
ok('结算返回结果', s1 !== null);
ok('结算 S→A', s1?.finalTier === 'S' && s1?.nextTier === 'A', JSON.stringify(s1));
ok('结算奖励 60 钻', s1?.rewardDiamond === 60);
ok('结算后 rating=2000', db.getRating(u.id) === 2000);
ok('结算后星清零', db.getStar(u.id) === 0);
ok('钻石到账 60', db.getAssets(u.id).diamond === 60);
ok('赛季归属=当前赛季', db.getSeasonOf(u.id) === getCurrentSeason().id);

const s2 = db.settleSeasonIfNeeded(u.id);
ok('重复结算返回 null', s2 === null);
ok('重复结算不重复发奖', db.getAssets(u.id).diamond === 60);
ok('getLastSeasonResult 可读', db.getLastSeasonResult(u.id)?.finalTier === 'S');

// 未定级: 保留原分 / 无奖励
const u2 = db.createUser({ nickname: 'unranked' });
db.recordMatch(u2.id, { mode: '1v1', heroId: 'wuxiaojun', result: 'win', kills: 1, deaths: 1, opponent: 'ai-ranked' });
db.setRating(u2.id, 1000);
const raw2 = new Database(dbPath);
raw2.prepare("UPDATE user_ratings SET season_id = 'S3' WHERE user_id = ?").run(u2.id);
raw2.close();
const s3 = db.settleSeasonIfNeeded(u2.id);
ok('未定级不重置', s3?.finalTier === 'unranked' && s3?.nextTier === 'unranked', JSON.stringify(s3));
ok('未定级 rating 保持', db.getRating(u2.id) === 1000);
ok('未定级无奖励', s3?.rewardDiamond === 0 && db.getAssets(u2.id).diamond === 0);

// 存量行 + 本季内更新过评分: 只补标记, 不重置
const u3 = db.createUser({ nickname: 'legacy-recent' });
for (let i = 0; i < 5; i++) db.recordMatch(u3.id, { mode: '1v1', heroId: 'wuxiaojun', result: 'win', kills: 3, deaths: 1, opponent: 'ai-ranked' });
db.setRating(u3.id, 2600); // updated_at = now (>= 本季起点 2026-11-26)
const raw3 = new Database(dbPath);
raw3.prepare("UPDATE user_ratings SET season_id = NULL WHERE user_id = ?").run(u3.id);
raw3.close();
const s4 = db.settleSeasonIfNeeded(u3.id);
ok('本季已开打不重置', s4 === null && db.getRating(u3.id) === 2600);
ok('本季已开打补标记', db.getSeasonOf(u3.id) === getCurrentSeason().id);

// ---------- 事务原子性 (P2 抽出 seasonSettle 后补): 中途失败必须整体回滚 ----------
// 注入在事务最后一步 (发钻石) 抛错的 addCurrency, 断言 rating/星/结算记录/钻石 全部保持原状
{
  const u4 = db.createUser({ nickname: 'rollback' });
  for (let i = 0; i < 5; i++) db.recordMatch(u4.id, { mode: '1v1', heroId: 'wuxiaojun', result: 'win', kills: 3, deaths: 1, opponent: 'ai-ranked' });
  db.setRating(u4.id, 2600);
  for (let i = 0; i < 10; i++) db.applyStar(u4.id, 'win');
  const raw4 = new Database(dbPath);
  raw4.prepare("UPDATE user_ratings SET season_id = 'S3' WHERE user_id = ?").run(u4.id);
  const origErr = console.error;
  console.error = () => { /* 静音预期日志 */ };
  const res = settleSeasonIfNeeded({
    db: raw4,
    getStar: (id) => db.getStar(id),
    placementMatches: (id) => db.placementMatches(id),
    tierOf: (r, s, p) => db.tierOf(r, s, p),
    addCurrency: () => { throw new Error('boom: 注入的资产写入失败'); },
  }, u4.id);
  console.error = origErr;
  raw4.close();
  ok('注入失败 → 返回 null 不抛到调用方', res === null);
  ok('回滚: rating 仍 2600', db.getRating(u4.id) === 2600);
  ok('回滚: 星仍 10', db.getStar(u4.id) === 10);
  ok('回滚: season_id 仍 S3', db.getSeasonOf(u4.id) === 'S3');
  ok('回滚: 无 season_results 记录', db.getLastSeasonResult(u4.id) === null);
  ok('回滚: 钻石仍 0', db.getAssets(u4.id).diamond === 0);
  // 失败之后再用正常路径结算 → 应能正常成功 (证明事务没有留下脏状态)
  const ok2 = db.settleSeasonIfNeeded(u4.id);
  ok('失败后可重新结算成功', ok2?.finalTier === 'S' && ok2?.nextTier === 'A' && db.getAssets(u4.id).diamond === 60, JSON.stringify(ok2));
}

db.close();
rmSync(dir, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
