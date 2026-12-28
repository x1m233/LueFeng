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

/** 赛季结算段位重置 (缓冲 2 档): 下赛季从当前段位往下退 2 档 (S→A、A→B、B→C…); 未定级保留不重置
 *  修正: 旧实现下沿钳在 D+ 导致 C/C+ 只退 1 档, 且 unranked 被强行定级为 D — 现统一退 2 档、地板 D、未定级保留 */
export function nextSeasonTier(currentTier: string): string {
  const ORDER = ['unranked', 'D', 'D+', 'C', 'C+', 'B', 'B+', 'A', 'A+', 'S'];
  const i = ORDER.indexOf(currentTier);
  if (i < 0 || currentTier === 'unranked') return 'unranked'; // 未定级保留, 不强行定级
  return ORDER[Math.max(1, i - 2)]; // 退 2 档, 地板 D
}

/** 赛季结算荣誉奖励 (钻石, 非充值): 按赛季最终段位发放 */
const SEASON_DIAMOND: Record<string, number> = {
  D: 5, 'D+': 8, C: 12, 'C+': 16, B: 20, 'B+': 25, A: 30, 'A+': 40, S: 60,
};
export function seasonRewardDiamond(tier: string): number {
  return SEASON_DIAMOND[tier] ?? 0;
}

/** 段位门槛分 (段位 → 分数下限; 赛季重置落点 / 人机结算对手水平) */
export const TIER_MIN: Record<string, number> = { D: 800, 'D+': 1000, C: 1200, 'C+': 1400, B: 1600, 'B+': 1800, A: 2000, 'A+': 2200, S: 2400 };

/** 由赛季最终段位推演重置结果: 目标段位 / 重置后分数 (null=保持原分) / 钻石奖励 */
export function seasonResetPlan(finalTier: string): { nextTier: string; nextRating: number | null; reward: number } {
  if (finalTier === 'unranked') return { nextTier: 'unranked', nextRating: null, reward: 0 };
  const nextTier = nextSeasonTier(finalTier);
  return { nextTier, nextRating: TIER_MIN[nextTier] ?? null, reward: seasonRewardDiamond(finalTier) };
}
