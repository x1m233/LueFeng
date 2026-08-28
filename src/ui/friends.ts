// 好友 (v1.2.9 重设计): 顶部添加栏 + 好友卡片网格 + 右侧请求栏 — 数据源 /api/friends
import { getToken } from '@ui/account';
import { setNavTab, showOverlay } from './lobby';
import { tierIcon, tierName } from './pcenter';

interface FriendItem {
  userId: number;
  uid: string | null;
  nickname: string;
  avatar: string | null;
  rating: number;
  tier: string;
  stars: number;
  elite: string | null;
  online: boolean;
}
interface FriendReq {
  userId: number;
  uid: string | null;
  nickname: string;
}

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
  if (requests.length === 0) {
    box.appendChild(el('div', 'fr-req-empty', '暂无好友请求'));
    return;
  }
  for (const r of requests) {
    const row = el('div', 'fr-req-row');
    const info = el('div', 'fr-finfo');
    info.appendChild(el('div', 'fr-fname', r.nickname && r.nickname !== '' ? r.nickname : (r.uid ?? '玩家')));
    info.appendChild(el('div', 'fr-fsub', r.uid ?? ''));
    row.appendChild(info);
    const accept = el('button', 'fr-mini', '接受');
    accept.addEventListener('click', async () => { await api('friends/accept', { friendId: r.userId }); void render(); });
    const remove = el('button', 'fr-mini fr-mini-ghost', '忽略');
    remove.addEventListener('click', async () => { await api('friends/remove', { friendId: r.userId }); void render(); });
    row.appendChild(accept);
    row.appendChild(remove);
    box.appendChild(row);
  }
}

function renderList(friends: FriendItem[]): void {
  const box = document.getElementById('fr-list');
  if (!box) return;
  box.innerHTML = '';
  const onlineCnt = friends.filter((f) => f.online).length;
  const tag = document.getElementById('fr-online-tag');
  if (tag) tag.textContent = `${onlineCnt} 在线`;
  const cnt = document.getElementById('fr-count');
  if (cnt) cnt.textContent = `${friends.length} 位好友`;
  if (friends.length === 0) {
    box.appendChild(el('div', 'fr-empty', '还没有好友，输入上方 UID 添加一个吧'));
    return;
  }
  for (const f of friends) {
    const card = el('div', 'fr-card');
    const avWrap = el('div', 'fr-avatar-wrap');
    if (f.avatar) {
      const img = document.createElement('img');
      img.className = 'fr-avatar';
      img.src = f.avatar.startsWith('/') ? f.avatar : `/${f.avatar}`;
      avWrap.appendChild(img);
    } else {
      avWrap.appendChild(el('div', 'fr-avatar fr-avatar-ph', (f.nickname || '友').slice(0, 1)));
    }
    const dot = el('span', 'fr-dot' + (f.online ? ' online' : ''));
    avWrap.appendChild(dot);
    card.appendChild(avWrap);
    const info = el('div', 'fr-finfo');
    info.appendChild(el('div', 'fr-fname', f.nickname || '玩家'));
    const sub = el('div', 'fr-fsub');
    sub.appendChild(document.createTextNode(`${f.uid ?? ''} `));
    const tag = el('span', 'fr-tier-tag');
    const ic = document.createElement('img'); ic.className = 'fr-tier-icon'; ic.src = tierIcon(f); ic.alt = f.tier; tag.appendChild(ic);
    tag.appendChild(document.createTextNode(tierName(f.elite ?? f.tier)));
    sub.appendChild(tag);
    info.appendChild(sub);
    card.appendChild(info);
    const del = el('button', 'fr-del', '×');
    del.title = '删除好友';
    del.addEventListener('click', async () => { await api('friends/remove', { friendId: f.userId }); void render(); });
    card.appendChild(del);
    box.appendChild(card);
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
  showOverlay('friends', true);
  void render();
}

/** 好友面板初始化 (main.ts 调用): tab 绑定 + 添加/请求操作 */
export function setupFriends(): void {
  document.getElementById('nav-friends')?.addEventListener('click', openFriends);
  document.getElementById('fr-add-btn')?.addEventListener('click', () => void addFriend());
  document.getElementById('fr-add-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') void addFriend(); });
}
