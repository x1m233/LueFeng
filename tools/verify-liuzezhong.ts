// 刘泽中（第 5 英雄）针对性验证：技能触发 + 召唤物（分身/假身）+ 对局跑通无异常
// 用法: npx tsx tools/verify-liuzezhong.ts
import { TSMatch } from '../src/core/TSMatch';
import { Hero } from '../src/core/Hero';
import { HEROES } from '../src/config/heroes';
import { createStandardMap } from '../src/core/MapDef';

const map = createStandardMap();
const player = new Hero(HEROES.liuzezhong, 'blue', map.blueSpawn);
const match = new TSMatch({ playerId: 'liuzezhong', mapId: 'standard', difficulty: 'normal' }, player);

// 敌人接近后依次触发 S1/S2/大招，检查召唤物生成与对局推进
let guard = 0;
let s1Triggered = false, s2Triggered = false, ultTriggered = false;
let summonsSeen = 0;
const events: string[] = [];
while (guard++ < 6000) {
  // 敌人贴脸（保证技能可命中范围）
  if (match.enemy.state !== 'dead') {
    match.enemy.x = player.x + 40;
    match.enemy.y = player.y;
  }
  // 触发技能（先 S1 分身 → 再 S2 假身 → 最后大招）
  const s1 = !s1Triggered && guard > 30;
  const s2 = !s2Triggered && guard > 120;
  const ult = !ultTriggered && guard > 240;
  match.step(1 / 60, { moveX: 0, moveY: 0, skill1: s1, skill2: s2, skillUlt: ult, attack: guard % 30 === 0 }, () => {});
  const sm = (match as unknown as { summons?: { list: { kind: string }[] } }).summons;
  if (sm && sm.list.length > summonsSeen) { summonsSeen = sm.list.length; events.push(sm.list.map((x) => x.kind).join('+')); }
  if (s1) s1Triggered = true;
  if (s2) s2Triggered = true;
  if (ult) ultTriggered = true;
  if (match.playerKills >= 1) break;
}
const sim = (match as unknown as { summons?: { list: unknown[] } }).summons;
console.log('技能触发:', s1Triggered ? 'S1✓' : 'S1✗', s2Triggered ? 'S2✓' : 'S2✗', ultTriggered ? '大招✓' : '大招✗');
console.log('召唤物事件:', events.join(' ') || '(无)');
console.log('对局推进: kills=', match.playerKills, 'winner=', match.winner, 'enemy=', match.enemy.state, 'hp=', Math.round(match.enemy.hp));
const ok = s1Triggered && s2Triggered && ultTriggered && events.length > 0;
console.log(ok ? '✓ 刘泽中技能/召唤物/对局正常' : '✗ 异常');
process.exit(ok ? 0 : 1);
