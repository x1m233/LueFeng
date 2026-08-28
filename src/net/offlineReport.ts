// P2P 局域网对局战绩上报 — 复用 /api/match-local (与在线对局同一统计库)
// 个人视角: 每玩家只报自己的 result/kills/deaths (ranked 入段位 ELO, 同在线口径)
// 离线容错: 上报失败 → 存入 localStorage 队列, 有网后自动补报 (每次进大厅 + 定时重试)
import { getToken } from '@ui/account';
import { toast } from '@ui/misc';

/** 一场待上报的对局 (个人视角) */
export interface P2pMatchReport {
  mode: '1v1' | '2v2';
  result: 'win' | 'lose' | 'draw';
  kills: number;
  deaths: number;
  /** 入队时刻 (补报顺序; 上报时填充) */
  at?: number;
}

const QUEUE_KEY = 'luefeng.p2p.reportQueue';
const RETRY_MS = 60_000;      // 补报重试间隔
const MAX_QUEUE = 50;         // 队列上限防撑爆 localStorage

/** 上报一场对局 (失败自动入离线队列) */
export function reportP2pMatch(rep: P2pMatchReport): void {
  try {
    if (!getToken()) return; // 未登录(游客)跳过 — 与在线人机上报同规则
    void post(rep).then((ok) => {
      if (!ok) enqueue(rep);
    }).catch(() => enqueue(rep));
  } catch (e) {
    console.warn('[战绩] P2P 上报异常', e);
  }
}

/** 补报入口: 有网时清空离线队列 (进大厅时调用) */
export function flushPendingReports(): void {
  if (!navigator.onLine) return;
  const q = loadQueue();
  if (q.length === 0) return;
  let timer: number | null = null;
  void (async () => {
    for (const rep of q) {
      try {
        const ok = await post(rep);
        if (!ok) break; // 未登录/过期: 停, 保留下次
        removeHead();
      } catch {
        break; // 网络失败: 停, 保留下次
      }
    }
    if (timer !== null) window.clearTimeout(timer);
  })();
}

/** 定时补报 (调用方在合适时机启动; 返回停止函数) */
export function startPendingFlusher(): () => void {
  const timer = window.setInterval(() => {
    if (navigator.onLine) flushPendingReports();
  }, RETRY_MS);
  return () => window.clearInterval(timer);
}

// --- 内部 ---

async function post(rep: P2pMatchReport): Promise<boolean> {
  const token = getToken();
  if (!token) return false;
  const domain = window.location.origin;
  if (!domain) return false;
  const resp = await fetch(`${domain}/api/match-local`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token,
      kind: 'ranked',
      mode: rep.mode,
      result: rep.result,
      kills: Math.max(0, Math.floor(rep.kills)),
      deaths: Math.max(0, Math.floor(rep.deaths)),
      difficulty: '',
    }),
  });
  // v1.3.3 对局结算掉落反馈 (assets={gold,diamond})
  try {
    const j = await resp.json();
    if (j && j.assets) {
      const parts: string[] = [];
      if (j.assets.gold > 0) parts.push(`金币 +${j.assets.gold}`);
      if (j.assets.diamond > 0) parts.push(`钻石 +${j.assets.diamond}`);
      if (parts.length) toast(`对局奖励：${parts.join(' · ')}`);
    }
  } catch { /* 忽略 */ }
  return resp.ok;
}

function loadQueue(): P2pMatchReport[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as P2pMatchReport[];
    return Array.isArray(arr) ? arr.slice(0, MAX_QUEUE) : [];
  } catch {
    return [];
  }
}

function saveQueue(q: P2pMatchReport[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(0, MAX_QUEUE)));
  } catch { /* localStorage 满/禁用: 丢弃 (不阻塞对局) */ }
}

function enqueue(rep: P2pMatchReport): void {
  const q = loadQueue();
  q.push({ ...rep, at: Date.now() });
  saveQueue(q);
}

function removeHead(): void {
  const q = loadQueue();
  q.shift();
  saveQueue(q);
}
