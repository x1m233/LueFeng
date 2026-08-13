// 召唤物受击顿帧验证 (派工单-召唤物受击顿帧-AI03-20260813)
// 用法: npx tsx tools/verify-summon-hitstop.ts
// 验证: 2v2 共享核心 TeamSim — 分身/假身受 hit 冻结模拟 (普攻 0.035s ≈ 3 tick / 大伤害 0.06s ≈ 4 tick @60Hz),
//       dot/silent 不冻结; 英雄原有顿帧行为不变; 受击 popup 与假身受击计数不变。
import { TeamSim, emptyInput, INTRO_END } from '../src/core/TeamSim';
import type { HeroId } from '../src/core/types';

const DT = 1 / 60;
const ids = ['liuzezhong', 'wuxiaojun', 'zhangxuanhao', 'huyufan'] as [HeroId, HeroId, HeroId, HeroId];
const sim = new TeamSim(ids, 'standard');
const none = [emptyInput(), emptyInput(), emptyInput(), emptyInput()];
const moveLeft = (): typeof none => [emptyInput(), emptyInput(), { ...emptyInput(), moveX: -1 }, emptyInput()];

// 跑完入场冻结 (3.1s), 进入正常推进
const introSteps = Math.ceil(INTRO_END / DT) + 10;
for (let i = 0; i < introSteps; i++) sim.step(DT, none);

// 蓝方刘泽中 (槽0) 造一个假身 + 一个分身
sim.summons.create(sim.heroes[0], { kind: 'decoy', pos: { x: sim.heroes[0].pos.x + 50, y: sim.heroes[0].pos.y }, life: 10, damageRatio: 0, hitsLeft: 5 });
sim.summons.create(sim.heroes[0], { kind: 'clone', pos: { x: sim.heroes[0].pos.x + 90, y: sim.heroes[0].pos.y }, life: 10, damageRatio: 0.5 });
const decoy = sim.summons.list[0];
const clone = sim.summons.list[1];

// 观测手段: 红方英雄 (槽2) 带 moveX=-1; 顿帧期间 step 提前 return → 位置不变, 恢复推进后位置变化
// 0.035s = 2.1 tick → 冻结 3 tick; 0.06s = 3.6 tick → 冻结 4 tick (step 先判 hitStop>0 再递减)
const frozenTicks = (hit: () => void): number => {
  hit();
  const x0 = sim.heroes[2].pos.x;
  let n = 0;
  while (n < 12) {
    sim.step(DT, moveLeft());
    if (sim.heroes[2].pos.x !== x0) break; // 模拟恢复推进
    n++;
  }
  return n;
};

let pass = true;
const check = (name: string, ok: boolean, detail: string): void => {
  console.log(`${ok ? '✓' : '✗'} ${name} — ${detail}`);
  if (!ok) pass = false;
};

// 1. 假身受普攻 (35 < 70) → 顿帧 0.035s, 且 popup 飘字 + hitsLeft 计数不变
let popupSeen = false;
let n = frozenTicks(() => {
  decoy.hero.onDamaged!(35, 'hit');
  popupSeen = sim.events.some((e) => e.type === 'popup'); // step 会清空事件, 需在受击当下取
});
check('假身受普攻触发顿帧 0.035s', n === 3, `冻结 ${n} tick (期望 3)`);
check('假身受击弹伤害数字', popupSeen, 'popup 事件存在');
check('假身受击计数不变', decoy.hitsLeft === 4, `hitsLeft=${decoy.hitsLeft} (期望 4)`);

// 2. 假身受 dot / silent → 不顿帧
n = frozenTicks(() => decoy.hero.onDamaged!(12, 'dot'));
check('假身受 dot 不触发顿帧', n === 0, `冻结 ${n} tick (期望 0)`);
n = frozenTicks(() => decoy.hero.onDamaged!(35, 'silent'));
check('假身受 silent 不触发顿帧', n === 0, `冻结 ${n} tick (期望 0)`);

// 3. 分身受普攻 → 顿帧 0.035s; 大伤害 → 0.06s
n = frozenTicks(() => clone.hero.onDamaged!(35, 'hit'));
check('分身受普攻触发顿帧 0.035s', n === 3, `冻结 ${n} tick (期望 3)`);
n = frozenTicks(() => clone.hero.onDamaged!(70, 'hit'));
check('分身受大伤害触发顿帧 0.06s', n === 4, `冻结 ${n} tick (期望 4)`);

// 4. 英雄原有顿帧行为不变 (普攻 / dot / 大伤害)
n = frozenTicks(() => sim.heroes[0].onDamaged!(35, 'hit'));
check('英雄受普攻顿帧不变 0.035s', n === 3, `冻结 ${n} tick (期望 3)`);
n = frozenTicks(() => sim.heroes[0].onDamaged!(10, 'dot'));
check('英雄受 dot 不顿帧 (未变)', n === 0, `冻结 ${n} tick (期望 0)`);
n = frozenTicks(() => sim.heroes[0].onDamaged!(80, 'hit'));
check('英雄受大伤害顿帧不变 0.06s', n === 4, `冻结 ${n} tick (期望 4)`);

console.log(pass ? '✓ 召唤物受击顿帧验证通过' : '✗ 存在失败项');
process.exit(pass ? 0 : 1);
