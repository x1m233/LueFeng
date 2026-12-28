#!/usr/bin/env node
// 掠锋 · schema 只读审计
// 用途: 上线前 / 迁移后核对线上或副本 SQLite 是否与 MIGRATIONS 的预期一致。
// 只读打开 (readonly), 不写库、不建表、不执行迁移。缺失任意表或列 → 退出码 1。
//
// 用法:
//   node tools/audit-schema.mjs                       # 默认审计 server/data/users.db
//   node tools/audit-schema.mjs --db D:/path/users.db # 指定库文件
//   node tools/audit-schema.mjs --server C:/wwwroot/game60/server  # 脚本被拷到别处时指定 server 目录(找 better-sqlite3)
//   node tools/audit-schema.mjs --json                # 机器可读输出
//
// 说明: MIGRATIONS 数组里 13 条是纯注释字符串, 真正的 SQL 只有 26 条, 所以
//       schema_version=39 不代表有 39 步 schema —— 本脚本只认「表 / 列是否存在」, 不认版本号。

import { createRequire } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const argOf = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const asJson = argv.includes('--json');

// better-sqlite3 只在 server 目录下: 依次在 --server / 环境变量 / ../server / cwd / cwd/server 里找
const serverDir = [argOf('--server'), process.env.LUEFENG_SERVER_DIR, resolve(here, '../server'), resolve(process.cwd(), 'server'), process.cwd()]
  .filter(Boolean)
  .find((d) => existsSync(resolve(d, 'node_modules/better-sqlite3/package.json')));
if (!serverDir) {
  console.error('找不到 better-sqlite3：请用 --server 指定 server 目录，或在 --server 指向的位置先 npm install。');
  process.exit(2);
}
const require = createRequire(resolve(serverDir, 'package.json'));
const Database = require('better-sqlite3');

const dbPath = argOf('--db') ?? process.env.AUTH_DB_PATH ?? resolve(serverDir, 'data/users.db');

// 预期 schema: 逐表列出全部列 (与 server/src/db.ts 的 MIGRATIONS 一一对应)
// alter: true = 该列是后期 ALTER TABLE ADD COLUMN 加的, 正是「静默跳过」最容易漏掉的部分
const EXPECTED = {
  users: {
    id: {}, guest_id: {}, account: {}, password_salt: {}, password_hash: {},
    nickname: {}, created_at: {}, last_login_at: {},
    uid: { alter: true }, banned: { alter: true }, avatar: { alter: true },
  },
  sessions: { token: {}, user_id: {}, created_at: {}, expires_at: { alter: true } },
  privileged_uids: { uid: {}, note: {}, created_at: {} },
  match_history: {
    id: {}, user_id: {}, mode: {}, hero_id: {}, result: {}, kills: {}, created_at: {},
    deaths: { alter: true }, opponent: { alter: true }, duration: { alter: true }, damage: { alter: true },
  },
  user_achievements: { user_id: {}, ach_id: {}, unlocked_at: {}, custom: { alter: true } },
  user_ratings: { user_id: {}, rating: {}, updated_at: {}, season_id: { alter: true } },
  friends: { user_id: {}, friend_id: {}, status: {}, created_at: {}, updated_at: {} },
  user_stars: { user_id: {}, stars: {}, updated_at: {} },
  user_assets: { user_id: {}, gold: {}, diamond: {}, updated_at: {} },
  user_owned: { id: {}, user_id: {}, item_type: {}, item_id: {}, acquired_at: {} },
  season_results: {
    user_id: {}, season_id: {}, final_rating: {}, final_tier: {}, next_tier: {},
    reward_diamond: {}, settled_at: {},
  },
};

const problems = [];
const report = { db: dbPath, ok: true, schemaVersion: null, tables: {}, missing: [], extra: [] };

/** 按显示宽度对齐 (中文占 2 格) */
const dw = (s) => [...String(s)].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2e80 ? 2 : 1), 0);
const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - dw(s)));

function emit() {
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (report.missing.length === 0) {
    console.log(`\n通过: ${Object.keys(EXPECTED).length} 张表、全部预期列均存在 (只读检查, 未改动数据库)`);
  } else {
    console.log(`\n失败: ${report.missing.length} 项缺失`);
    for (const m of report.missing) console.log(`  ✗ ${m}`);
    console.log('提示: 缺失列 = 迁移被跳过/半迁移, 上线前必须先补齐再启动新版本。');
  }
}

if (!existsSync(dbPath)) {
  problems.push(`数据库文件不存在: ${dbPath}`);
  report.ok = false;
  report.missing.push(...problems);
  emit();
  process.exit(2);
}

const db = new Database(dbPath, { readonly: true, fileMustExist: true });

try {
  const meta = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const hasSchemaVersion = meta.includes('schema_version');
  if (hasSchemaVersion) {
    const row = db.prepare('SELECT v FROM schema_version').get();
    report.schemaVersion = row?.v ?? null;
  }

  // 额外存在的表 (非预期但不报错, 只提示)
  report.extra = meta.filter((t) => t !== 'schema_version' && !(t in EXPECTED));

  if (!asJson) {
    console.log(`数据库: ${dbPath}`);
    console.log(`大小  : ${(statSync(dbPath).size / 1024).toFixed(1)} KB`);
    console.log(`schema_version = ${report.schemaVersion ?? '(无此表)'}  (仅记录; 迁移条目里有 13 条纯注释, 版本号≠schema 代次)`);
    console.log('');
    console.log(pad('表', 20) + pad('列', 8) + pad('行数', 10) + '状态');
    console.log('-'.repeat(56));
  }

  for (const [table, cols] of Object.entries(EXPECTED)) {
    if (!meta.includes(table)) {
      report.missing.push(`表 ${table}`);
      report.tables[table] = { exists: false };
      if (!asJson) console.log(pad(table, 20) + pad('-', 8) + pad('-', 10) + '✗ 缺表');
      continue;
    }
    const actual = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    const missingCols = Object.keys(cols).filter((c) => !actual.includes(c));
    const extraCols = actual.filter((c) => !(c in cols));
    const rows = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
    report.tables[table] = { exists: true, rows, missingColumns: missingCols, extraColumns: extraCols };
    if (missingCols.length) {
      for (const c of missingCols) report.missing.push(`${table}.${c} 列`);
      if (!asJson) console.log(pad(table, 20) + pad(actual.length, 8) + pad(rows, 10) + `✗ 缺列: ${missingCols.join(', ')}`);
    } else if (!asJson) {
      const note = extraCols.length ? `✓ (另有未登记列: ${extraCols.join(', ')})` : '✓';
      console.log(pad(table, 20) + pad(actual.length, 8) + pad(rows, 10) + note);
    }
  }

  if (hasSchemaVersion && report.schemaVersion == null) {
    report.missing.push('schema_version 表为空 (SELECT v 无行)');
  }

  report.ok = report.missing.length === 0;
} finally {
  db.close();
}

emit();
process.exit(report.ok ? 0 : 1);