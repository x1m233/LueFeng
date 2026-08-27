// 掠锋 — 个人数据页 (v5 战绩/成就)
// 顶部个人卡片 + 核心数据圆环/数值 + 战绩走势曲线 (近 20 场) + 成就墙
// 数据源: GET /api/profile (token 鉴权) — 后端记录真实对局, 未登录/无对局显示占位
import { getToken, displayName, displayUid, getAvatar } from '@ui/account';
import { setNavTab, showOverlay } from './lobby';

interface ProfileSummary {
  matches: number;
  wins: number;
  losses: number;
  draws: number;
  kills: number;
  winRate: number;
  avgKills: number;
}
interface ProfileHistory {
  mode: string;
  heroId: string | null;
  result: string;
  kills: number;
  createdAt: number;
}
interface ProfileAchievement {
  id: string;
  title: string;
  desc: string;
  icon: string;
  unlockedAt: number;
}
interface ProfileData {
  nickname: string | null;
  uid: string | null;
  avatar: string | null;
  summary: ProfileSummary;
  history: ProfileHistory[];
  achievements: ProfileAchievement[];
  rating: { points: number; tier: string; stars: number; elite: string | null };
}

/** 拉取战绩数据 (token 鉴权; 未登录返回 null) */
async function fetchProfile(): Promise<ProfileData | null> {
  const token = getToken();
  if (!token) return null;
  try {
    const r = await fetch(`/api/profile?token=${encodeURIComponent(token)}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()) as ProfileData;
  } catch {
    return null;
  }
}

/** 圆环: 按比例更新 SVG 进度圈 (stroke-dasharray) — 深色盘 + 主题色弧 */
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

/** 读取主题颜色 (canvas 不支持 CSS 变量, 需解析为具体色值; token 的 css 为 hex/rgb 合法值) */
function themeColor(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || '#3b82f6';
}

/** 战绩走势: canvas 画近 20 场 (上=胜 0、下=负 0, — 连线; 带胜/负/平颜色) */
function drawChart(history: ProfileHistory[]): void {
  const canvas = document.getElementById('dt-chart-canvas') as HTMLCanvasElement | null;
  const tag = document.getElementById('dt-chart-tag');
  if (!canvas) return;
  if (!history.length) {
    if (tag) tag.textContent = '暂无对局';
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, rect.width);
  const h = Math.max(10, rect.height);
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // 数据: 倒序翻转 (history 是最近在前, 按时间从左到右)
  const pts = [...history].reverse();
  const padX = 8;
  const padY = 10;
  const innerW = w - padX * 2;
  const step = pts.length > 1 ? innerW / (pts.length - 1) : 0;

  // 基线 (中轴): win 向上 / lose 向下 / draw 居中
  const midY = h / 2;
  const amp = h / 2 - padY;
  const colorOf = (r: string): string => {
    if (r === 'win') return themeColor('--score');
    if (r === 'lose') return themeColor('--primary');
    return themeColor('--ally');
  };

  // 阴影网格线
  ctx.strokeStyle = 'rgba(128,128,128,0.18)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.moveTo(padX, midY);
  ctx.lineTo(w - padX, midY);
  ctx.stroke();
  ctx.setLineDash([]);

  // 连线
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const y = pts[i].result === 'win' ? midY - amp : pts[i].result === 'lose' ? midY + amp : midY;
    const x = pts.length > 1 ? padX + i * step : w / 2;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = themeColor('--primary');
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  // 描点
  for (let i = 0; i < pts.length; i++) {
    const y = pts[i].result === 'win' ? midY - amp : pts[i].result === 'lose' ? midY + amp : midY;
    const x = pts.length > 1 ? padX + i * step : w / 2;
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fillStyle = colorOf(pts[i].result);
    ctx.fill();
  }
  if (tag) tag.textContent = `近 ${pts.length} 场`;
}

/** 渲染个人数据页 (openData 时调用) */
async function renderData(): Promise<void> {
  const name = document.getElementById('dt-name');
  const uid = document.getElementById('dt-uid');
  const av = document.getElementById('dt-avatar') as HTMLImageElement | null;
  const achCount = document.getElementById('dt-ach-count');
  const tierLabel = document.getElementById('dt-tier-label');
  const tierSub = document.getElementById('dt-tier-sub');

  // 身份区
  if (name) name.textContent = displayName();
  if (uid) uid.textContent = displayUid();
  // 头像: 本地存储的相对路径 (avatars/{userId}.ext) 拼接 /avatars/; 无则隐藏
  if (av) {
    const avatar = getAvatar();
    if (avatar) {
      av.src = avatar.startsWith('/') ? avatar : `/${avatar}`;
      av.classList.remove('hidden');
    } else {
      av.classList.add('hidden');
    }
  }

  const data = await fetchProfile();
  if (!data) {
    // 未登录/无数据: 圆环置 0, 数值占位, 走势空
    setRingVal('dt-ring-win-fg', 0, '--');
    setRingVal('dt-ring-kills-fg', 0, '--');
    const set = (id: string, v: string) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('dt-n-matches', '--');
    set('dt-n-wins', '--');
    set('dt-n-kills', '--');
    drawChart([]);
    if (achCount) achCount.textContent = '0/6';
    if (tierLabel) { tierLabel.textContent = '--'; tierLabel.classList.remove('dt-tier-elite'); }
    if (tierSub) tierSub.textContent = '--';
    return;
  }

  const s = data.summary;
  setRingVal('dt-ring-win-fg', s.winRate, `${(s.winRate * 100).toFixed(0)}%`);
  setRingVal('dt-ring-kills-fg', s.avgKills / 10, s.avgKills.toFixed(1));
  const set = (id: string, v: string) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('dt-n-matches', String(s.matches));
  set('dt-n-wins', String(s.wins));
  set('dt-n-kills', String(s.kills));

  drawChart(data.history);

  // 天梯段位 (v1.2.4): 段位/精英形态 + 评分/星数
  if (data.rating) {
    const r = data.rating;
    const label = r.elite ?? r.tier;
    if (tierLabel) {
      tierLabel.textContent = label;
      tierLabel.classList.toggle('dt-tier-elite', !!r.elite);
    }
    if (tierSub) {
      tierSub.textContent = r.stars > 0 ? `${r.points} 分 · ${r.stars} 星` : `${r.points} 分`;
    }
  }

  // 成就墙
  const box = document.getElementById('dt-badges');
  if (box) {
    box.innerHTML = '';
    for (const a of data.achievements) {
      const b = document.createElement('div');
      b.className = 'dt-badge';
      b.title = a.desc;
      b.innerHTML = `<span class="dt-badge-icon">${a.icon}</span><span class="dt-badge-name">${a.title}</span>`;
      box.appendChild(b);
    }
    if (data.achievements.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dt-badge dt-badge-empty';
      empty.textContent = '完成对局解锁成就';
      box.appendChild(empty);
    }
    if (achCount) achCount.textContent = `${data.achievements.length}/6`;
  }
}

/** 打开个人数据页: 顶栏 tab 联动 + 互斥收起其他页 */
function openData(): void {
  setNavTab('data');
  showOverlay('lobby', false);
  showOverlay('settings', false);
  showOverlay('profile', false);
  showOverlay('data', true);
  void renderData();
}

/** 个人数据页初始化: tab 绑定 + 首次渲染 (main.ts 调用) */
export function setupProfileData(): void {
  document.getElementById('nav-data')?.addEventListener('click', openData);
}
