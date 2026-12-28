// 账号系统数据库层 (v1.0.0, AI-05)
// better-sqlite3 同步 API — ws 单线程事件循环内无并发问题
// 表: users (游客/账号 + 持久昵称 + scrypt 加盐哈希) / sessions (token)
// 铁律: 密码只存 salt+hash, 任何日志/报错不得打印密码明文
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { getCurrentSeason, seasonResetPlan, TIER_MIN } from './season';

export interface UserRow {
  id: number;
  guestId: string | null;
  account: string | null;
  uid: string | null;
  banned: number;
  avatar: string | null;
  passwordSalt: string | null;
  passwordHash: string | null;
  nickname: string;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface SessionRow {
  token: string;
  userId: number;
  createdAt: number;
  expiresAt: number | null;
}

/** 赛季结算结果 (惰性结算一次; 个人中心展示「上赛季结算」) */
export interface SeasonSettlement {
  seasonId: string;
  finalTier: string;
  nextTier: string;
  rewardDiamond: number;
}

/** 单条迁移: 纯注释条目只有 note; 要执行的条目带 sql; 建表/加列在条目上声明 tables / addsColumn
 *  (迁移后断言 + ADD COLUMN 守卫都读这份声明, 不从 SQL 字符串里反解表名/列名) */
export interface Migration {
  /** 文档说明 (仅注释, 不执行) */
  note?: string;
  /** 要执行的 SQL (可含多条语句); 缺省 = 仅注释占位 */
  sql?: string;
  /** 本步新建的表 (CREATE TABLE IF NOT EXISTS, 供迁移后断言) */
  tables?: string[];
  /** 本步新增的列; SQLite 无 ADD COLUMN IF NOT EXISTS → 执行前用 pragma table_info 判重 */
  addsColumn?: { table: string; column: string };
}

/** 建表语句 + 迁移钩子: 未来加表/加列在此追加 (按 schema_version 递增执行)
 *  条目总数必须保持 39: 线上库 schema_version 已是 39, 改长度会让新旧库版本号不可比 */
export const MIGRATIONS: Migration[] = [
  // v1: 初始账号系统
  { sql: `CREATE TABLE IF NOT EXISTS users (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    guest_id       TEXT UNIQUE,
    account        TEXT UNIQUE,
    password_salt  TEXT,
    password_hash  TEXT,
    nickname       TEXT NOT NULL DEFAULT '',
    created_at     INTEGER NOT NULL,
    last_login_at  INTEGER
  )`, tables: ['users'] },
  { sql: `CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL
  )`, tables: ['sessions'] },
  { sql: `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_users_account ON users(account)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_users_guest ON users(guest_id)` },
  { note: '-- v2: uid 系统 (绑定后分配 5-16 位展示 ID) + 特权 uid 名单 + 封禁' },
  { sql: `ALTER TABLE users ADD COLUMN uid TEXT`, addsColumn: { table: 'users', column: 'uid' } },
  { sql: `ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0`, addsColumn: { table: 'users', column: 'banned' } },
  { sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_uid ON users(uid)` },
  { sql: `CREATE TABLE IF NOT EXISTS privileged_uids (
    uid        TEXT PRIMARY KEY,
    note       TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`, tables: ['privileged_uids'] },
  { note: '-- v3: 头像系统 (相对路径 avatars/{userId}.{ext})' },
  { sql: `ALTER TABLE users ADD COLUMN avatar TEXT`, addsColumn: { table: 'users', column: 'avatar' } },
  { note: '-- v4: token 过期 (expires_at, 滑动续期)' },
  { sql: `ALTER TABLE sessions ADD COLUMN expires_at INTEGER`, addsColumn: { table: 'sessions', column: 'expires_at' } },
  { note: '-- v5: 战绩系统 (对局历史 + 成就解锁)' },
  { sql: `CREATE TABLE IF NOT EXISTS match_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    mode       TEXT NOT NULL,
    hero_id    TEXT,
    result     TEXT NOT NULL,
    kills      INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`, tables: ['match_history'] },
  { sql: `CREATE INDEX IF NOT EXISTS idx_match_history_user ON match_history(user_id, created_at)` },
  { sql: `CREATE TABLE IF NOT EXISTS user_achievements (
    user_id     INTEGER NOT NULL REFERENCES users(id),
    ach_id      TEXT NOT NULL,
    unlocked_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, ach_id)
  )`, tables: ['user_achievements'] },
  { note: '-- v6: 天梯 ELO (user_ratings 表, 默认 1000, K=32)' },
  { sql: `CREATE TABLE IF NOT EXISTS user_ratings (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id),
    rating     INTEGER NOT NULL DEFAULT 1000,
    updated_at INTEGER NOT NULL
  )`, tables: ['user_ratings'] },
  { note: '-- v7: 好友系统 (friends 表; pending=待对方接受, accepted=已成好友)' },
  { sql: `CREATE TABLE IF NOT EXISTS friends (
    user_id    INTEGER NOT NULL REFERENCES users(id),
    friend_id  INTEGER NOT NULL REFERENCES users(id),
    status     TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER,
    PRIMARY KEY (user_id, friend_id)
  )`, tables: ['friends'] },
  { note: '-- v8: K·D 统计 (match_history 加 deaths 列, 默认 0)' },
  { sql: `ALTER TABLE match_history ADD COLUMN deaths INTEGER NOT NULL DEFAULT 0`, addsColumn: { table: 'match_history', column: 'deaths' } },
  { note: '-- v9: 人机对局对手类型 (match_history 加 opponent 列: human=真人 / ai-casual=匹配人机 / ai-ranked=排位人机; 默认 human 保证老数据归真人)' },
  { sql: `ALTER TABLE match_history ADD COLUMN opponent TEXT NOT NULL DEFAULT 'human'`, addsColumn: { table: 'match_history', column: 'opponent' } },
  { note: '-- v10: 管理员自定义成就 (user_achievements 加 custom 列存 JSON {title,icon,desc}; 预定义成就该列为 NULL)' },
  { sql: `ALTER TABLE user_achievements ADD COLUMN custom TEXT`, addsColumn: { table: 'user_achievements', column: 'custom' } },
  { note: '-- v11: S 段加星机制 (user_stars 表存独立星数; rating≥2400 时赢+1输-1, 掉星可降段)' },
  { sql: `CREATE TABLE IF NOT EXISTS user_stars (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id),
    stars      INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`, tables: ['user_stars'] },
  { note: '-- v12: 玩家资产 (货币 + 拥有物; 资产/收集表, 金币常规/钻石荣誉)' },
  { sql: `CREATE TABLE IF NOT EXISTS user_assets (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id),
    gold       INTEGER NOT NULL DEFAULT 0,
    diamond    INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`, tables: ['user_assets'] },
  { sql: `CREATE TABLE IF NOT EXISTS user_owned (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    item_type   TEXT NOT NULL,
    item_id     TEXT NOT NULL,
    acquired_at INTEGER NOT NULL,
    UNIQUE(user_id, item_type, item_id)
  )`, tables: ['user_owned'] },
  { note: '-- v13: 对局记录详情 (match_history 加 duration/damage 列, 默认 0; 供个人中心点开详情)' },
  { sql: `ALTER TABLE match_history ADD COLUMN duration INTEGER NOT NULL DEFAULT 0`, addsColumn: { table: 'match_history', column: 'duration' } },
  { sql: `ALTER TABLE match_history ADD COLUMN damage INTEGER NOT NULL DEFAULT 0`, addsColumn: { table: 'match_history', column: 'damage' } },
  { note: '-- v14: 赛季结算 (user_ratings.season_id 记录评分所属赛季; season_results 记录每季结算成绩与奖励)' },
  { sql: `ALTER TABLE user_ratings ADD COLUMN season_id TEXT`, addsColumn: { table: 'user_ratings', column: 'season_id' } },
  { sql: `CREATE TABLE IF NOT EXISTS season_results (
    user_id        INTEGER NOT NULL REFERENCES users(id),
    season_id      TEXT NOT NULL,
    final_rating   INTEGER NOT NULL,
    final_tier     TEXT NOT NULL,
    next_tier      TEXT NOT NULL,
    reward_diamond INTEGER NOT NULL DEFAULT 0,
    settled_at     INTEGER NOT NULL,
    PRIMARY KEY (user_id, season_id)
  )`, tables: ['season_results'] },
];

export interface AuthDbOptions {
  /** 仅测试用: 覆盖迁移清单 (注入失败 / 截断用例); 生产不传 = 用 MIGRATIONS */
  migrations?: Migration[];
}

export class AuthDb {
  private db: Database.Database;
  private readonly migrations: Migration[];

  constructor(dbPath: string, opts: AuthDbOptions = {}) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.migrations = opts.migrations ?? MIGRATIONS;
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('foreign_keys = ON');
      this.db.exec(`CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)`);
      const done = (this.db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined)?.v ?? 0;
      this.migrate(done);
      this.assertSchema();
    } catch (e) {
      this.db.close(); // 先关句柄再抛: 不让半开连接占着库文件, 也保证调用方收到原始异常
      throw e;
    }
  }

  /** 逐条迁移 (整段一个事务): 任一步失败 → 整体回滚 + 原样抛出 → 进程启动失败
   *  旧实现 catch 吞异常后仍 UPDATE schema_version, 失败被记成「已迁移」, 半迁移留给运行时炸 */
  private migrate(done: number): void {
    if (done > this.migrations.length) {
      throw new Error(`[migrate] schema_version=${done} 大于迁移清单长度 ${this.migrations.length}: 代码比数据库旧, 拒绝启动`);
    }
    const run = this.db.transaction(() => {
      for (let i = done; i < this.migrations.length; i++) {
        const m = this.migrations[i];
        if (m.sql) {
          // ADD COLUMN 守卫: 列已存在 (版本号落后 / 手工补过列) → 跳过这条, 不重复 ALTER
          const already = m.addsColumn ? this.hasColumn(m.addsColumn.table, m.addsColumn.column) : false;
          if (!already) this.db.exec(m.sql);
        }
        this.db.prepare('UPDATE schema_version SET v = ?').run(i + 1);
      }
      // 空库首迁: 循环里的 UPDATE 没有行可改 → 这里补一行最终版本号
      const cur = this.db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined;
      if (!cur) this.db.prepare('INSERT INTO schema_version (v) VALUES (?)').run(this.migrations.length);
    });
    run();
  }

  /** 迁移后逐表逐列断言: 迁移条目声明的表 / 列有一个不存在就抛错拒绝启动 (防「版本号到了但列没建」的半迁移) */
  assertSchema(): void {
    const missing: string[] = [];
    for (const m of this.migrations) {
      for (const t of m.tables ?? []) if (!this.hasTable(t)) missing.push(`表 ${t}`);
      if (m.addsColumn && !this.hasColumn(m.addsColumn.table, m.addsColumn.column)) missing.push(`列 ${m.addsColumn.table}.${m.addsColumn.column}`);
    }
    if (missing.length > 0) throw new Error(`[migrate] schema 不完整, 拒绝启动, 缺失: ${missing.join(', ')}`);
  }

  private hasTable(table: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  }

  private hasColumn(table: string, column: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
    return cols.some((c) => c.name === column);
  }

  /** 创建游客用户 (guestId 可为空 → 服务器签发随机 id) */
  createUser(opts: { guestId?: string | null; nickname?: string }): UserRow {
    const now = Date.now();
    const r = this.db
      .prepare('INSERT INTO users (guest_id, account, password_salt, password_hash, nickname, created_at) VALUES (?, NULL, NULL, NULL, ?, ?)')
      .run(opts.guestId ?? null, opts.nickname ?? '', now);
    return this.getUser(Number(r.lastInsertRowid))!;
  }

  getUser(id: number): UserRow | null {
    const r = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | { id: number; guest_id: string | null; account: string | null; uid: string | null; banned: number; avatar: string | null; password_salt: string | null; password_hash: string | null; nickname: string; created_at: number; last_login_at: number | null }
      | undefined;
    if (!r) return null;
    return { id: r.id, guestId: r.guest_id, account: r.account, uid: r.uid, banned: r.banned, avatar: r.avatar, passwordSalt: r.password_salt, passwordHash: r.password_hash, nickname: r.nickname, createdAt: r.created_at, lastLoginAt: r.last_login_at };
  }

  findByGuestId(guestId: string): UserRow | null {
    const r = this.db.prepare('SELECT id FROM users WHERE guest_id = ?').get(guestId) as { id: number } | undefined;
    return r ? this.getUser(r.id) : null;
  }

  findByAccount(account: string): UserRow | null {
    const r = this.db.prepare('SELECT id FROM users WHERE account = ?').get(account) as { id: number } | undefined;
    return r ? this.getUser(r.id) : null;
  }

  /** uid 登录支持: 按展示 uid 精确查用户 */
  findByUid(uid: string): UserRow | null {
    const r = this.db.prepare('SELECT id FROM users WHERE uid = ?').get(uid) as { id: number } | undefined;
    return r ? this.getUser(r.id) : null;
  }

  /** uid 字符集: 普通玩家随机生成用安全集 (去 I/L/O/0/1 防混淆); 自定义 uid (管理员) 已放开全字母数字 */
  private static readonly UID_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  private randomUid(): string {
    for (let i = 0; i < 20; i++) {
      let s = '';
      for (let j = 0; j < 8; j++) s += AuthDb.UID_CHARS[Math.floor(Math.random() * AuthDb.UID_CHARS.length)];
      if (!this.db.prepare('SELECT 1 FROM users WHERE uid = ?').get(s)) return s;
    }
    throw new Error('uid 生成碰撞过多');
  }

  /** 分配 uid (绑定账号时): 特权名单未分配项 FIFO 优先, 否则随机; 已有 uid 幂等返回 */
  assignUid(userId: number): string {
    const row = this.db.prepare('SELECT uid FROM users WHERE id = ?').get(userId) as { uid: string | null } | undefined;
    if (row?.uid) return row.uid;
    const reserved = this.db
      .prepare('SELECT p.uid FROM privileged_uids p LEFT JOIN users u ON u.uid = p.uid WHERE u.uid IS NULL ORDER BY p.created_at LIMIT 1')
      .get() as { uid: string } | undefined;
    const uid = reserved?.uid ?? this.randomUid();
    this.db.prepare('UPDATE users SET uid = ? WHERE id = ?').run(uid, userId);
    return uid;
  }

  // ===== 封禁 =====
  isBanned(userId: number): boolean {
    const r = this.db.prepare('SELECT banned FROM users WHERE id = ?').get(userId) as { banned: number } | undefined;
    return r?.banned === 1;
  }
  setBanned(userId: number, banned: boolean): void {
    this.db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned ? 1 : 0, userId);
  }

  // ===== 特权 uid 名单 (管理后台) =====
  listPrivilegedUids(): { uid: string; note: string; createdAt: number; used: boolean }[] {
    const rows = this.db
      .prepare('SELECT p.uid, p.note, p.created_at, (u.uid IS NOT NULL) AS used FROM privileged_uids p LEFT JOIN users u ON u.uid = p.uid ORDER BY p.created_at')
      .all() as { uid: string; note: string; created_at: number; used: number }[];
    return rows.map((r) => ({ uid: r.uid, note: r.note, createdAt: r.created_at, used: r.used === 1 }));
  }
  addPrivilegedUid(uid: string, note: string): boolean {
    try {
      this.db.prepare('INSERT INTO privileged_uids (uid, note, created_at) VALUES (?, ?, ?)').run(uid.toUpperCase(), note, Date.now());
      return true;
    } catch {
      return false; // 已存在
    }
  }
  removePrivilegedUid(uid: string): void {
    this.db.prepare('DELETE FROM privileged_uids WHERE uid = ?').run(uid.toUpperCase());
  }

  // ===== 用户列表 (管理后台; 不含密码字段) =====
  /** 用户总数 (管理后台状态用) */
  countUsers(): number {
    return (this.db.prepare('SELECT COUNT(*) c FROM users').get() as { c: number }).c;
  }

  listUsers(opts: { search?: string; limit: number; offset: number }): { rows: UserRow[]; total: number } {
    const q = opts.search ? '%' + opts.search + '%' : null;
    const cond = q ? 'WHERE nickname LIKE ? OR account LIKE ? OR uid LIKE ?' : '';
    const params: unknown[] = q ? [q, q, q] : [];
    const total = (this.db.prepare(`SELECT COUNT(*) c FROM users ${cond}`).get(...params) as { c: number }).c;
    const rows = this.db
      .prepare(`SELECT * FROM users ${cond} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, opts.limit, opts.offset) as (UserRow & { password_salt: string | null; password_hash: string | null })[];
    return { rows, total };
  }

  /** 游客升级/绑定账号: 写 account + salt/hash (幂等检查在 auth 层) */
  setAccount(userId: number, account: string, salt: string, hash: string, nickname?: string): void {
    this.db.prepare('UPDATE users SET account = ?, password_salt = ?, password_hash = ?, nickname = COALESCE(?, nickname) WHERE id = ?').run(account, salt, hash, nickname ?? null, userId);
  }

  /** v1.3 注册: 直接建号, 账号=uid 合并 (uid 即登录账号), 返回新用户 id */
  insertRegisteredUser(account: string, salt: string, hash: string, nickname: string | undefined, now: number): { id: number } {
    const r = this.db
      .prepare('INSERT INTO users (guest_id, account, password_salt, password_hash, nickname, uid, created_at) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
      .run(account, salt, hash, nickname ?? '', account, now);
    return { id: Number(r.lastInsertRowid) };
  }

  setNickname(userId: number, nickname: string): void {
    this.db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nickname, userId);
  }

  /** 头像 (相对路径 avatars/{userId}.{ext}; null=未设置) */
  setAvatar(userId: number, avatar: string | null): void {
    this.db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, userId);
  }

  /** 修改展示 uid (管理后台自定义; 唯一性校验在 admin 层) */
  setUid(userId: number, uid: string): void {
    this.db.prepare('UPDATE users SET uid = ? WHERE id = ?').run(uid, userId);
  }

  /** 删除用户全部子表数据 (sessions + v5 战绩/成就) — 须在删 users 前调用 (外键约束) */
  private deleteUserChildren(userId: number): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM match_history WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM user_achievements WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM user_ratings WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM friends WHERE user_id = ? OR friend_id = ?').run(userId, userId);
    this.db.prepare('DELETE FROM user_owned WHERE user_id = ?').run(userId);
    // user_assets 仅一行(主键=user_id), 删用户可直接删; 若无行则忽略
    this.db.prepare('DELETE FROM user_assets WHERE user_id = ?').run(userId);
  }

  /** 删除用户档案: 用户 + 全部会话 + v5 战绩/成就; 返回原头像相对路径 (供 admin 清理头像文件) */
  deleteUser(userId: number): string | null {
    const u = this.getUser(userId);
    this.deleteUserChildren(userId);
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    return u?.avatar ?? null;
  }

  /** 重置密码 (管理后台): 写新 salt+hash */
  setPassword(userId: number, salt: string, hash: string): void {
    this.db.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, userId);
  }

  /** 清理游客孤儿数据 (v1.2.1): 未绑定账号 且 最后活跃超过 cutoff 的游客行 → 删行+会话; 返回头像路径供文件清理 */
  cleanupOrphanGuests(olderThanMs: number): { removed: number; avatars: string[] } {
    const cutoff = Date.now() - olderThanMs;
    const rows = this.db
      .prepare('SELECT id, avatar FROM users WHERE account IS NULL AND COALESCE(last_login_at, created_at) < ?')
      .all(cutoff) as { id: number; avatar: string | null }[];
    for (const r of rows) {
      this.deleteUserChildren(r.id);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(r.id);
    }
    return { removed: rows.length, avatars: rows.filter((r) => r.avatar?.startsWith('avatars/')).map((r) => r.avatar!) };
  }

  touchLogin(userId: number): void {
    this.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), userId);
  }

  createSession(token: string, userId: number, expiresAt: number): void {
    this.db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(token, userId, Date.now(), expiresAt);
  }

  findSession(token: string): SessionRow | null {
    const r = this.db.prepare('SELECT * FROM sessions WHERE token = ?').get(token) as
      | { token: string; user_id: number; created_at: number; expires_at: number | null }
      | undefined;
    return r ? { token: r.token, userId: r.user_id, createdAt: r.created_at, expiresAt: r.expires_at } : null;
  }

  /** 滑动续期: 活跃使用时刷新过期时间 */
  touchSessionExpiry(token: string, expiresAt: number): void {
    this.db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(expiresAt, token);
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  /** 清理过期 session (防 sessions 表无限增长; 调用方定时执行) */
  deleteExpiredSessions(): number {
    const r = this.db.prepare('DELETE FROM sessions WHERE expires_at IS NOT NULL AND expires_at < ?').run(Date.now());
    return r.changes;
  }

  /** 踢旧会话: 同一用户新登录/注册时旧 token 全部失效 */
  deleteUserSessions(userId: number): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  close(): void {
    this.db.close();
  }

  // ===== 战绩系统 (v5) =====

  /** 写一局对局历史 (战绩系统; result: win|lose|draw) — v13 加 duration/damage */
  recordMatch(userId: number, opts: { mode: '1v1' | '2v2'; heroId: string | null; result: 'win' | 'lose' | 'draw'; kills: number; deaths: number; opponent?: 'human' | 'ai-casual' | 'ai-ranked'; duration?: number; damage?: number }): void {
    const opp = opts.opponent ?? 'human';
    this.db
      .prepare('INSERT INTO match_history (user_id, mode, hero_id, result, kills, deaths, opponent, duration, damage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, opts.mode, opts.heroId ?? null, opts.result, Math.max(0, Math.floor(opts.kills)), Math.max(0, Math.floor(opts.deaths ?? 0)), opp, Math.max(0, Math.floor(opts.duration ?? 0)), Math.max(0, Math.floor(opts.damage ?? 0)), Date.now());
  }

  /** 近 N 场对局历史 (倒序) — v9 带 opponent; v13 带 duration/damage 供详情 */
  getMatchHistory(userId: number, limit = 20): { mode: string; heroId: string | null; result: string; kills: number; deaths: number; opponent: string; duration: number; damage: number; createdAt: number }[] {
    const rows = this.db
      .prepare('SELECT mode, hero_id, result, kills, deaths, opponent, duration, damage, created_at FROM match_history WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit) as { mode: string; hero_id: string | null; result: string; kills: number; deaths: number; opponent: string; duration: number; damage: number; created_at: number }[];
    return rows.map((r) => ({ mode: r.mode, heroId: r.hero_id, result: r.result, kills: r.kills, deaths: r.deaths, opponent: r.opponent, duration: r.duration, damage: r.damage, createdAt: r.created_at }));
  }

  /** 战绩汇总 (核心数据圆环/数值用; 只统计已结束对局) */
  getMatchSummary(userId: number): { matches: number; wins: number; losses: number; draws: number; kills: number; deaths: number; kd: number; winRate: number; avgKills: number } {
    // v9: 只统计真人对局 + 排位人机; 匹配人机(ai-casual)纯休闲不入数据统计(K/D/胜率等)
    const r = this.db
      .prepare(`SELECT COUNT(*) matches,
        SUM(CASE WHEN result = 'win' THEN 1 ELSE 0 END) wins,
        SUM(CASE WHEN result = 'lose' THEN 1 ELSE 0 END) losses,
        SUM(CASE WHEN result = 'draw' THEN 1 ELSE 0 END) draws,
        SUM(kills) kills,
        SUM(deaths) deaths
        FROM match_history WHERE user_id = ? AND opponent IN ('human', 'ai-ranked')`)
      .get(userId) as { matches: number; wins: number | null; losses: number | null; draws: number | null; kills: number | null; deaths: number | null };
    const m = r.matches;
    const wins = r.wins ?? 0;
    const kills = r.kills ?? 0;
    const deaths = r.deaths ?? 0;
    return {
      matches: m,
      wins,
      losses: r.losses ?? 0,
      draws: r.draws ?? 0,
      kills,
      deaths,
      kd: deaths > 0 ? kills / deaths : kills, // K·D: 无死亡则击沙特判
      winRate: m > 0 ? wins / m : 0,
      avgKills: m > 0 ? kills / m : 0,
    };
  }

  /** 匹配(休闲)对局汇总 (v1.3.33): 与排位统计分开 — 单独统计 ai-casual, 不混入排位 K/D/胜率 */
  getCasualSummary(userId: number): { matches: number; wins: number; losses: number; draws: number; kills: number; deaths: number; kd: number; winRate: number; avgKills: number } {
    const r = this.db
      .prepare(`SELECT COUNT(*) matches,
        SUM(CASE WHEN result = 'win' THEN 1 ELSE 0 END) wins,
        SUM(CASE WHEN result = 'lose' THEN 1 ELSE 0 END) losses,
        SUM(CASE WHEN result = 'draw' THEN 1 ELSE 0 END) draws,
        SUM(kills) kills,
        SUM(deaths) deaths
        FROM match_history WHERE user_id = ? AND opponent = 'ai-casual'`)
      .get(userId) as { matches: number; wins: number | null; losses: number | null; draws: number | null; kills: number | null; deaths: number | null };
    const m = r.matches;
    const wins = r.wins ?? 0;
    const kills = r.kills ?? 0;
    const deaths = r.deaths ?? 0;
    return {
      matches: m,
      wins,
      losses: r.losses ?? 0,
      draws: r.draws ?? 0,
      kills,
      deaths,
      kd: deaths > 0 ? kills / deaths : kills,
      winRate: m > 0 ? wins / m : 0,
      avgKills: m > 0 ? kills / m : 0,
    };
  }

  /** 计算 5 连胜 (用于成就; 从近到远扫描) */
  private currentWinStreak(userId: number): number {
    const rows = this.db.prepare('SELECT result FROM match_history WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(userId) as { result: string }[];
    let streak = 0;
    for (const r of rows) {
      if (r.result === 'win') streak++;
      else if (r.result === 'lose') break;
      // draw: 不断连胜亦不清零 (连续获胜夹平局仍算连续)
    }
    return streak;
  }

  /** 成就判定 (在 recordMatch 后调用): 写入新达成成就, 返回本次新增 + 全部已达成 */
  evaluateAchievements(userId: number): { newly: AchievementDef[]; unlocked: AchievementDef[] } {
    const s = this.getMatchSummary(userId);
    const streak = this.currentWinStreak(userId);
    const met = new Set<string>();
    if (s.matches >= 1) met.add('first_match');
    if (s.wins >= 1) met.add('first_win');
    if (s.wins >= 10) met.add('wins_10');
    if (s.wins >= 50) met.add('wins_50');
    if (s.matches >= 100) met.add('matches_100');
    if (streak >= 5) met.add('streak_5');

    const already = new Set(
      (this.db.prepare('SELECT ach_id FROM user_achievements WHERE user_id = ?').all(userId) as { ach_id: string }[]).map((r) => r.ach_id),
    );
    const now = Date.now();
    const newly: AchievementDef[] = [];
    for (const def of ACHIEVEMENTS) {
      if (met.has(def.id) && !already.has(def.id)) {
        this.db.prepare('INSERT INTO user_achievements (user_id, ach_id, unlocked_at) VALUES (?, ?, ?)').run(userId, def.id, now);
        newly.push(def);
      }
    }
    const unlocked = ACHIEVEMENTS.filter((a) => met.has(a.id)).map((a) => ({
      ...a,
      unlockedAt: already.has(a.id)
        ? (this.db.prepare('SELECT unlocked_at FROM user_achievements WHERE user_id = ? AND ach_id = ?').get(userId, a.id) as { unlocked_at: number }).unlocked_at
        : now,
    }));
    return { newly, unlocked };
  }

  /** 全部已达成成就 (个人数据 tab 展示) — v10 支持管理员自定义成就 (custom 列 JSON) */
  listAchievements(userId: number): (AchievementDef & { unlockedAt: number; custom?: boolean })[] {
    const rows = this.db
      .prepare('SELECT ach_id, unlocked_at, custom FROM user_achievements WHERE user_id = ? ORDER BY unlocked_at DESC')
      .all(userId) as { ach_id: string; unlocked_at: number; custom: string | null }[];
    const predefined = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));
    return rows.map((r) => {
      // 自定义成就: custom 列存 JSON {title, icon, desc}; 预定义从 ACHIEVEMENTS 查
      if (r.custom) {
        try {
          const meta = JSON.parse(r.custom) as { title?: string; icon?: string; desc?: string };
          return { id: r.ach_id, title: meta.title ?? '自定义成就', icon: meta.icon ?? '🎖️', desc: meta.desc ?? '管理员授予', unlockedAt: r.unlocked_at, custom: true };
        } catch { /* custom 字段损坏则回落预定义 */ }
      }
      const p = predefined.get(r.ach_id);
      return p ? { ...p, unlockedAt: r.unlocked_at } : { id: r.ach_id, title: r.ach_id, icon: '🎖️', desc: '管理员授予', unlockedAt: r.unlocked_at, custom: true };
    });
  }

  // ===== 好友系统 (v7) =====

  /** 发起/接收好友请求 (from→to); 若 to 已请求 from 则自动接受; 返回状态 */
  sendFriendRequest(fromId: number, toId: number): 'pending' | 'accepted' | 'self' | 'already' {
    if (fromId === toId) return 'self';
    const now = Date.now();
    const exists = this.db.prepare('SELECT status FROM friends WHERE user_id = ? AND friend_id = ?').get(fromId, toId) as { status: string } | undefined;
    if (exists) return exists.status === 'accepted' ? 'already' : 'pending';
    const reverse = this.db.prepare('SELECT status FROM friends WHERE user_id = ? AND friend_id = ?').get(toId, fromId) as { status: string } | undefined;
    if (reverse && reverse.status === 'pending') {
      this.db.prepare("UPDATE friends SET status = 'accepted', updated_at = ? WHERE user_id = ? AND friend_id = ?").run(now, toId, fromId);
      this.db.prepare("INSERT INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'accepted', ?)").run(fromId, toId, now);
      return 'accepted';
    }
    this.db.prepare("INSERT INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'pending', ?)").run(fromId, toId, now);
    return 'pending';
  }

  /** 好友列表 (accepted 双向): 含对方 uid/nickname/avatar + 当前段位 */
  listFriends(userId: number): { userId: number; uid: string | null; nickname: string; avatar: string | null; rating: number }[] {
    const rows = this.db
      .prepare(
        `SELECT u.id, u.uid, u.nickname, u.avatar,
           COALESCE((SELECT r.rating FROM user_ratings r WHERE r.user_id = u.id), 1000) AS rating
         FROM friends f JOIN users u ON u.id = CASE WHEN f.user_id = ? THEN f.friend_id ELSE f.user_id END
         WHERE (f.user_id = ? OR f.friend_id = ?) AND f.status = 'accepted'
         GROUP BY u.id, u.uid, u.nickname, u.avatar
         ORDER BY u.nickname`
      )
      .all(userId, userId, userId) as { id: number; uid: string | null; nickname: string; avatar: string | null; rating: number }[];
    return rows.map((r) => ({ userId: r.id, uid: r.uid, nickname: r.nickname, avatar: r.avatar, rating: r.rating }));
  }

  /** 收到的待处理好友请求 (别人请求我) */
  listFriendRequests(userId: number): { userId: number; uid: string | null; nickname: string }[] {
    const rows = this.db
      .prepare(
        `SELECT u.id, u.uid, u.nickname FROM friends f JOIN users u ON u.id = f.user_id WHERE f.friend_id = ? AND f.status = 'pending' ORDER BY f.created_at DESC`
      )
      .all(userId) as { id: number; uid: string | null; nickname: string }[];
    return rows.map((r) => ({ userId: r.id, uid: r.uid, nickname: r.nickname }));
  }

  /** 接受好友请求 (fromId 申请 + userId 接受; 幂等建反向 accepted) */
  acceptFriend(userId: number, fromId: number): boolean {
    const now = Date.now();
    const r = this.db
      .prepare("UPDATE friends SET status = 'accepted', updated_at = ? WHERE user_id = ? AND friend_id = ? AND status = 'pending'")
      .run(now, fromId, userId);
    if (r.changes === 0) return false;
    this.db
      .prepare("INSERT INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'accepted', ?) ON CONFLICT(user_id, friend_id) DO UPDATE SET status = 'accepted', updated_at = excluded.updated_at")
      .run(userId, fromId, now);
    return true;
  }

  /** 删除好友 (清双向行, 幂等) */
  removeFriend(userId: number, friendId: number): void {
    this.db.prepare('DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(userId, friendId, friendId, userId);
  }

  // ===== 天梯 ELO (v6) =====

  /** 当前评分 (无记录返回初始 1000) */
  getRating(userId: number): number {
    const r = this.db.prepare('SELECT rating FROM user_ratings WHERE user_id = ?').get(userId) as { rating: number } | undefined;
    return r?.rating ?? 1000;
  }

  /** 当前 S 段星数 (无记录返回 0; 可负, 掉星可降段) */
  getStar(userId: number): number {
    const r = this.db.prepare('SELECT stars FROM user_stars WHERE user_id = ?').get(userId) as { stars: number } | undefined;
    return r?.stars ?? 0;
  }

  /** S 段加星结算 (v11): 仅当前 rating ≥2400 时累计 — 胜+1 负-1 平0; 星数为负表示已跌出 S 段 */
  applyStar(userId: number, result: 'win' | 'lose' | 'draw'): number {
    const cur = this.getRating(userId);
    if (cur < 2400) return this.getStar(userId); // 未到 S 段不累计
    const delta = result === 'win' ? 1 : result === 'lose' ? -1 : 0;
    const next = this.getStar(userId) + delta;
    const now = Date.now();
    this.db
      .prepare('INSERT INTO user_stars (user_id, stars, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET stars = excluded.stars, updated_at = excluded.updated_at')
      .run(userId, next, now);
    return next;
  }

  // ============================================================
  //  玩家资产 (v12): 货币(金币/钻石) + 拥有物(英雄/皮肤/装饰)
  // ============================================================

  /** 读币 (无记录返回 0) */
  getAssets(userId: number): { gold: number; diamond: number } {
    const r = this.db.prepare('SELECT gold, diamond FROM user_assets WHERE user_id = ?').get(userId) as { gold: number; diamond: number } | undefined;
    return { gold: r?.gold ?? 0, diamond: r?.diamond ?? 0 };
  }

  /** 加币 (goldDelta/diamondDelta 可为负, 但不允许扣到负) — 返回最新余额 */
  addCurrency(userId: number, goldDelta: number, diamondDelta = 0): { gold: number; diamond: number } {
    const cur = this.getAssets(userId);
    const gold = Math.max(0, cur.gold + goldDelta);
    const diamond = Math.max(0, cur.diamond + diamondDelta);
    const now = Date.now();
    this.db.prepare('INSERT INTO user_assets (user_id, gold, diamond, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET gold = excluded.gold, diamond = excluded.diamond, updated_at = excluded.updated_at')
      .run(userId, gold, diamond, now);
    return { gold, diamond };
  }

  /** 用户拥有物列表 (全部 item_type) */
  listOwned(userId: number): { item_type: string; item_id: string; acquired_at: number }[] {
    return this.db.prepare('SELECT item_type, item_id, acquired_at FROM user_owned WHERE user_id = ?').all(userId) as { item_type: string; item_id: string; acquired_at: number }[];
  }

  /** 是否已拥有某物 */
  ownsItem(userId: number, itemType: string, itemId: string): boolean {
    const r = this.db.prepare('SELECT 1 FROM user_owned WHERE user_id = ? AND item_type = ? AND item_id = ?').get(userId, itemType, itemId);
    return !!r;
  }

  /** 写入拥有物 (幂等: 已拥有跳过; 成功/已存在均返回是否新增) */
  addOwned(userId: number, itemType: string, itemId: string): boolean {
    if (this.ownsItem(userId, itemType, itemId)) return false;
    this.db.prepare('INSERT INTO user_owned (user_id, item_type, item_id, acquired_at) VALUES (?, ?, ?, ?)').run(userId, itemType, itemId, Date.now());
    return true;
  }

  /** 对局结算资产掉落 (v1.3.3): 胜负+击杀 → 金币; 胜利/高击杀给少量钻石(荣誉向, 非充值) — 返回新增资产 */
  rewardMatch(userId: number, result: 'win' | 'lose' | 'draw', kills: number): { gold: number; diamond: number } {
    const k = Math.max(0, kills);
    let gold = 0, diamond = 0;
    // v1.3.3b 金币大幅上调: 打完一局即得 3k~7k (胜利基准 5k, 1~2 局可攒够一个英雄)
    if (result === 'win') { gold = 5000 + k * 200; diamond = k >= 8 ? 8 : 3; }
    else if (result === 'draw') { gold = 4000 + k * 150; diamond = k >= 5 ? 3 : 1; }
    else { gold = 3000 + k * 100; diamond = 1; }
    return this.addCurrency(userId, gold, diamond);
  }

  /** 商城购买 (扣币 + 写拥有物, 事务) — 余额不足返 null, 成功返最新余额 */
  buyItem(userId: number, itemType: string, itemId: string, goldCost: number, diamondCost: number): { gold: number; diamond: number } | null {
    const cur = this.getAssets(userId);
    if (cur.gold < goldCost || cur.diamond < diamondCost) return null;
    const buy = this.db.transaction(() => {
      this.addCurrency(userId, -goldCost, -diamondCost);
      this.addOwned(userId, itemType, itemId);
    });
    buy();
    return this.getAssets(userId);
  }

  // ===== 赛季结算 (v1.3.38) =====

  /** 用户当前评分所属赛季 (无评分记录返回 null) */
  getSeasonOf(userId: number): string | null {
    const r = this.db.prepare('SELECT season_id FROM user_ratings WHERE user_id = ?').get(userId) as { season_id: string | null } | undefined;
    return r?.season_id ?? null;
  }

  /** 惰性赛季结算 (每人每赛季一次): 新赛季首次触达时按缓冲规则重置段位 + 发荣誉奖励
   *  规则: D~S 统一退 2 档 (S→A、A→B、…、C→D, D/D+ 退到底 D); 未定级保留不动
   *  幂等: 已是当前赛季 / 无评分记录 → 返回 null, 不重复发奖 */
  settleSeasonIfNeeded(userId: number): SeasonSettlement | null {
    const season = getCurrentSeason();
    const seasonId = season.id;
    const row = this.db.prepare('SELECT rating, season_id, updated_at FROM user_ratings WHERE user_id = ?').get(userId) as { rating: number; season_id: string | null; updated_at: number } | undefined;
    if (!row) return null;                        // 未打过排位: 无评分可结算
    if (row.season_id === seasonId) return null;  // 本赛季已结算
    // 存量数据 (season_id 为空): 若评分在本赛季内更新过, 说明玩家本季已开打 → 只补标记, 不重置不惩罚
    if (row.season_id == null && row.updated_at >= season.start) {
      this.db.prepare('UPDATE user_ratings SET season_id = ? WHERE user_id = ?').run(seasonId, userId);
      return null;
    }
    const stars = this.getStar(userId);
    const placement = this.placementMatches(userId);
    const finalTier = this.tierOf(row.rating, stars, placement).tier;
    const plan = seasonResetPlan(finalTier); // 纯逻辑: 目标段位 / 落点分数 / 钻石奖励
    const nextTier = plan.nextTier;
    const reward = plan.reward;
    const nextRating = plan.nextRating == null ? row.rating : plan.nextRating;
    const now = Date.now();
    const tx = this.db.transaction(() => {
      this.db.prepare('UPDATE user_ratings SET rating = ?, season_id = ?, updated_at = ? WHERE user_id = ?').run(nextRating, seasonId, now, userId);
      this.db.prepare('UPDATE user_stars SET stars = 0, updated_at = ? WHERE user_id = ?').run(now, userId);
      this.db.prepare(
        'INSERT OR REPLACE INTO season_results (user_id, season_id, final_rating, final_tier, next_tier, reward_diamond, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(userId, seasonId, row.rating, finalTier, nextTier, reward, now);
      if (reward > 0) this.addCurrency(userId, 0, reward);
    });
    try { tx(); } catch { return null; }
    return { seasonId, finalTier, nextTier, rewardDiamond: reward };
  }

  /** 最近一次赛季结算结果 (个人中心展示; 无记录返回 null) */
  getLastSeasonResult(userId: number): SeasonSettlement | null {
    const r = this.db
      .prepare('SELECT season_id, final_tier, next_tier, reward_diamond FROM season_results WHERE user_id = ? ORDER BY settled_at DESC LIMIT 1')
      .get(userId) as { season_id: string; final_tier: string; next_tier: string; reward_diamond: number } | undefined;
    return r ? { seasonId: r.season_id, finalTier: r.final_tier, nextTier: r.next_tier, rewardDiamond: r.reward_diamond } : null;
  }

  /** 在线排行榜: 按 ELO 降序取前 limit 名 (仅含必段位用户) + 返回全榜名次映射 */
  getLeaderboard(limit: number): { rank: number; userId: number; nickname: string; uid: string | null; rating: number; tier: string; stars: number; elite: string | null }[] {
    const rows = this.db
      .prepare(
        `SELECT u.id AS userId, u.nickname, u.uid, r.rating
         FROM user_ratings r JOIN users u ON u.id = r.user_id
         ORDER BY r.rating DESC, r.updated_at ASC
         LIMIT ?`
      )
      .all(limit) as { userId: number; nickname: string; uid: string | null; rating: number }[];
    return rows.map((row, i) => ({ rank: i + 1, ...row, ...this.tierOf(row.rating, this.getStar(row.userId), this.placementMatches(row.userId)) }));
  }

  /** 指定用户的排行榜名次 (分数相同并列, 返回其名次; 无 rating 记录返回 null) */
  getRank(userId: number): number | null {
    const rec = this.db.prepare('SELECT rating FROM user_ratings WHERE user_id = ?').get(userId) as { rating: number } | undefined;
    if (!rec) return null; // 未打过天梯: 不上榜
    const higher = this.db
      .prepare('SELECT COUNT(*) c FROM user_ratings WHERE rating > ?')
      .get(rec.rating) as { c: number };
    return higher.c + 1;
  }

  /** 按 ELO 批量更新评分 (K 默认 32; 人机局传较小 K). entries.score: 1 胜 / 0.5 平 / 0 负 */
  applyRatings(entries: { userId: number; oppAvg: number; score: number }[], K = 32): void {
    const now = Date.now();
    const seasonId = getCurrentSeason().id;
    const upsert = this.db.prepare(
      'INSERT INTO user_ratings (user_id, rating, updated_at, season_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at'
    );
    for (const e of entries) {
      this.settleSeasonIfNeeded(e.userId); // v1.3.38: 新赛季先结算再计分, 防止跨季残留分数
      const cur = this.getRating(e.userId);
      const expected = 1 / (1 + Math.pow(10, (e.oppAvg - cur) / 400));
      const next = Math.max(100, Math.round(cur + K * (e.score - expected)));
      upsert.run(e.userId, next, now, seasonId);
      // S 段加星 (v11): 结算后 rating≥2400 时按胜负 ±1
      this.applyStar(e.userId, e.score === 1 ? 'win' : e.score === 0 ? 'lose' : 'draw');
    }
  }

  /** 排位人机单场结算 (v9): oppAvg = 段位门槛分 (tierOf.min), K=16 缩减 — 段位越高 AI 越强, 涨分梯度低于真人
   *  v1.3 定级赛: 定级期 (本局前 placement < 5) 用大 K + 击杀表现快速收敛到真实水平; 第 5 局后转常规 K=16 */
  applyRatingLocal(userId: number, result: 'win' | 'lose' | 'draw', kills = 0): number {
    this.settleSeasonIfNeeded(userId); // v1.3.38: 新赛季先结算再计分
    const cur = this.getRating(userId);
    const n = this.placementMatches(userId); // 含本局 (recordMatch 已先写入)
    const placing = n <= 5; // 第 1~5 局为定级期 (收官第 5 局仍按表现定级), 第 6 局转常规
    const tier = this.tierOf(cur, this.getStar(userId), n).tier;
    const oppAvg = TIER_MIN[tier] ?? 1000;
    const score = result === 'win' ? 1 : result === 'draw' ? 0.5 : 0;
    const expected = 1 / (1 + Math.pow(10, (oppAvg - cur) / 400));
    let next: number;
    if (placing) {
      // 定级期: 大 K (32) 加速收敛 + 击杀表现加成 (胜+击杀涨, 负少跌但击杀回补) — 反映对战水平
      const kBonus = Math.min(20, Math.floor(kills * 2.5));
      const base = 32 * (score - expected);
      next = Math.max(300, Math.round(cur + base + (score === 1 ? kBonus : -Math.round(kBonus * 0.4))));
    } else {
      next = Math.max(100, Math.round(cur + 16 * (score - expected)));
    }
    const now = Date.now();
    this.db
      .prepare('INSERT INTO user_ratings (user_id, rating, updated_at, season_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at')
      .run(userId, next, now, getCurrentSeason().id);
    // S 段加星 (v11): 结算后 rating≥2400 时按胜负 ±1
    this.applyStar(userId, result);
    return next;
  }

  /** 管理员直接设定天梯分 (v10): 覆盖 user_ratings, 返回最新 rating */
  setRating(userId: number, rating: number): number {
    const now = Date.now();
    this.db
      .prepare('INSERT INTO user_ratings (user_id, rating, updated_at, season_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at')
      .run(userId, rating, now, getCurrentSeason().id);
    return rating;
  }

  /** 预定义成就目录 (v10): 供管理后台校验/展示可授予的成就 */
  achievementCatalog(): AchievementDef[] {
    return ACHIEVEMENTS;
  }

  /** 管理员授予成就 (v10): achId 预定义或自定义; custom=自定义元数据 {title,icon,desc}, 已存在则幂等返回 false */
  grantAchievement(userId: number, achId: string, custom?: { title: string; icon: string; desc: string }): boolean {
    const existing = this.db
      .prepare('SELECT ach_id FROM user_achievements WHERE user_id = ? AND ach_id = ?')
      .get(userId, achId) as { ach_id: string } | undefined;
    if (existing) return false;
    this.db
      .prepare('INSERT INTO user_achievements (user_id, ach_id, unlocked_at, custom) VALUES (?, ?, ?, ?)')
      .run(userId, achId, Date.now(), custom ? JSON.stringify(custom) : null);
    return true;
  }

  /** 排位对局数 (定级赛判定: <5 为「未定级」; 统计 human 真人 + ai-ranked 排位人机) */
  placementMatches(userId: number): number {
    const r = this.db
      .prepare("SELECT COUNT(*) c FROM match_history WHERE user_id = ? AND opponent IN ('human', 'ai-ranked')")
      .get(userId) as { c: number };
    return r?.c ?? 0;
  }

  /** 段位解析: 分数 → 段位 / 星数 / 精英形态 (每 200 分一档; S≥2400 后星数由持久化 star 决定, 可负=已跌出 S)
   *  v1.3 定级赛: placementCount < 5 → 「未定级」(unranked), 不显示 D~S; 第 5 局后转常规段位 */
  tierOf(rating: number, stars = 0, placementCount = 99): { tier: string; stars: number; elite: string | null } {
    if (placementCount < 5) {
      return { tier: 'unranked', stars: 0, elite: null };
    }
    const TIERS: { name: string; min: number }[] = [
      { name: 'D+', min: 1000 },
      { name: 'C', min: 1200 },
      { name: 'C+', min: 1400 },
      { name: 'B', min: 1600 },
      { name: 'B+', min: 1800 },
      { name: 'A', min: 2000 },
      { name: 'A+', min: 2200 },
      { name: 'S', min: 2400 },
    ];
    let tier = 'D';
    for (const t of TIERS) if (rating >= t.min) tier = t.name;
    // S 段: 星数决定精英称号; 星数<0 表示已跌出 S (段位回退至 A+)
    if (tier === 'S' && stars < 0) tier = 'A+';
    const elite = tier === 'S' && stars >= 40 ? '魔王S' : tier === 'S' && stars >= 25 ? '钻石S' : tier === 'S' && stars >= 10 ? '黄金S' : null;
    return { tier, stars, elite };
  }
}

/** 成就定义表 (v5): 新增成就在此追加 (id 唯一) */
export interface AchievementDef {
  id: string;
  title: string;
  desc: string;
  icon: string; // CSS 类 / emoji
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'first_match', title: '初上战场', desc: '完成第一场对局', icon: '🎮' },
  { id: 'first_win', title: '首胜', desc: '赢得第一场对局', icon: '🏆' },
  { id: 'wins_10', title: '十胜', desc: '累计赢得 10 场对局', icon: '🥇' },
  { id: 'wins_50', title: '五十胜', desc: '累计赢得 50 场对局', icon: '👑' },
  { id: 'matches_100', title: '百战老兵', desc: '累计完成 100 场对局', icon: '⚔️' },
  { id: 'streak_5', title: '五连胜', desc: '连续赢得 5 场对局', icon: '🔥' },
];
