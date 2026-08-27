// 好友面板 (v1.2.5): 添加好友(输 uid) + 好友列表 + 收到的好友请求 + 接受/删除
// 数据源: GET /api/friends?token → {friends, requests}; POST /api/friends /api/friends/accept /api/friends/remove
import { getToken } from '@ui/account';
import { setNavTab, showOverlay } from './lobby';

interface FriendItem {
  userId: number;
  uid: string | null;
  nickname: string;
  avatar: string | null;
  rating: number;
  tier: string;
}
interface FriendReq {
  userId: number;
  uid: string | null;
  nickname: string;
}

/** 统一 API 调用: GET 用 query token, POST 用 body token */
async function api<T>(path: string, body?: Record<string, unknown>): Promise<T | null> {
  const token = getToken();
  if (!token) return null;
  const r = body
    ? await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, token }) })
    : await fetch(`/api/${path}?token=${encodeURIComponent(token)}`, { cache: 'no-store' });
  if (!r.ok) return null;
  return (await r.json()) as T;
}

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function msg(text: string, isError = false): void {
  const m = document.getElementById('fr-msg');
  if (!m) return;
  m.textContent = text;
  m.classList.toggle('fr-msg-error', isError);
}

function renderRequests(requests: FriendReq[]): void {
  const box = document.getElementById('fr-req');
  if (!box) return;
  box.innerHTML = '';
  if (requests.length === 0) return;
  const head = el('div', 'fr-req-head', `好友请求 (${requests.length})`);
  box.appendChild(head);
  for (const r of requests) {
    const row = el('div', 'fr-row');
    row.appendChild(el('span', 'fr-name', r.nickname && r.nickname !== '' ? r.nickname : (r.uid ?? '玩家')));
    row.appendChild(el('span', 'fr-sub', r.uid ?? ''));
    const accept = el('button', 'ov-btn fr-mini', '接受');
    accept.addEventListener('click', async () => {
      await api('friends/accept', { friendId: r.userId });
      void render();
    });
    const remove = el('button', 'ov-btn fr-mini fr-mini-ghost', '忽略');
    remove.addEventListener('click', async () => {
      await api('friends/remove', { friendId: r.userId });
      void render();
    });
    row.appendChild(accept);
    row.appendChild(remove);
    box.appendChild(row);
  }
}

function renderList(friends: FriendItem[]): void {
  const box = document.getElementById('fr-list');
  if (!box) return;
  box.innerHTML = '';
  if (friends.length === 0) {
    box.appendChild(el('div', 'fr-empty', '还没有好友，输入上方 UID 添加一个吧'));
    return;
  }
  for (const f of friends) {
    const row = el('div', 'fr-row fr-row-friend');
    // 头像
    const avWrap = el('div', 'fr-avatar-wrap');
    if (f.avatar) {
      const img = document.createElement('img');
      img.className = 'fr-avatar';
      img.src = f.avatar.startsWith('/') ? f.avatar : `/${f.avatar}`;
      avWrap.appendChild(img);
    } else {
      avWrap.appendChild(el('div', 'fr-avatar fr-avatar-ph', (f.nickname || '友').slice(0, 1)));
    }
    row.appendChild(avWrap);
    // 昵称 / uid / 段位
    const info = el('div', 'fr-info');
    info.appendChild(el('div', 'fr-name', f.nickname || '玩家'));
    info.appendChild(el('div', 'fr-sub', `${f.uid ?? ''} · 段位 ${f.tier}`));
    row.appendChild(info);
    // 删除
    const del = el('button', 'ov-btn fr-mini fr-mini-ghost', '删除');
    del.addEventListener('click', async () => {
      await api('friends/remove', { friendId: f.userId });
      void render();
    });
    row.appendChild(del);
    box.appendChild(row);
  }
}

async function render(): Promise<void> {
  const data = await api<{ friends: FriendItem[]; requests: FriendReq[] }>('friends');
  if (!data) {
    msg('加载失败，请确认已登录', true);
    document.getElementById('fr-list')!.innerHTML = '';
    document.getElementById('fr-req')!.innerHTML = '';
    return;
  }
  renderRequests(data.requests);
  renderList(data.friends);
}

async function addFriend(): Promise<void> {
  const input = document.getElementById('fr-add-input') as HTMLInputElement | null;
  const uid = (input?.value ?? '').trim();
  if (!uid) { msg('请输入好友 UID'); return; }
  const r = await api<{ status?: string; error?: string }>('friends', { uid });
  if (!r) { msg('添加失败，请检查 UID', true); return; }
  if (r.status === 'self') msg('不能添加自己哦', true);
  else if (r.status === 'already') msg('你们已经是好友了');
  else if (r.status === 'accepted') msg('对方也加了你，已自动成为好友！');
  else if (r.status === 'pending') msg('好友请求已发送，等对方接受');
  else if (r.error) msg(r.error, true);
  if (input) input.value = '';
  void render();
}

function openFriends(): void {
  setNavTab('friends');
  showOverlay('lobby', false);
  showOverlay('settings', false);
  showOverlay('profile', false);
  showOverlay('data', false);
  showOverlay('friends', true);
  void render();
}

/** 好友面板初始化 (main.ts 调用): tab 绑定 + 首次加载 */
export function setupFriends(): void {
  document.getElementById('nav-friends')?.addEventListener('click', openFriends);
  document.getElementById('fr-add-btn')?.addEventListener('click', () => void addFriend());
  document.getElementById('fr-add-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void addFriend();
  });
  // 未登录先不渲染; 登录状态变化时由设置页 refreshAccountUi 触发 refresh 时再取
}
