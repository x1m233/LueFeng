// 账号系统鉴权服务 (v1.0.0, AI-05)
// 职责: 游客自动建号 / 密码 scrypt 加盐哈希 / 登录注册 / token 签发校验 / 昵称读写
// 防御: auth 类消息限流 (连接 10s×3 + IP 60s×30) · timingSafeEqual 比对 · 新登录踢旧会话(含关闭旧连接)
// 铁律: 异常全部兜底为 auth_fail (不打崩进程); 密码与用户数据不入日志
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { WebSocket } from 'ws';
import { AuthDb, type UserRow } from './db';
import type { C2S, S2C } from '../../src/net/protocol';

const scrypt = promisify(scryptCb) as unknown as (pw: string, salt: string, keylen: number, opts?: { N?: number; r?: number; p?: number }) => Promise<Buffer>;
/** scrypt 参数: N=16384 r=8 p=1, 64 字节派生 (防爆破成本锚定) */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 64;
const SCRYPT_OPTS = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P };
/** auth 类消息限流: 每连接每窗口最多尝试次数 (防爆破/防刷库) */
const AUTH_WINDOW_MS = 10_000;
const AUTH_MAX_ATTEMPTS = 3;
/** token TTL: 30 天 (v1.2.1; 活跃使用滑动续期, 不活跃自动失效) */
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
/** IP 维度限流: 跨连接累计 (防断开重连绕过连接级限流), 窗口更长阈值更高 */
const IP_AUTH_WINDOW_MS = 60_000;
const IP_AUTH_MAX_ATTEMPTS = 30;
/** 密码最短长度 */
const MIN_PASSWORD = 6;

type AuthMsg = Extract<C2S, { type: 'auth' }>;
type RegisterMsg = Extract<C2S, { type: 'register' }>;
type LoginMsg = Extract<C2S, { type: 'login' }>;
type BindMsg = Extract<C2S, { type: 'bind' }>;
type RenameMsg = Extract<C2S, { type: 'update_nickname' }>;

export interface AuthState {
  userId: number;
  token: string;
  nickname: string;
  uid: string | null;
  account: string | null;
  avatar: string | null;
}

type SendTo = (ws: WebSocket, msg: S2C) => void;

export function hashPassword(password: string, salt: Buffer): Promise<string> {
  return scrypt(password, salt.toString('hex'), KEYLEN, SCRYPT_OPTS).then((h) => h.toString('hex'));
}

