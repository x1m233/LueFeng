// 迁移守卫单测 (v1.3.39): 结构化 MIGRATIONS + 失败即抛 + ADD COLUMN 判重 + 迁移后断言
// 运行: cd server && npx tsx test-migrate.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { AuthDb, MIGRATIONS, type Migration } from './src/db';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = ''): void {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
const throws = (fn: () => unknown): Error | null => {
  try { fn(); return null; } catch (e) { return e as Error; }
};

const dir = mkdtempSync(join(tmpdir(), 'migrate-test-'));
const sqlVersionOf = (path: string): number => {
  const raw = new Database(path, { readonly: true });
  const v = (raw.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined)?.v ?? 0;
  raw.close();
  return v;
};
const schemaCookie = (path: string): number => {
  const raw = new Database(path, { readonly: true });
  const v = (raw.pragma('schema_version', { simple: true }) as number);
  raw.close();
  return v;
};
const tableNames = (path: string): string[] => {
  const raw = new Database(path, { readonly: true });
  const rows = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
  raw.close();
  return rows.map((r) => r.name);
};

// ---------- 清单结构 ----------
ok('MIGRATIONS 长度保持 39', MIGRATIONS.length === 39, String(MIGRATIONS.length));
ok('建表条目 11 张', MIGRATIONS.filter((m) => m.tables?.length).length === 11);
ok('加列条目 10 条', MIGRATIONS.filter((m) => m.addsColumn).length === 10);
ok('注释占位条目 13 条', MIGRATIONS.filter((m) => m.note && !m.sql).length === 13);

// ---------- T1 空库全新迁移 ----------
const p1 = join(dir, 'fresh.db');
const db1 = new AuthDb(p1);
ok('T1 空库迁移到 39', sqlVersionOf(p1) === 39, String(sqlVersionOf(p1)));
ok('T1 表数 = 11 业务 + schema_version', tableNames(p1).length === 12, tableNames(p1).join(','));
ok('T1 assertSchema 通过', throws(() => db1.assertSchema()) === null);
{
  const raw = new Database(p1, { readonly: true });
  const cols = (raw.prepare('PRAGMA table_info(user_ratings)').all() as { name: string }[]).map((c) => c.name);
  raw.close();
  ok('T1 user_ratings.season_id 存在', cols.includes('season_id'), cols.join(','));
}

// ---------- T2 二次构造零 DDL (schema cookie 不变) ----------
const cookieBefore = schemaCookie(p1);
db1.close();
const db2 = new AuthDb(p1);
const cookieAfter = schemaCookie(p1);
ok('T2 二次构造 PRAGMA schema_version 不变 (零 DDL)', cookieBefore === cookieAfter, `${cookieBefore} -> ${cookieAfter}`);
ok('T2 二次构造后版本仍 39', sqlVersionOf(p1) === 39);
db2.close();

// ---------- T3 注入失败 → 整体回滚 + 抛出 ----------
const p3 = join(dir, 'inject-fresh.db');
const bad = (at: number, m?: Migration): Migration[] => [
  ...MIGRATIONS.slice(0, at),
  m ?? { sql: 'ALTER TABLE table_not_exists ADD COLUMN x TEXT' },
  ...MIGRATIONS.slice(at + 1),
];
const e3 = throws(() => new AuthDb(p3, { migrations: bad(20) }));
ok('T3 空库迁移失败会抛错 (不再静默跳过)', e3 !== null && /no such table/i.test(e3!.message), e3?.message ?? 'no throw');
ok('T3 失败后 schema_version 无行 (整体回滚)', sqlVersionOf(p3) === 0);
ok('T3 失败后不残留半迁移表 (users 不存在)', !tableNames(p3).includes('users'), tableNames(p3).join(','));

// 已迁移到中途的库: 37 条已到位, 第 38 条失败 → 版本号停在 37, 不产生 season_results
const p3b = join(dir, 'inject-partial.db');
const db3b = new AuthDb(p3b, { migrations: MIGRATIONS.slice(0, 37) });
db3b.close();
ok('T3b 前置: 中途库版本=37', sqlVersionOf(p3b) === 37);
const e3b = throws(() => new AuthDb(p3b, { migrations: bad(37) }));
ok('T3b 中途失败会抛错', e3b !== null, e3b?.message ?? 'no throw');
ok('T3b 中途失败版本号停 37 (不推进)', sqlVersionOf(p3b) === 37, String(sqlVersionOf(p3b)));
ok('T3b 中途失败 season_results 不存在', !tableNames(p3b).includes('season_results'));

// ---------- T4 版本号落后但列已存在 → 守卫跳过, 不报 duplicate column ----------
const p4 = join(dir, 'guard.db');
const db4 = new AuthDb(p4);
db4.close();
{
  const raw = new Database(p4);
  raw.prepare('UPDATE schema_version SET v = 30').run();
  raw.close();
}
let db4b: AuthDb | undefined;
let e4: Error | null = null;
try { db4b = new AuthDb(p4); } catch (e) { e4 = e as Error; }
ok('T4 版本落后且列已存在时不报错', e4 === null, e4?.message ?? '');
db4b?.close();
ok('T4 迁移完成版本回到 39', sqlVersionOf(p4) === 39, String(sqlVersionOf(p4)));
{
  const raw = new Database(p4, { readonly: true });
  const cols = (raw.prepare('PRAGMA table_info(match_history)').all() as { name: string }[]).map((c) => c.name);
  raw.close();
  ok('T4 守卫未误删/重复列 (duration 仅一列)', cols.filter((c) => c === 'duration').length === 1, cols.join(','));
}

// ---------- T5 半迁移检测: 版本=39 但列被删 → 断言抛错拒绝启动 ----------
const p5 = join(dir, 'half.db');
const db5 = new AuthDb(p5);
db5.close();
{
  const raw = new Database(p5);
  raw.exec('ALTER TABLE user_ratings DROP COLUMN season_id');
  raw.close();
}
const e5 = throws(() => new AuthDb(p5));
ok('T5 版本号=39 但缺列 → 抛错拒绝启动', e5 !== null && /user_ratings\.season_id/.test(e5!.message), e5?.message ?? 'no throw');

// ---------- T6 降级保护: 版本号大于清单长度 → 拒绝启动 ----------
const p6 = join(dir, 'downgrade.db');
const db6 = new AuthDb(p6);
db6.close();
{
  const raw = new Database(p6);
  raw.prepare('UPDATE schema_version SET v = 99').run();
  raw.close();
}
const e6 = throws(() => new AuthDb(p6));
ok('T6 schema_version > 清单长度 → 拒绝启动', e6 !== null && /代码比数据库旧/.test(e6!.message), e6?.message ?? 'no throw');

rmSync(dir, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);