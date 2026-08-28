// 玩家资产/解锁 (v1.3.3): 货币 + 英雄拥有物 共享读取与购买
// 解锁判定: 免费英雄恒解锁; 登录玩家按拥有物; 无 token/拉取失败→全部解锁(不锁, 保现有体验)
import { getToken } from '@ui/account';
import { isFreeHero, heroCostGold } from '@config/heroes';
import type { HeroId } from '@core/types';

export interface AssetsState {
  gold: number;
  diamond: number;
  owned: Set<string>;
}

let cache: AssetsState | null = null;

/** 拉取资产 (缓存; force 强制刷新); 无 token / 失败返回 null (调用方按「全解锁」处理) */
export async function loadAssets(force = false): Promise<AssetsState | null> {
  if (cache && !force) return cache;
  const token = getToken();
  if (!token) { cache = null; return null; }
  try {
    const r = await fetch(`/api/profile?token=${encodeURIComponent(token)}`);
    const j = await r.json();
    if (j && j.assets) {
      const rows = (j.assets.owned ?? []) as { item_type: string; item_id: string }[];
      const owned = new Set(rows.filter((o) => o.item_type === 'hero').map((o) => o.item_id));
      cache = { gold: j.assets.gold, diamond: j.assets.diamond, owned };
      return cache;
    }
  } catch { /* 网络失败 → 全解锁 */ }
  cache = null;
  return null;
}

/** 英雄是否解锁: 免费恒真; assets 未知(未登录/失败)→真; 否则按拥有物 */
export function isHeroUnlocked(id: HeroId, assets: AssetsState | null): boolean {
  if (isFreeHero(id)) return true;
  if (!assets) return true;
  return assets.owned.has(id);
}

/** 英雄解锁金币价 (免费=0) */
export function heroUnlockCost(id: HeroId): number {
  return heroCostGold(id);
}

/** 购买英雄 → 'ok' | 'insufficient' | 'already' | 'fail' */
export async function buyHero(id: HeroId): Promise<'ok' | 'insufficient' | 'already' | 'fail'> {
  const token = getToken();
  if (!token) return 'fail';
  try {
    const r = await fetch('/api/shop/buy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, itemType: 'hero', itemId: id }),
    });
    const j = await r.json();
    if (j && j.ok) { cache = await loadAssets(true); return 'ok'; }
    if (!j) return 'fail';
    if (j.reason === 'insufficient') return 'insufficient';
    if (j.reason === 'already_owned') return 'already';
    return 'fail';
  } catch { return 'fail'; }
}
