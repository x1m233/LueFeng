// 个人中心 (v1.2.8 重置): 左侧二级菜单(个人主页/个人数据/比赛记录) + 右侧仪表盘
// 数据源: GET /api/profile (token 鉴权) — 复用战绩圆环/走势/成就 + 新增 K·D/英雄分析/对局表
import { getToken, displayName, isLoggedIn, signOutLocal } from '@ui/account';
import { HEROES } from '@config/heroes';
import { setNavTab, showOverlay, currentNetMatch } from './lobby';
import { refreshAccountUi, uploadAvatar, openAccountDialog } from './settings';
import { toast } from './misc';
import { sound } from '@engine/SoundManager';
import type { HeroId } from '@core/types';

interface PSummary { matches: number; wins: number; losses: number; draws: number; kills: number; deaths: number; kd: number; winRate: number; avgKills: number; }
interface PHistory { mode: string; heroId: string | null; result: string; kills: number; deaths: number; createdAt: number; }
interface PAchievement { id: string; title: string; desc: string; icon: string; unlockedAt: number; }
interface PRating { points: number; tier: string; stars: number; elite: string | null; }
interface PData { nickname: string | null; uid: string | null; avatar: string | null; summary: PSummary; history: PHistory[]; achievements: PAchievement[]; rating: PRating; season?: { id: string; daysLeft: number; daysTotal: number }; assets?: { gold: number; diamond: number; owned: { item_type: string; item_id: string }[] }; }

async function fetchProfile(): Promise<PData | null> {
  const token = getToken();
  if (!token) return null;
  try {
    const r = await fetch(`/api/profile?token=${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()) as PData;
  } catch {
    return null;
  }
}

interface LeaderRow { rank: number; userId: number; nickname: string; uid: string | null; rating: number; tier: string; stars: number; elite: string | null; }
interface LeaderResp { list: LeaderRow[]; me: { userId: number; rank: number | null; rating: number; tier: { tier: string; stars: number; elite: string | null } } | null; }

/** 在线排行榜 (v1.2.11): GET /api/leaderboard — 游客也可看, 登录附自己名次 */
async function fetchLeaderboard(): Promise<LeaderResp | null> {
  try {
    const token = getToken();
    const q = token ? `?token=${encodeURIComponent(token)}` : '';
    const r = await fetch(`/api/leaderboard${q}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()) as LeaderResp;
  } catch {
    return null;
  }
}

function renderLeader(data: LeaderResp | null): void {
  const list = data?.list ?? [];
  const tag = document.getElementById('pc-leader-tag');
  if (tag) tag.textContent = list.length ? `共 ${list.length} 人` : '暂无上榜';
  const box = document.getElementById('pc-leader-list'); if (!box) return;
  box.innerHTML = '';
  if (!list.length) { const e = document.createElement('div'); e.className = 'pc-empty'; e.textContent = '还没有人上榜，去打一局天梯吧'; box.appendChild(e); }
  const me = data?.me;
  for (const row of list) {
    const tr = document.createElement('div'); tr.className = 'pc-lrow' + (row.rank <= 3 ? ' top' : '');
    const rank = document.createElement('div'); rank.className = 'pc-lrank' + (row.rank <= 3 ? ' top' : ''); rank.textContent = String(row.rank); tr.appendChild(rank);
    const name = document.createElement('div'); name.className = 'pc-lname'; name.textContent = row.nickname; tr.appendChild(name);
    const uid = document.createElement('div'); uid.className = 'pc-luid'; uid.textContent = row.uid ?? '--------'; tr.appendChild(uid);
    const tier = document.createElement('div'); tier.className = 'pc-ltier' + (row.elite ? ' elite' : '');
    const tierIc = document.createElement('img'); tierIc.className = 'pc-ltier-icon'; tierIc.src = tierIcon(row); tierIc.alt = tierName(row.elite ?? row.tier); tier.appendChild(tierIc);
    tier.appendChild(document.createTextNode(tierName(row.elite ?? row.tier))); tr.appendChild(tier);
    const pts = document.createElement('div'); pts.className = 'pc-lpts'; pts.textContent = String(row.rating); tr.appendChild(pts);
    if (me && me.userId === row.userId) tr.classList.add('is-me');
    box.appendChild(tr);
  }
  const meBox = document.getElementById('pc-leader-me');
  if (meBox) {
    if (!me || me.rank == null) { meBox.classList.add('hidden'); }
    else {
      meBox.classList.remove('hidden');
      meBox.innerHTML = '';
      const rankIc = document.createElement('img'); rankIc.className = 'pc-leader-me-icon'; rankIc.src = tierIcon(me.tier); rankIc.alt = tierName(me.tier.tier); meBox.appendChild(rankIc);
      meBox.appendChild(document.createTextNode(`我的排名 #${me.rank} · ${me.rating} 分 · ${tierName(me.tier.tier)}`));
    }
  }
}

