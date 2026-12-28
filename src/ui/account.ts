// 账号系统 — 凭证持久化 (工单 B: 账号系统客户端)
// localStorage 键: luefeng.account.{token,guestId,nickname} — JSON 封装一层 (与设置持久化风格一致)
// 首次启动无凭证 → 生成 guestId (crypto.randomUUID(), 兜底时间戳+随机)

const K_TOKEN = 'luefeng.account.token';
const K_GUEST = 'luefeng.account.guestId';
const K_NICK = 'luefeng.account.nickname';
const K_ACCOUNT = 'luefeng.account.account';
const K_AVATAR = 'luefeng.account.avatar';
const K_UID = 'luefeng.account.uid'; // 个人主页实装 20260814: 展示 uid 客户端落地

function readStr(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    try {
      const v: unknown = JSON.parse(raw);
      return typeof v === 'string' && v.length > 0 ? v : null;
    } catch {
      // 兼容旧格式/明文存储: JSON 解析失败时按原字符串返回 (某些早期版本/来源直接 setItem 明文)
      return raw.length > 0 ? raw : null;
    }
  } catch {
    return null;
  }
}

function writeStr(key: string, v: string): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* 存储不可用时静默 (游客可继续) */
  }
}

/** 生成 guestId: crypto.randomUUID(), 兜底时间戳+随机串 */
export function generateGuestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fallthrough */
  }
  return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 取或生成 guestId (首次启动持久化, 后续复用) */
export function ensureGuestId(): string {
  let g = readStr(K_GUEST);
  if (!g) {
    g = generateGuestId();
    writeStr(K_GUEST, g);
  }
  return g;
}

/** 已登录 token (auth_ok 下发后保存, 下次连接免密) */
export function getToken(): string | null {
  return readStr(K_TOKEN);
}
export function setToken(token: string): void {
  if (token) writeStr(K_TOKEN, token);
}
export function clearToken(): void {
  try {
    localStorage.removeItem(K_TOKEN);
  } catch {
    /* ignore */
  }
}

/** 持久昵称 (auth_ok.nickname 缓存, 断网/重连前仍可显示) */
export function getSavedNickname(): string | null {
  return readStr(K_NICK);
}
export function setSavedNickname(nick: string): void {
  if (nick) writeStr(K_NICK, nick);
}
export function clearSavedNickname(): void {
  try {
    localStorage.removeItem(K_NICK);
  } catch {
    /* ignore */
  }
}

/** 绑定账号名 (auth_ok.account; null=游客 — 区分「游客凭证 token」与「已登录账号」) */
export function getAccount(): string | null {
  return readStr(K_ACCOUNT);
}
export function setAccount(account: string | null): void {
  if (account) writeStr(K_ACCOUNT, account);
  else clearAccount();
}
export function clearAccount(): void {
  try {
    localStorage.removeItem(K_ACCOUNT);
  } catch {
    /* ignore */
  }
}

/** 头像相对路径 (auth_ok.avatar, 如 avatars/1.png; null=未设置) */
export function getAvatar(): string | null {
  return readStr(K_AVATAR);
}
export function setAvatar(avatar: string | null): void {
  if (avatar) writeStr(K_AVATAR, avatar);
  else clearAvatar();
}
export function clearAvatar(): void {
  try {
    localStorage.removeItem(K_AVATAR);
  } catch {
    /* ignore */
  }
}

/** 展示 uid (8 位, auth_ok.uid 下发; null=游客未绑定) */
export function getUid(): string | null {
  return readStr(K_UID);
}
export function setUid(uid: string | null): void {
  if (uid) writeStr(K_UID, uid);
  else clearUid();
}
export function clearUid(): void {
  try {
    localStorage.removeItem(K_UID);
  } catch {
    /* ignore */
  }
}

/** 主页展示 uid: 已登录=服务器 8 位 uid; 游客=guestId 派生 8 位 (大写, 与服务器 uid 同构) */
export function displayUid(): string {
  return getUid() ?? ensureGuestId().replace(/-/g, '').slice(0, 8).toUpperCase();
}

/** 是否已登录账号 (绑定过账号; 游客 token 不算登录) */
export function isLoggedIn(): boolean {
  return getAccount() !== null;
}

/** 退出登录: 清 token/账号/头像/uid/持久昵称, 重置 guestId (新游客身份, 可重新注册) */
export function signOutLocal(): void {
  clearToken();
  clearAccount();
  clearAvatar();
  clearUid();
  clearSavedNickname();
  resetGuestId();
}

/** 重置游客身份: 清 guestId, 下次 ensureGuestId 生成新 id (服务器端全新游客档案) */
export function resetGuestId(): void {
  try {
    localStorage.removeItem(K_GUEST);
  } catch {
    /* ignore */
  }
}

/** 当前展示名: 持久昵称 → 本机玩家名 → 游客 */
export function displayName(): string {
  return getSavedNickname() ?? localStorage.getItem('yjh-player-name') ?? '游客';
}
