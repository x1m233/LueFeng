// 赛季惰性结算 — 从 db.ts 抽出 (2026-12 P2)
// 单个事务边界: 重置 rating + 清星 + 写 season_results + 发钻石奖励
// 这里不做任何 db 连接管理, 由调用方注入依赖 (deps.db 必须是 AuthDb 持有的同一个连接, 事务才生效)
import type Database from 'better-sqlite3';
import { getCurrentSeason, seasonResetPlan } from './season';

/** 赛季结算结果 (惰性结算一次; 个人中心展示「上赛季结算」) */
export interface SeasonSettlement {
  seasonId: string;
  finalTier: string;
  nextTier: string;
  rewardDiamond: number;
}

/** 结算所需的外部能力 (AuthDb 提供真实现; 测试可注入包装以模拟中途失败) */
export interface SeasonSettleDeps {
  db: Database.Database;
  getStar(userId: number): number;
  placementMatches(userId: number): number;
  tierOf(rating: number, stars: number, placementCount: number): { tier: string };
  addCurrency(userId: number, goldDelta: number, diamondDelta?: number): { gold: number; diamond: number };
}

/**
 * 惰性赛季结算 (每人每赛季一次): 新赛季首次触达时按缓冲规则重置段位 + 发荣誉奖励
 * 规则: D~S 统一退 2 档 (S→A、A→B、…、C→D, D/D+ 退到底 D); 未定级保留不动
 * 幂等: 已是当前赛季 / 无评分记录 → 返回 null, 不重复发奖
 * 事务失败: 整段回滚 (rating/星/结算记录/钻石全部保持原状), 记日志后返回 null (不让个人中心等读路径 500)
 */
export function settleSeasonIfNeeded(deps: SeasonSettleDeps, userId: number): SeasonSettlement | null {
  const { db } = deps;
  const season = getCurrentSeason();
  const seasonId = season.id;
  const row = db.prepare('SELECT rating, season_id, updated_at FROM user_ratings WHERE user_id = ?').get(userId) as
    | { rating: number; season_id: string | null; updated_at: number }
    | undefined;
  if (!row) return null;                        // 未打过排位: 无评分可结算
  if (row.season_id === seasonId) return null;  // 本赛季已结算
  // 存量数据 (season_id 为空): 若评分在本赛季内更新过, 说明玩家本季已开打 → 只补标记, 不重置不惩罚
  if (row.season_id == null && row.updated_at >= season.start) {
    db.prepare('UPDATE user_ratings SET season_id = ? WHERE user_id = ?').run(seasonId, userId);
    return null;
  }
  const stars = deps.getStar(userId);
  const placement = deps.placementMatches(userId);
  const finalTier = deps.tierOf(row.rating, stars, placement).tier;
  const plan = seasonResetPlan(finalTier); // 纯逻辑: 目标段位 / 落点分数 / 钻石奖励
  const nextTier = plan.nextTier;
  const reward = plan.reward;
  const nextRating = plan.nextRating == null ? row.rating : plan.nextRating;
  const now = Date.now();
  const tx = db.transaction(() => {
    db.prepare('UPDATE user_ratings SET rating = ?, season_id = ?, updated_at = ? WHERE user_id = ?').run(nextRating, seasonId, now, userId);
    db.prepare('UPDATE user_stars SET stars = 0, updated_at = ? WHERE user_id = ?').run(now, userId);
    db.prepare(
      'INSERT OR REPLACE INTO season_results (user_id, season_id, final_rating, final_tier, next_tier, reward_diamond, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(userId, seasonId, row.rating, finalTier, nextTier, reward, now);
    if (reward > 0) deps.addCurrency(userId, 0, reward);
  });
  try {
    tx();
  } catch (e) {
    console.error('[season] 赛季结算失败, 已回滚', userId, e);
    return null;
  }
  return { seasonId, finalTier, nextTier, rewardDiamond: reward };
}