async function loadLeaderboard(): Promise<void> {
  const d = await fetchLeaderboard();
  renderLeader(d);
}

function themeColor(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || '#3b82f6';
}

/** 圆环: 按比例更新 SVG 进度圈 */
function setRingVal(id: string, ratio: number, valText: string): void {
  const fg = document.getElementById(id) as SVGCircleElement | null;
  const val = document.getElementById(id.replace('-fg', '-val'));
  if (val) val.textContent = valText;
  if (!fg) return;
  const r = Number(fg.getAttribute('r') ?? 32);
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, ratio));
  fg.style.strokeDasharray = `${c}`;
  fg.style.strokeDashoffset = `${c * (1 - clamped)}`;
}

/** 胜负走势折线 (个人主页战绩走势): 胜上/负下/平中轴 */
function drawWinLine(canvasId: string, history: PHistory[]): void {
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  const tag = document.getElementById('pc-chart-tag');
  if (!canvas) return;
  if (!history.length) { if (tag) tag.textContent = '暂无对局'; return; }
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, rect.width), h = Math.max(10, rect.height);
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  const pts = [...history].reverse();
  const padX = 8, padY = 10, innerW = w - padX * 2;
  const step = pts.length > 1 ? innerW / (pts.length - 1) : 0;
  const midY = h / 2, amp = h / 2 - padY;
  const colorOf = (r: string) => (r === 'win' ? themeColor('--score') : r === 'lose' ? themeColor('--primary') : themeColor('--ally'));
  const yy = (r: string) => (r === 'win' ? midY - amp : r === 'lose' ? midY + amp : midY);
  ctx.strokeStyle = 'rgba(128,128,128,0.18)'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]);
  ctx.beginPath(); ctx.moveTo(padX, midY); ctx.lineTo(w - padX, midY); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) { const y = yy(pts[i].result); const x = pts.length > 1 ? padX + i * step : w / 2; i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
  ctx.strokeStyle = themeColor('--primary'); ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
  for (let i = 0; i < pts.length; i++) { const y = yy(pts[i].result); const x = pts.length > 1 ? padX + i * step : w / 2; ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = colorOf(pts[i].result); ctx.fill(); }
  if (tag) tag.textContent = `近 ${pts.length} 场`;
}

/** 累计评分折线 (比赛记录): win+1 / lose-1 / draw 0 累积 */
function drawScoreLine(canvasId: string, history: PHistory[]): void {
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  const tag = document.getElementById('pc-match-tag');
  if (!canvas) return;
  if (!history.length) { if (tag) tag.textContent = '暂无对局'; return; }
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, rect.width), h = Math.max(10, rect.height);
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  const rev = [...history].reverse();
  const pts = rev.map((_, i) => rev.slice(0, i + 1).reduce((s, m) => s + (m.result === 'win' ? 1 : m.result === 'lose' ? -1 : 0), 0));
  const min = Math.min(...pts, 0), max = Math.max(...pts, 1);
  const range = Math.max(1, max - min);
  const padX = 8, padY = 10, innerW = w - padX * 2;
  const x = (i: number) => (pts.length > 1 ? padX + (i * innerW) / (pts.length - 1) : w / 2);
  const y = (v: number) => padY + (max - v) / range * (h - padY * 2);
  // 基线 0
  ctx.strokeStyle = 'rgba(128,128,128,0.2)'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]);
  ctx.beginPath(); ctx.moveTo(padX, y(0)); ctx.lineTo(w - padX, y(0)); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) { i === 0 ? ctx.moveTo(x(i), y(pts[i])) : ctx.lineTo(x(i), y(pts[i])); }
  ctx.strokeStyle = themeColor('--score'); ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
  for (let i = 0; i < pts.length; i++) { ctx.beginPath(); ctx.arc(x(i), y(pts[i]), 2.5, 0, Math.PI * 2); ctx.fillStyle = themeColor('--score'); ctx.fill(); }
  if (tag) tag.textContent = `净胜 ${pts[pts.length - 1]}`;
}