async function verifyPassword(password: string, saltHex: string, hashHex: string): Promise<boolean> {
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = await scrypt(password, saltHex, KEYLEN, SCRYPT_OPTS);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export class AuthService {
  /** ws → 当前鉴权状态 (userId/token/nickname) */
  private states = new Map<WebSocket, AuthState>();
  /** auth 类消息限流窗口 (时间戳数组) */
  private attempts = new Map<WebSocket, number[]>();
  /** IP 维度限流窗口 (跨连接累计, 防爆破) */
  private ipAttempts = new Map<string, number[]>();
  /** 昵称变化回调 (matchmaking 同步大厅玩家名 + 广播) */
  onNameChange?: (ws: WebSocket, nickname: string) => void;

  constructor(private db: AuthDb) {}

  getState(ws: WebSocket): AuthState | null {
    return this.states.get(ws) ?? null;
  }

  /** 连接关闭时清理状态 */
  remove(ws: WebSocket): void {
    this.states.delete(ws);
    this.attempts.delete(ws);
  }

  private ok(ws: WebSocket, userId: number, token: string, nickname: string, sendTo: SendTo): void {
    const user = this.db.getUser(userId);
    const uid = user?.uid ?? null;
    const account = user?.account ?? null;
    const avatar = user?.avatar ?? null;
    this.states.set(ws, { userId, token, nickname, uid, account, avatar });
    sendTo(ws, { type: 'auth_ok', userId, token, nickname, uid, account, avatar });
  }

  private fail(ws: WebSocket, reason: string, sendTo: SendTo): void {
    sendTo(ws, { type: 'auth_fail', reason });
  }

  /** 限流: 返回 false 时拒绝本次尝试 (调用方回 rate_limited)
   *  双层: 连接维度 (防单连接连发) + IP 维度 (防断开重连绕过连接级限流) */
  private rateOk(ws: WebSocket): boolean {
    const now = Date.now();
    // 连接维度
    const arr = (this.attempts.get(ws) ?? []).filter((t) => now - t < AUTH_WINDOW_MS);
    if (arr.length >= AUTH_MAX_ATTEMPTS) {
      this.attempts.set(ws, arr);
      return false;
    }
    // IP 维度: 跨连接累计, 堵住"断开重连刷爆破"的绕过路径
    const ip = this.ipOf(ws);
    const ipArr = (this.ipAttempts.get(ip) ?? []).filter((t) => now - t < IP_AUTH_WINDOW_MS);
    if (ipArr.length >= IP_AUTH_MAX_ATTEMPTS) {
      this.ipAttempts.set(ip, ipArr);
      return false;
    }
    arr.push(now);
    ipArr.push(now);
    this.attempts.set(ws, arr);
    this.ipAttempts.set(ip, ipArr);
    // ipAttempts 容量保护: 条目过多时清理过期项, 防 map 无限增长
    if (this.ipAttempts.size > 4096) this.pruneIpAttempts(now);
    return true;
  }

  /** 读取连接来源 IP (限流用; 取不到回 'unknown' 兜底) */
  private ipOf(ws: WebSocket): string {
    const s = (ws as WebSocket & { _socket?: { remoteAddress?: string } })._socket;
    return s?.remoteAddress ?? 'unknown';
  }

  /** 清理 ipAttempts 中已过期的条目 (容量保护) */
  private pruneIpAttempts(now: number): void {
    for (const [k, list] of this.ipAttempts) {
      const fresh = list.filter((t) => now - t < IP_AUTH_WINDOW_MS);
      if (fresh.length === 0) this.ipAttempts.delete(k);
      else this.ipAttempts.set(k, fresh);
    }
  }

  private newToken(): string {
    return randomBytes(32).toString('hex');
  }

  /** 签发新会话: 踢旧会话 + 新 token (同一 userId 单活会话)
   *  踢旧含两层: ① DB 删旧 token; ② 关闭同 userId 的旧 ws 连接 (否则旧连接仍能匹配/对局)
   *  v1.2.1: token 30 天 TTL, 活跃使用滑动续期 */
  private issueSession(userId: number, exceptWs: WebSocket): string {
    const token = this.newToken();
    this.db.deleteUserSessions(userId);
    for (const [ws, st] of this.states) {
      if (ws !== exceptWs && st.userId === userId) {
        try { ws.close(1001, '已在其他设备登录'); } catch { /* ignore */ }
      }
    }
    this.db.createSession(token, userId, Date.now() + TOKEN_TTL_MS);
    return token;
  }

  /** auth: 连接后第一条消息 — 凭证恢复 (token) 或游客建号 (guestId/无凭证) */
  async handleAuth(ws: WebSocket, msg: AuthMsg, sendTo: SendTo): Promise<void> {
    if (!this.rateOk(ws)) return this.fail(ws, 'rate_limited', sendTo);
    try {
      if (msg.token) {
        const sess = this.db.findSession(msg.token);
        if (!sess) return this.fail(ws, 'bad_token', sendTo);
        // v1.2.1: token 过期校验 (30 天 TTL, 活跃使用滑动续期)
        if (sess.expiresAt !== null && sess.expiresAt < Date.now()) {
          this.db.deleteSession(msg.token);
          return this.fail(ws, 'bad_token', sendTo);
        }
        const user = this.db.getUser(sess.userId);
        if (!user) return this.fail(ws, 'bad_token', sendTo);
        if (this.db.isBanned(user.id)) return this.fail(ws, 'banned', sendTo);
        this.db.touchLogin(user.id);
        if (sess.expiresAt !== null) this.db.touchSessionExpiry(msg.token, Date.now() + TOKEN_TTL_MS); // 滑动续期
        this.ok(ws, user.id, msg.token, user.nickname, sendTo);
        this.onNameChange?.(ws, user.nickname);
        return;
      }
      // 游客路径: guestId 命中 → 免密重连; 否则自动建号
      if (msg.guestId) {
        const exist = this.db.findByGuestId(msg.guestId);
        if (exist) {
          if (this.db.isBanned(exist.id)) return this.fail(ws, 'banned', sendTo);
          const token = this.issueSession(exist.id, ws);
          this.db.touchLogin(exist.id);
          this.ok(ws, exist.id, token, exist.nickname, sendTo);
          this.onNameChange?.(ws, exist.nickname);
          return;
        }
      }
      const user = this.db.createUser({ guestId: msg.guestId ?? randomBytes(16).toString('hex') });
      const token = this.issueSession(user.id, ws);
      this.ok(ws, user.id, token, user.nickname, sendTo);
    } catch (e) {
      console.error('[auth] handleAuth 异常', e);
      this.fail(ws, 'internal_error', sendTo);
    }
  }

  /** register: 已鉴权游客升级为账号 (v1.1.0 账号=uid 合并: account 可选, 缺省系统生成合并 ID) */
  async handleRegister(ws: WebSocket, msg: RegisterMsg, sendTo: SendTo): Promise<void> {
    if (!this.rateOk(ws)) return this.fail(ws, 'rate_limited', sendTo);
    const st = this.states.get(ws);
    if (!st) return this.fail(ws, 'not_authenticated', sendTo);
    try {
      const user = this.db.getUser(st.userId);
      if (!user) return this.fail(ws, 'not_authenticated', sendTo);
      if (user.account) return this.fail(ws, 'already_bound', sendTo);
      if (msg.password.length < MIN_PASSWORD) return this.fail(ws, 'weak_password', sendTo);
      // 合并 ID: 玩家不提供账号 → 系统生成 (特权名单 FIFO 优先), 账号=uid 同值
      let account = (msg.account ?? '').trim();
      if (account) {
        if (this.db.findByAccount(account)) return this.fail(ws, 'account_taken', sendTo);
      } else {
        account = this.db.assignUid(user.id); // 生成/取特权 uid 作为合并账号
      }
      const salt = randomBytes(16);
      const hash = await hashPassword(msg.password, salt);
      this.db.setAccount(user.id, account, salt.toString('hex'), hash, msg.nickname);
      this.db.assignUid(user.id); // 自定义账号路径补分配 uid (幂等)
      const token = this.issueSession(user.id, ws);
      const fresh = this.db.getUser(user.id)!;
      this.ok(ws, user.id, token, fresh.nickname, sendTo);
      this.onNameChange?.(ws, fresh.nickname);
    } catch (e) {
      console.error('[auth] handleRegister 异常', e);
      this.fail(ws, 'internal_error', sendTo);
    }
  }

  /** login: 账号密码登录 — 校验失败统一 bad_credentials (不泄露账号是否存在) */
  async handleLogin(ws: WebSocket, msg: LoginMsg, sendTo: SendTo): Promise<void> {
    if (!this.rateOk(ws)) return this.fail(ws, 'rate_limited', sendTo);
    try {
      // account 支持: 用户名/手机号 或 展示 uid (大写归一)
      const user = this.db.findByAccount(msg.account) ?? this.db.findByUid(msg.account.toUpperCase());
      if (!user || !user.passwordSalt || !user.passwordHash) return this.fail(ws, 'bad_credentials', sendTo);
      if (this.db.isBanned(user.id)) return this.fail(ws, 'banned', sendTo);
      const okPw = await verifyPassword(msg.password, user.passwordSalt, user.passwordHash);
      if (!okPw) return this.fail(ws, 'bad_credentials', sendTo);
      const token = this.issueSession(user.id, ws); // 踢旧会话: 同账号旧 token 立即失效
      this.db.touchLogin(user.id);
      this.ok(ws, user.id, token, user.nickname, sendTo);
      this.onNameChange?.(ws, user.nickname);
    } catch (e) {
      console.error('[auth] handleLogin 异常', e);
      this.fail(ws, 'internal_error', sendTo);
    }
  }

  /** bind: 已登录游客补绑定 (v1.1.0 账号=uid 合并: account 可选, 缺省系统生成合并 ID) */
  async handleBind(ws: WebSocket, msg: BindMsg, sendTo: SendTo): Promise<void> {
    if (!this.rateOk(ws)) return this.fail(ws, 'rate_limited', sendTo);
    const st = this.states.get(ws);
    if (!st) return this.fail(ws, 'not_authenticated', sendTo);
    try {
      const user = this.db.getUser(st.userId);
      if (!user) return this.fail(ws, 'not_authenticated', sendTo);
      if (user.account) return this.fail(ws, 'already_bound', sendTo);
      if (msg.password.length < MIN_PASSWORD) return this.fail(ws, 'weak_password', sendTo);
      let account = (msg.account || '').trim();
      if (account) {
        if (this.db.findByAccount(account)) return this.fail(ws, 'account_taken', sendTo);
      } else {
        account = this.db.assignUid(user.id); // 生成/取特权 uid 作为合并账号
      }
      const salt = randomBytes(16);
      const hash = await hashPassword(msg.password, salt);
      this.db.setAccount(user.id, account, salt.toString('hex'), hash);
      this.db.assignUid(user.id); // 自定义账号路径补分配 uid (幂等)
      const token = this.issueSession(user.id, ws);
      const fresh = this.db.getUser(user.id)!;
      this.ok(ws, user.id, token, fresh.nickname, sendTo);
    } catch (e) {
      console.error('[auth] handleBind 异常', e);
      this.fail(ws, 'internal_error', sendTo);
    }
  }

  /** update_nickname: 持久昵称 (≤24 字已在卫生层截断) — 回 auth_ok 作确认 */
  async handleUpdateNickname(ws: WebSocket, msg: RenameMsg, sendTo: SendTo): Promise<void> {
    const st = this.states.get(ws);
    if (!st) return this.fail(ws, 'not_authenticated', sendTo);
    try {
      this.db.setNickname(st.userId, msg.name);
      st.nickname = msg.name;
      this.ok(ws, st.userId, st.token, msg.name, sendTo);
      this.onNameChange?.(ws, msg.name);
    } catch (e) {
      console.error('[auth] handleUpdateNickname 异常', e);
      this.fail(ws, 'internal_error', sendTo);
    }
  }

  /** 已鉴权连接的昵称持久化入口 (matchmaking.handleJoin 改名时同步写库) */
  rename(ws: WebSocket, name: string): void {
    const st = this.states.get(ws);
    if (!st) return;
    try {
      this.db.setNickname(st.userId, name);
      st.nickname = name;
      this.onNameChange?.(ws, name);
    } catch (e) {
      console.error('[auth] rename 异常', e);
    }
  }
}

export type { UserRow };
