// 回归测试: 单机对局 3 杀应获胜 (killToWin=3) — 模拟玩家持续攻击直到 3 杀
// 历史 bug 链: ① v0.83.0 前无复活 (verify-respawn) ② v0.77.0 删 16s 兜底块时
//   input.clearTriggers/return 残留进 timerText if 块 → 每帧提前返回, 胜负判定永不执行
//   (单机 3:0 不结算, v0.84.0 修复 main.ts 括号结构) — 本测试锁住 Match 层 3 杀必赢
// 用法: npx tsx tools/verify-win.ts
import { TSMatch } from '../src/core/TSMatch';
import { Hero } from '../src/core/Hero';
import { HEROES } from '../src/config/heroes';
import { createStandardMap } from '../src/core/MapDef';

const map = createStandardMap();
const player = new Hero(HEROES.wuxiaojun, 'blue', map.blueSpawn);
const match = new TSMatch({ playerId: 'wuxiaojun', mapId: 'standard', difficulty: 'normal' }, player);

// 玩家持续攻击 enemy (无敌窗口自动跳过): 直到 playerKills >= 3
let guard = 0;
const hits: string[] = [];
while (match.playerKills < 3 && guard++ < 6000) {
  if (match.enemy.state !== 'dead') match.enemy.takeDamage(99999);
  match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {});
  if (match.playerKills >= 1 && hits.length < 6) {
    hits.push(`t=${(guard / 60).toFixed(1)}s kills=${match.playerKills} win=${match.winner} enemy=${match.enemy.state} inv=${match.enemy.invincible}`);
  }
}
console.log('过程采样:', hits.join(' | '));
console.log('最终: playerKills=', match.playerKills, 'winner=', match.winner, 'enemyKills=', match.enemyKills);
const ok = match.winner === 'player';
console.log(ok ? '✓ 3 杀获胜正常' : '✗ 3:0 未获胜 (bug 复现)');
process.exit(ok ? 0 : 1);