/** 段位显示文本 (v1.3: 未定级显示定级进度 X/5) */
function tierText(r: PRating, placement = 99): { name: string; sub: string } {
  if (r.tier === 'unranked') {
    const n = Math.min(5, Math.max(0, placement));
    return { name: '未定级', sub: `定级赛 ${n}/5 · 完成 5 局后定段` };
  }
  const name = r.elite ?? r.tier;
  // S 段(v11 加星): 星数可正可负(掉星降段), 始终展示; 非 S 段只显示分
  const isS = r.tier === 'S';
  const sub = isS ? `${r.points} 分 · ${r.stars} 星` : `${r.points} 分`;
  return { name, sub };
}

/** 段位显示名 (v1.3: 未定级 → 「未定级」; 其余按定义) */
export function tierName(t: string): string {
  if (t === 'unranked') return '未定级';
  return t;
}

/** 段位徽章 (v1.2.22): tier+stars → SVG 图标路径; S 段按星数分档 s1-s4 */
export function tierIcon(r: { tier: string; stars: number }): string {
  const base = '/assets/ranks/';
  const t = r.tier;
  if (t === 'S') {
    // 星数 <0 已由 tierOf 回退 A+, 此处仅处理 >=0
    if (r.stars >= 40) return `${base}rank-s4.svg`;   // 魔王S
    if (r.stars >= 25) return `${base}rank-s3.svg`;   // 钻石S
    if (r.stars >= 10) return `${base}rank-s2.svg`;   // 黄金S
    return `${base}rank-s1.svg`;                      // 基础 S
  }
  const map: Record<string, string> = {
    D: 'rank-d', 'D+': 'rank-dp', C: 'rank-c', 'C+': 'rank-cp',
    B: 'rank-b', 'B+': 'rank-bp', A: 'rank-a', 'A+': 'rank-ap',
  };
  return `${base}${map[t] ?? 'rank-unranked'}.svg`;
}

/** 最拿手英雄: 统计 history 使用频次 */
function topHero(history: PHistory[]): { id: HeroId; count: number; wins: number } | null {
  const freq = new Map<string, { count: number; wins: number }>();
  for (const m of history) {
    if (!m.heroId) continue;
    const f = freq.get(m.heroId) ?? { count: 0, wins: 0 };
    f.count++; if (m.result === 'win') f.wins++;
    freq.set(m.heroId, f);
  }
  let best: { id: HeroId; count: number; wins: number } | null = null;
  for (const [id, f] of freq) { if (!best || f.count > best.count) best = { id: id as HeroId, count: f.count, wins: f.wins }; }
  return best;
}

function setText(id: string, v: string): void { const el = document.getElementById(id); if (el) el.textContent = v; }

