// 回归测试: 单机 AI 对局 — AI/玩家死亡后应 5 秒复活 (respawnDuration=5, 递增 +2)
// 历史 bug: TSMatch 只递减 respawnTimer 无人调用 respawn → 死后永不复活 (v0.83.0 修复)
// 用法: npx tsx tools/verify-respawn.ts
import { TSMatch } from '../src/core/TSMatch';
import { Hero } from '../src/core/Hero';
import { HEROES } from '../src/config/heroes';
import { createStandardMap } from '../src/core/MapDef';

const map = createStandardMap();
const player = new Hero(HEROES.wuxiaojun, 'blue', map.blueSpawn);
const match = new TSMatch({ playerId: 'wuxiaojun', mapId: 'standard', difficulty: 'normal' }, player);

// 打死 enemy
match.enemy.takeDamage(99999);
if (match.enemy.state !== 'dead') { console.error('✗ 前置失败: enemy 未进入死亡'); process.exit(1); }

// 推进 6 秒 (respawnDuration=5, 应复活)
for (let i = 0; i < 6 * 60; i++) {
  match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {});
}
const ok = match.enemy.state === 'alive' && match.enemy.hp === match.enemy.maxHp;
console.log(`6s 后 enemy: ${match.enemy.state} hp:${match.enemy.hp}/${match.enemy.maxHp}`);
console.log(ok ? '✓ AI 正常复活' : '✗ AI 未复活');
process.exit(ok ? 0 : 1);
