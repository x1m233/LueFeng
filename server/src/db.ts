// 账号系统数据库层 (v1.0.0, AI-05)
// better-sqlite3 同步 API — ws 单线程事件循环内无并发问题
// 表: users (游客/账号 + 持久昵称 + scrypt 加盐哈希) / sessions (token)
// 铁律: 密码只存 salt+hash, 任何日志/报错不得打印密码明文
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface UserRow {
  id: number;
  guestId: string | null;
  account: string | null;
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
}

/** 建表语句 + 迁移钩子: 未来加表/加列在此追加 (按 schema_version 递增执行) */
const MIGRATIONS: string[] = [
  // v1: 初始账号系统
  `CREATE TABLE IF NOT EXISTS users (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    guest_id       TEXT UNIQUE,
    account        TEXT UNIQUE,
    password_salt  TEXT,
    password_hash  TEXT,
    nickname       TEXT NOT NULL DEFAULT '',
    created_at     INTEGER NOT NULL,
    last_login_at  INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_users_account ON users(account)`,
  `CREATE INDEX IF NOT EXISTS idx_users_guest ON users(guest_id)`,
];

export class AuthDb {
  private db: Database.Database;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)`);
    const done = (this.db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined)?.v ?? 0;
    for (let i = done; i < MIGRATIONS.length; i++) {
      this.db.exec(MIGRATIONS[i]);
      this.db.prepare('UPDATE schema_version SET v = ?').run(i + 1);
    }
    if (done === 0) this.db.prepare('INSERT INTO schema_version (v) VALUES (?)').run(MIGRATIONS.length);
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
      | { id: number; guest_id: string | null; account: string | null; password_salt: string | null; password_hash: string | null; nickname: string; created_at: number; last_login_at: number | null }
      | undefined;
    if (!r) return null;
    return { id: r.id, guestId: r.guest_id, account: r.account, passwordSalt: r.password_salt, passwordHash: r.password_hash, nickname: r.nickname, createdAt: r.created_at, lastLoginAt: r.last_login_at };
  }

  findByGuestId(guestId: string): UserRow | null {
    const r = this.db.prepare('SELECT id FROM users WHERE guest_id = ?').get(guestId) as { id: number } | undefined;
    return r ? this.getUser(r.id) : null;
  }

  findByAccount(account: string): UserRow | null {
    const r = this.db.prepare('SELECT id FROM users WHERE account = ?').get(account) as { id: number } | undefined;
    return r ? this.getUser(r.id) : null;
  }

  /** 游客升级/绑定账号: 写 account + salt/hash (幂等检查在 auth 层) */
  setAccount(userId: number, account: string, salt: string, hash: string, nickname?: string): void {
    this.db.prepare('UPDATE users SET account = ?, password_salt = ?, password_hash = ?, nickname = COALESCE(?, nickname) WHERE id = ?').run(account, salt, hash, nickname ?? null, userId);
  }

  setNickname(userId: number, nickname: string): void {
    this.db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nickname, userId);
  }

  touchLogin(userId: number): void {
    this.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), userId);
  }

  createSession(token: string, userId: number): void {
    this.db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, Date.now());
  }

  findSession(token: string): SessionRow | null {
    const r = this.db.prepare('SELECT * FROM sessions WHERE token = ?').get(token) as
      | { token: string; user_id: number; created_at: number }
      | undefined;
    return r ? { token: r.token, userId: r.user_id, createdAt: r.created_at } : null;
  }

  /** 踢旧会话: 同一用户新登录/注册时旧 token 全部失效 */
  deleteUserSessions(userId: number): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  close(): void {
    this.db.close();
  }
}