/** 身份/段位/最拿手 (个人主页) */
function renderIdent(data: PData): void {
  setText('pf-name', data.nickname || displayName());
  setText('pf-uid', data.uid ? String(data.uid) : '--------');
  const st = document.getElementById('pf-state-tag');
  if (st) { st.textContent = isLoggedIn() ? '已登录' : '游客'; st.classList.toggle('on', isLoggedIn()); }
  const tier = tierText(data.rating, data.summary.matches);
  let subText = tier.sub;
  if (data.season) subText += ` · ${data.season.id} 赛季 · 剩余 ${data.season.daysLeft} 天`;
  setText('pc-tier', tier.name); setText('pc-tier-sub', subText);
  const tierIconEl = document.getElementById('pc-tier-icon') as HTMLImageElement | null;
  if (tierIconEl) { tierIconEl.src = tierIcon(data.rating); }
  const th = topHero(data.history);
  const img = document.getElementById('pf-hero-portrait') as HTMLImageElement | null;
  const ph = document.getElementById('pf-hero-ph') as HTMLDivElement | null;
  if (th && HEROES[th.id]) {
    const h = HEROES[th.id];
    // 有最拿手英雄: 显示立绘, 隐藏占位
    if (img) { img.classList.remove('hidden'); img.src = h.portrait.replace(/^\//, ''); }
    if (ph) ph.classList.add('hidden');
    setText('pf-hero-name', h.name);
    const wr = th.count > 0 ? Math.round((th.wins / th.count) * 100) : 0;
    setText('pf-hero-sub', `${h.title || ''} · 使用 ${th.count} 场 · 胜率 ${wr}%`);
  } else {
    // 无最拿手英雄: 隐藏立绘(避免空 src 破碎图标), 显示占位块
    if (img) { img.classList.add('hidden'); img.src = ''; }
    if (ph) ph.classList.remove('hidden');
    setText('pf-hero-name', '--'); setText('pf-hero-sub', '打完对局自动统计');
  }
}

/** 个人主页 */
function renderOverview(data: PData): void {
  renderIdent(data);
  // v1.3.3 资产: 金币/钻石/已拥有英雄
  if (data.assets) {
    setText('pf-gold', String(data.assets.gold));
    setText('pf-diamond', String(data.assets.diamond));
    const heroes = data.assets.owned.filter((o) => o.item_type === 'hero').length;
    setText('pf-owns', `${heroes + 2}/5`); // +2 = 免费英雄(武小钧/张轩浩)
  }
  const s = data.summary;
  setRingVal('pc-ring-win-fg', s.winRate, `${(s.winRate * 100).toFixed(0)}%`);
  setRingVal('pc-ring-kills-fg', s.avgKills / 10, s.avgKills.toFixed(1));
  setText('pc-n-matches', String(s.matches));
  setText('pc-n-wins', String(s.wins));
  setText('pc-n-kills', String(s.kills));
  setText('pc-n-kd', s.kd.toFixed(2));
  drawWinLine('pc-chart-canvas', data.history);
  // 成就
  const box = document.getElementById('pc-badges'); const cnt = document.getElementById('pc-ach-count');
  if (box) {
    box.innerHTML = '';
    for (const a of data.achievements) { const b = document.createElement('div'); b.className = 'pc-badge on'; b.title = a.desc; b.textContent = `${a.icon} ${a.title}`; box.appendChild(b); }
    if (data.achievements.length === 0) { const e = document.createElement('div'); e.className = 'pc-empty'; e.textContent = '完成对局解锁成就'; box.appendChild(e); }
    if (cnt) cnt.textContent = `${data.achievements.length}/6`;
  }
}

/** 个人数据 (按模式子tab) */
function renderStats(data: PData, mode: string): void {
  const list = mode === 'all' ? data.history : data.history.filter((m) => m.mode === mode);
  const m = list.length;
  const wins = list.filter((x) => x.result === 'win').length;
  const kills = list.reduce((s, x) => s + x.kills, 0);
  const deaths = list.reduce((s, x) => s + x.deaths, 0);
  const winRate = m > 0 ? wins / m : 0;
  const avgKills = m > 0 ? kills / m : 0;
  const kd = deaths > 0 ? kills / deaths : kills;
  setRingVal('pc2-ring-win-fg', winRate, `${(winRate * 100).toFixed(0)}%`);
  setRingVal('pc2-ring-kills-fg', avgKills / 10, avgKills.toFixed(1));
  setText('pc2-n-matches', String(m));
  setText('pc2-n-wins', String(wins));
  setText('pc2-n-kills', String(kills));
  setText('pc2-n-kd', kd.toFixed(2));
  // 英雄分布
  const box = document.getElementById('pc-hero-bars'); if (!box) return;
  box.innerHTML = '';
  const freq = new Map<string, { count: number; wins: number }>();
  for (const mm of list) { if (!mm.heroId) continue; const f = freq.get(mm.heroId) ?? { count: 0, wins: 0 }; f.count++; if (mm.result === 'win') f.wins++; freq.set(mm.heroId, f); }
  if (freq.size === 0) { box.appendChild((() => { const e = document.createElement('div'); e.className = 'pc-empty'; e.textContent = '暂无对局'; return e; })()); return; }
  const max = Math.max(...[...freq.values()].map((f) => f.count));
  for (const [id, f] of [...freq.entries()].sort((a, b) => b[1].count - a[1].count)) {
    const h = HEROES[id as HeroId]; if (!h) continue;
    const row = document.createElement('div'); row.className = 'pc-hbar';
    const ic = document.createElement('img'); ic.className = 'pc-hbar-ic'; ic.src = h.portrait.replace(/^\//, ''); row.appendChild(ic);
    const track = document.createElement('div'); track.className = 'pc-hbar-track';
    const fill = document.createElement('div'); fill.className = 'pc-hbar-fill'; fill.style.width = `${(f.count / max) * 100}%`; track.appendChild(fill); row.appendChild(track);
    const wr = f.count > 0 ? Math.round((f.wins / f.count) * 100) : 0;
    const num = document.createElement('div'); num.className = 'pc-hbar-num'; num.textContent = `${f.count} 场 · ${wr}%`; row.appendChild(num);
    box.appendChild(row);
  }
}

/** 比赛记录 */
function renderMatches(data: PData): void {
  lastHistory = data.history;
  const tag = document.getElementById('pc-match-count');
  drawScoreLine('pc-match-canvas', data.history);
  if (tag) tag.textContent = `${data.history.length} 场`;
  const box = document.getElementById('pc-table'); if (!box) return;
  box.innerHTML = '';
  const head = document.createElement('div'); head.className = 'pc-trow pchead';
  for (const c of ['日期', '模式', '胜负', '击杀', '死亡', 'K·D']) { const d = document.createElement('div'); d.textContent = c; head.appendChild(d); }
  box.appendChild(head);
  if (data.history.length === 0) { const e = document.createElement('div'); e.className = 'pc-empty'; e.textContent = '暂无对局记录'; box.appendChild(e); return; }
  for (const mm of data.history) {
    const row = document.createElement('div'); row.className = 'pc-trow';
    const d = new Date(mm.createdAt); const date = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const kd = mm.deaths > 0 ? (mm.kills / mm.deaths).toFixed(2) : String(mm.kills);
    const cells = [date, mm.mode, mm.result === 'win' ? '胜' : mm.result === 'lose' ? '负' : '平', String(mm.kills), String(mm.deaths), kd];
    for (let i = 0; i < cells.length; i++) { const c = document.createElement('div'); c.textContent = cells[i]; if (i === 2) c.className = mm.result === 'win' ? 'pc-twin' : mm.result === 'lose' ? 'pc-tlose' : ''; row.appendChild(c); }
    box.appendChild(row);
  }
}

let curMode = 'all';
/** 最近一次 profile 的 history 缓存 — 供切页后重画 canvas (display:none 时 rect 取不到正确尺寸) */
let lastHistory: PHistory[] = [];

/** 左侧菜单切换 */
function switchPage(pg: string): void {
  document.querySelectorAll<HTMLElement>('#profile .pc-side-item').forEach((el) => el.classList.toggle('on', el.dataset.pc === pg));
  document.querySelectorAll<HTMLElement>('#profile .pc-page').forEach((el) => el.classList.toggle('on', el.id === 'pc-' + pg));
  // display:none 的页面在隐藏时 getBoundingClientRect 取不到真实尺寸 (canvas 被兜底成 10x10 → 放大成模糊色带)
  // 切到含 canvas 的页面后, 下一帧(布局完成)用正确尺寸重画折线
  requestAnimationFrame(() => {
    if (pg === 'overview') drawWinLine('pc-chart-canvas', lastHistory);
    else if (pg === 'matches') drawScoreLine('pc-match-canvas', lastHistory);
  });
  // 排行榜独立数据源: 切页时加载 (游客可看)
  if (pg === 'leader') void loadLeaderboard();
}

/** 个人数据模式子tab切换 */
function switchStatsMode(mode: string): void {
  curMode = mode;
  document.querySelectorAll<HTMLElement>('#profile .pc-subtab').forEach((el) => el.classList.toggle('on', el.dataset.st === mode));
  // 重新渲染 stats (需最新 data)
  void renderAll();
}

async function renderAll(): Promise<void> {
  const data = await fetchProfile();
  if (!data) {
    // 未登录: 清空占位
    for (const id of ['pc-n-matches', 'pc-n-wins', 'pc-n-kills', 'pc-n-kd', 'pc2-n-matches', 'pc2-n-wins', 'pc2-n-kills', 'pc2-n-kd']) setText(id, '--');
    return;
  }
  renderOverview(data);
  renderStats(data, curMode);
  renderMatches(data);
}

function openPCenter(): void {
  sound.init();
  setNavTab('profile');
  showOverlay('lobby', false);
  showOverlay('settings', false);
  showOverlay('friends', false);
  showOverlay('profile', true);
  refreshAccountUi();
  void renderAll();
  switchPage('overview');
}

// ---- 账号操作 (从旧 profile.ts 迁移) ----
function bindAvatarUpload(): void {
  const btn = document.getElementById('pf-btn-avatar');
  const fileInput = document.getElementById('pf-avatar-file') as HTMLInputElement | null;
  if (!fileInput) return;
  btn?.addEventListener('click', () => {
    sound.init();
    if (!isLoggedIn()) { toast('请先注册或登录'); return; }
    fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0]; fileInput.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { toast('头像图片过大（≤2MB）'); return; }
    const ext = (f.name.split('.').pop() ?? '').toLowerCase();
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) { toast('仅支持 png/jpg/webp 格式'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? '');
      void uploadAvatar(data, ext).then((r) => { toast(r.ok ? '头像已更新' : (r.error ?? '上传失败')); if (r.ok) refreshAccountUi(); });
    };
    reader.readAsDataURL(f);
  });
}

/** 个人中心初始化 (main.ts 调用): 入口 + 菜单 + 子tab + 账号操作 */
export function setupPCenter(): void {
  document.getElementById('nav-profile')?.addEventListener('click', openPCenter);
  document.querySelectorAll<HTMLElement>('#profile .pc-side-item').forEach((el) => el.addEventListener('click', () => switchPage(el.dataset.pc ?? 'overview')));
  document.querySelectorAll<HTMLElement>('#profile .pc-subtab').forEach((el) => el.addEventListener('click', () => switchStatsMode(el.dataset.st ?? 'all')));
  // 账号操作
  const rename = document.getElementById('pf-btn-rename');
  rename?.addEventListener('click', () => {
    sound.init();
    const input = document.getElementById('rename-input') as HTMLInputElement | null;
    if (input) input.value = displayName();
    showOverlay('rename-dialog', true);
  });
  bindAvatarUpload();
  document.getElementById('pf-btn-logout')?.addEventListener('click', () => {
    signOutLocal();
    if (currentNetMatch) { currentNetMatch.authed = false; currentNetMatch.accountNickname = null; }
    refreshAccountUi(); toast('已退出登录');
    // v1.2.17: 退出登录回到登录/注册着陆页 (全屏覆盖个人中心), 重新登录成功即返大厅
    openAccountDialog('login');
    void renderAll();
  });
  document.getElementById('pf-btn-register')?.addEventListener('click', () => openAccountDialog('register'));
  document.getElementById('pf-btn-login')?.addEventListener('click', () => openAccountDialog('login'));
}
