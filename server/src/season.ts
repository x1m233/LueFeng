// 赛季定义 (v1.3.2 S1): 纯计算, 不落库 — 以 SEASON0_START 为 S1 起点, 每 30 天一赛季
// 未来若要赛季战绩/结算落库, 在 db.ts 加 season 表; 当前赛季信息由 /api/profile 下发展示

const DAY = 24 * 3600 * 1000;
export const SEASON_DAYS = 30;
// S1 起点: 2026-08-28 00:00 UTC (首个排位赛季上线日)
const SEASON0_START = Date.UTC(2026, 7, 28);

export interface SeasonInfo {
  id: string;        // 'S1'
  start: number;     // 赛季开始时间戳
  end: number;       // 赛季结束时间戳
  daysLeft: number;  // 剩余天数
  daysTotal: number;
}

/** 当前赛季 (纯计算): 按 SEASON0_START 起每 SEASON_DAYS 天滚一个赛季号 */
export function getCurrentSeason(now = Date.now()): SeasonInfo {
  const idx = Math.floor((now - SEASON0_START) / (SEASON_DAYS * DAY));
  const start = SEASON0_START + idx * SEASON_DAYS * DAY;
  const end = start + SEASON_DAYS * DAY;
  const daysLeft = Math.max(0, Math.ceil((end - now) / DAY));
  return { id: 'S' + (idx + 1), start, end, daysLeft, daysTotal: SEASON_DAYS };
}

/** 赛季结算段位重置 (缓冲 2 段): 下赛季从当前段位往下退 2 档 (如 S→A+, A→B+); 未定级/u 保留 */
export function nextSeasonTier(currentTier: string): string {
  const ORDER = ['unranked', 'D', 'D+', 'C', 'C+', 'B', 'B+', 'A', 'A+', 'S'];
  const i = ORDER.indexOf(currentTier);
  if (i <= 2) return 'D';          // 未定级/D/D+ 退到底 D (无缓冲空间)
  return ORDER[Math.max(2, i - 2)]; // 往后退 2 档
}
