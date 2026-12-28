// 内核特征测试 — TeamSim 2v2 共享核心 (服务器权威 / 客户端复用同一份)
// 锁定: 入场冻结 / 目标选择与锁定切换 / 技能与召唤物事件 / 顿帧 / 击杀归属与计分 / 复活 / 超时判胜 / 血包 / 快照
// 运行: npx tsx test-teamsim.ts (cwd = server/)
import { test, section, finish, approx, assert } from './test-util';
import { TeamSim, emptyInput, INTRO_END, heroSnapshot } from '../src/core/TeamSim';
import type { NetInput } from '../src/core/TeamSim';
import { createStandardMap, createRingArenaMap } from '../src/core/MapDef';
import type { MapId } from '../src/core/MapDef';

const DT = 1 / 60;
const ids = ['wuxiaojun', 'zhangxuanhao', 'huyufan', 'wanghaozhe'] as [ 'wuxiaojun', 'zhangxuanhao', 'huyufan', 'wanghaozhe'];
const zero = (): NetInput => emptyInput();
const allNone = (): (NetInput | null)[] => [zero(), zero(), zero(), zero()];
const STEP_N = Math.round(INTRO_END / DT) + 1; // 3.1s → 187 步后模拟真实处于"已开打"

/** 跳过入场冻结: 返回已进入正常推进的 sim */
function liveSim(mapId: MapId = 'standard', team: typeof ids = ids): TeamSim {
  const sim = new TeamSim(team, mapId);
  for (let i = 0; i < STEP_N; i++) sim.step(DT, allNone());
  return sim;
}
const evTypes = (sim: TeamSim) => sim.events.map((e) => e.type);

// ============================================================
section('构造 / 入场冻结');
test('4 英雄槽位 [蓝0,蓝1,红0,红1], 同队并排 ±120 出生', () => {
  const sim = new TeamSim(ids, 'standard');
  const map = createStandardMap();
  assert.deepEqual(sim.heroes.map((h) => h.team), ['blue', 'blue', 'red', 'red']);
  assert.deepEqual(sim.heroes.map((h) => h.id), ids);
  assert.deepEqual(sim.heroes.map((h) => h.pos), [
    { x: map.blueSpawn.x - 120, y: map.blueSpawn.y },
    { x: map.blueSpawn.x + 120, y: map.blueSpawn.y },
    { x: map.redSpawn.x - 120, y: map.redSpawn.y },
    { x: map.redSpawn.x + 120, y: map.redSpawn.y },
  ]);
  assert.equal(INTRO_END, 3.1);
  assert.equal(sim.match.killToWin, 10);
  assert.equal(sim.winner, null);
  assert.equal(sim.done, false);
  assert.deepEqual(sim.teamScores, [0, 0]);
  assert.deepEqual(sim.personalKills, [0, 0, 0, 0]);
});
test('入场冻结 3.1s: 前 185 帧连输入也不动, 第 186 帧起才推进', () => {
  const sim = new TeamSim(ids, 'standard');
  const inp = allNone();
  inp[0] = { ...zero(), moveX: 1 };
  const x0 = sim.heroes[0].pos.x;
  for (let i = 0; i < 186; i++) sim.step(DT, inp);
  assert.equal(sim.heroes[0].pos.x, x0, '186 帧 (3.1s) 内冻结');
  assert.equal(sim.timeLeft, 300, '冻结期间不计时');
  assert.equal(sim.events.length, 0);
  sim.step(DT, inp);
  approx(sim.heroes[0].pos.x, x0 + 320 * DT, 1e-9);
  assert.ok(sim.timeLeft < 300, '解冻后开始计时');
});
test('冻结期技能/血包均不结算', () => {
  const sim = new TeamSim(ids, 'ring');
  const inp = allNone();
  inp[0] = { ...zero(), skill1: true, skill2: true };
  for (let i = 0; i < 100; i++) sim.step(DT, inp);
  assert.equal(sim.heroes[0].skillCooldowns[0], 0);
  assert.equal(sim.heroes[0].skillCooldowns[1], 0);
  assert.equal(sim.heroes[0].pos.x, 1025 - 120);
  assert.equal(sim.pickupList.length, 0);
});
test('掉线输入 null 等价空输入不崩', () => {
  const sim = liveSim();
  const x = sim.heroes[1].pos.x;
  sim.step(DT, [null, null, null, null]);
  assert.equal(sim.heroes[1].pos.x, x);
});

// ============================================================
section('目标选择 / 锁定切换');
test('自动目标 = 最近存活敌方; 蓝0 对红0 (2080)', () => {
  const sim = liveSim();
  sim.step(DT, allNone());
  // 蓝0(280)/蓝1(520) 最近敌方都是红0(2080); 红0(2080)/红1(2320) 最近敌方都是蓝1(520)
  assert.deepEqual(sim.heroes[0].attackTarget?.pos, { x: 2080, y: 700 });
  assert.deepEqual(sim.heroes[1].attackTarget?.pos, { x: 2080, y: 700 });
  assert.deepEqual(sim.heroes[2].attackTarget?.pos, { x: 520, y: 700 });
  assert.deepEqual(sim.heroes[3].attackTarget?.pos, { x: 520, y: 700 });
});
test('switchTarget 在两名敌方间轮换锁定; 锁定目标死亡后回自动最近', () => {
  const sim = liveSim();
  const sw = allNone();
  sw[0] = { ...zero(), switchTarget: true };
  sim.step(DT, sw);
  assert.equal(sim.heroes[0].attackTarget?.pos.x, 2080, '首次切换: 显式锁定第 1 个存活候选 (红0)');
  sim.step(DT, sw);
  assert.equal(sim.heroes[0].attackTarget?.pos.x, 2320, '再切到红1');
  sim.step(DT, sw);
  assert.equal(sim.heroes[0].attackTarget?.pos.x, 2080, '再切回红0');
  // 锁红1 后把红0 杀掉 → 仍锁红1 (存活锁定优先)
  sim.step(DT, sw);
  assert.equal(sim.heroes[0].attackTarget?.pos.x, 2320);
  sim.heroes[2].takeDamage(99999);
  for (let i = 0; i < 6; i++) sim.step(DT, allNone()); // 越过击杀顿帧, 目标选择重新解析
  assert.equal(sim.heroes[0].attackTarget?.pos.x, 2320, '锁定的红1 仍存活');
  // 红1 也死 → 无目标
  sim.heroes[3].takeDamage(99999);
  for (let i = 0; i < 6; i++) sim.step(DT, allNone());
  assert.equal(sim.heroes[0].attackTarget, null);
});
test('假身进入目标候选: 红方最近目标变成假身, 普攻打在假身上', () => {
  const lzzTeam = ['liuzezhong', 'wuxiaojun', 'huyufan', 'wanghaozhe'] as typeof ids;
  const sim = liveSim('standard', lzzTeam);
  const red0 = sim.heroes[2];
  sim.summons.create(sim.heroes[0], { kind: 'decoy', pos: { x: red0.pos.x - 30, y: red0.pos.y }, life: 10, damageRatio: 0, hitsLeft: 3 });
  const attackInp = allNone();
  attackInp[2] = { ...zero(), attack: true };
  sim.step(DT, attackInp);
  assert.equal(sim.heroes[2].attackTarget?.pos.x, red0.pos.x - 30, '红0 锁定假身');
  assert.equal(sim.heroes[2].attackTarget?.pos.y, red0.pos.y);
  assert.equal(sim.summons.list[0].hitsLeft, 2, '假身吃一下普攻');
  assert.equal(red0.hp, red0.maxHp, '假身骗掉攻击, 本体不掉血');
  // 蓝0 本体没被打: 攻击目标不是蓝0
  assert.equal(sim.heroes[0].hp, sim.heroes[0].maxHp);
});

// ============================================================
section('技能 / 顿帧 / 事件序列');
test('技能事件: 蓝0 武小钧放 s1 → 事件含 skill(dash, wj-s1) 且冷却 6', () => {
  const sim = liveSim();
  const inp = allNone();
  inp[0] = { ...zero(), skill1: true };
  sim.step(DT, inp);
  assert.equal(sim.heroes[0].skillCooldowns[0] > 5.9, true);
  const skill = sim.events.find((e) => e.type === 'skill') as { type: string; kind: string; skillId: string; team: string } | undefined;
  assert.ok(skill, '应产生 skill 事件');
  assert.equal(skill!.kind, 'dash');
  assert.equal(skill!.skillId, 'wj-s1');
  assert.equal(skill!.team, 'blue');
});
test('大招方向型: 按住不放不释放, 松手那一帧才释放 (冷却 10)', () => {
  const sim = liveSim();
  sim.heroes[0].pos = { x: 500, y: 700 };
  sim.heroes[2].pos = { x: 600, y: 700 };
  const hold = allNone();
  hold[0] = { ...zero(), skillUlt: true };
  for (let i = 0; i < 10; i++) sim.step(DT, hold);
  assert.equal(sim.heroes[0].skillCooldowns[2], 0, '按住期间不释放');
  assert.equal(sim.heroes[0].aimingUlt, true);
  sim.step(DT, allNone());
  assert.equal(sim.heroes[0].skillCooldowns[2] > 9.9, true, '松手释放');
  assert.equal(sim.heroes[2]._burn?.dps, 120);
});
test('普通大招(非方向型)按下即释放: 张轩浩槽1 放大招 → 持续治疗 + 冷却 15', () => {
  const sim = liveSim();
  const inp = allNone();
  inp[1] = { ...zero(), skillUlt: true };
  sim.step(DT, inp);
  assert.ok(sim.heroes[1]._healOverTime);
  assert.ok(sim.heroes[1].skillCooldowns[2] > 14.9);
});
test('顿帧: 命中(>=70) 冻结 0.06s, 小伤害 0.035s; 冻结帧无事件不推进', () => {
  const sim = liveSim();
  const h0 = sim.heroes[0];
  h0.pos = { x: 500, y: 700 };
  sim.heroes[2].pos = { x: 600, y: 700 };
  // 大伤害: 武小钧大招 120 灼烧是 dot 不顿帧; 先用胡宇帆? 用直接 takeDamage(100,'hit') 到红0
  sim.heroes[2].takeDamage(100, 'hit');
  assert.ok(sim.events.some((e) => e.type === 'popup'));
  const before = sim.heroes[2].hp;
  // 下一次 step: hitStop=0.06 > 0 → 冻结: 事件清空, hp 不变 (红0 本身满血不动)
  sim.step(DT, allNone());
  assert.equal(sim.events.length, 0, '冻结帧不产出事件');
  assert.equal(sim.heroes[2].hp, before);
});
test('dot/silent 不触发顿帧', () => {
  const sim = liveSim();
  const inp = allNone();
  // 先跑正常一帧
  sim.step(DT, inp);
  const cd0 = sim.heroes[0].skillCooldowns[0];
  sim.heroes[2].takeDamage(10, 'dot');
  sim.step(DT, inp); // 不冻结: 应正常推进
  assert.equal(sim.heroes[2].hp < sim.heroes[2].maxHp, true);
  assert.equal(sim.heroes[0].skillCooldowns[0], cd0);
});

// ============================================================
section('伤害统计 / 击杀 / 复活 / 胜负');
test('popup 事件与队伍承伤统计: 红0(胡宇帆 甲 0.1) 受 100 hit → 90', () => {
  const sim = liveSim();
  sim.heroes[2].takeDamage(100, 'hit');
  const pop = sim.events.find((e) => e.type === 'popup') as { dmg: number; kind: string; team: string; heal: boolean } | undefined;
  assert.ok(pop);
  assert.deepEqual([pop!.dmg, pop!.kind, pop!.team, pop!.heal], [90, 'hit', 'red', false]);
  assert.deepEqual(sim.totalDamage, [90, 0]);
});
test('击杀归属最后一击者: 蓝0 普攻击杀红0 → 蓝队 +1, 蓝0 个人 +1, kill 事件齐名', () => {
  const sim = liveSim();
  sim.heroes[2].hp = 30; // 一下普攻必死 (武小钧 85×0.78=66.3)
  sim.heroes[2].pos = { x: 380, y: 700 };
  sim.heroes[0].pos = { x: 300, y: 700 };
  const inp = allNone();
  inp[0] = { ...zero(), attack: true };
  let killEv: { killerSide: string; killerName: string; victimName: string } | null = null;
  for (let i = 0; i < 30 && !killEv; i++) {
    sim.step(DT, inp);
    const k = sim.events.find((e) => e.type === 'kill');
    if (k) killEv = k as unknown as typeof killEv;
  }
  assert.ok(killEv, '应出现 kill 事件');
  assert.deepEqual(killEv, { type: 'kill', killerSide: 'player', killerName: '武小钧', victimName: '胡宇帆' });
  assert.deepEqual(sim.teamScores, [1, 0]);
  assert.deepEqual(sim.personalKills, [1, 0, 0, 0]);
});
test('直接 takeDamage 无归属: 顿帧过后仍给队伍计分, killerSide 落 "enemy"/"敌方"', () => {
  const sim = liveSim();
  sim.heroes[2].takeDamage(99999); // hit 触发顿帧: 接下来 4 帧冻结, 第 5 帧才跑击杀检测
  for (let i = 0; i < 6; i++) sim.step(DT, allNone());
  assert.deepEqual(sim.teamScores, [1, 0]);
  assert.deepEqual(sim.personalKills, [0, 0, 0, 0]);
});
test('击杀事件字段: 无归属击杀 killerSide=enemy / killerName=敌方', () => {
  const sim = liveSim();
  sim.heroes[2].takeDamage(99999);
  let k: { killerSide: string; killerName: string; victimName: string } | null = null;
  for (let i = 0; i < 6 && !k; i++) {
    sim.step(DT, allNone());
    const e = sim.events.find((x) => x.type === 'kill');
    if (e) k = e as unknown as typeof k;
  }
  assert.ok(k);
  assert.equal(k!.killerSide, 'enemy');
  assert.equal(k!.killerName, '敌方');
  assert.equal(k!.victimName, '胡宇帆');
});
test('红方击杀蓝方 → 红队得分; 死亡复活时间递增 (5→7) 且回红方出生点满血无敌', () => {
  const sim = liveSim();
  sim.heroes[0].takeDamage(99999);
  for (let i = 0; i < 6; i++) sim.step(DT, allNone());
  assert.deepEqual(sim.teamScores, [0, 1]);
  const h0 = sim.heroes[0];
  assert.equal(h0.state, 'dead');
  approx(h0.respawnTimer, 5, 0.2);
  // 跑 5.1s: 复活到 redSpawn? 不 — 蓝方回 blueSpawn (400,700)
  for (let i = 0; i < 320; i++) sim.step(DT, allNone());
  assert.equal(h0.state, 'alive');
  assert.equal(h0.hp, h0.maxHp);
  assert.deepEqual(h0.pos, { x: 400, y: 700 }, '复活回地图出生点中心 (非槽位偏移)');
  assert.equal(h0.invincible, true);
  // 再死一次 → 计时 7
  h0.invincible = false;
  h0.takeDamage(99999);
  assert.equal(h0.respawnTimer, 7);
});
test('先到 10 杀即胜: 蓝队 10 分 → winner=blue, done=true, 之后冻结', () => {
  const sim = liveSim();
  const push = () => { for (let j = 0; j < 6; j++) sim.step(DT, allNone()); }; // 越过顿帧让击杀检测跑到
  for (let i = 0; i < 10; i++) {
    sim.heroes[2].takeDamage(99999);
    push();
    if (i < 9) {
      sim.heroes[2].respawn({ x: 2080, y: 700 });
      sim.heroes[2].invincible = false; // respawn 自带 2s 无敌, 清掉以便下一杀
      sim.heroes[2].invincibleTimer = 0;
      push(); // 让 wasDead 复位
    }
  }
  assert.deepEqual(sim.teamScores, [10, 0]);
  assert.equal(sim.winner, 'blue');
  assert.equal(sim.done, true);
  const t = sim.timeLeft;
  sim.step(DT, allNone());
  assert.equal(sim.timeLeft, t, '终局后不再计时');
});
test('超时 (300s): 击杀多者胜; 击杀相同则比队伍总伤害; 都相同判平', () => {
  const sim = liveSim();
  for (let i = 0; i < 18200; i++) sim.step(DT, allNone());
  assert.ok(sim.done, '应超时结束');
  assert.equal(sim.winner, 'draw');

  const sim2 = liveSim();
  sim2.heroes[2].takeDamage(99999);
  sim2.step(DT, allNone()); // 蓝队 1 杀
  for (let i = 0; i < 18200; i++) sim2.step(DT, allNone());
  assert.equal(sim2.winner, 'blue');
});

// ============================================================
section('血包 / 召唤物 / 快照');
test('环形图血包: 开打后 ~3.2s 刷满 5 点; 站中央吃超级 +250 并广播 pickup+popup(heal)', () => {
  const sim = liveSim('ring');
  const ring = createRingArenaMap();
  for (let i = 0; i < 200; i++) sim.step(DT, allNone()); // +3.33s
  assert.equal(sim.pickupList.length, 5);
  const h0 = sim.heroes[0];
  h0.hp = 100;
  h0.pos = { x: ring.pickupSpawns[4].x, y: ring.pickupSpawns[4].y };
  sim.step(DT, allNone());
  approx(h0.hp, 100 + 250 + 3 * DT, 1e-6); // 先回血(3/s)再吃包
  const pickup = sim.events.find((e) => e.type === 'pickup') as unknown as { kind: string; team: string } | undefined;
  assert.ok(pickup, '应广播 pickup 事件');
  assert.equal(pickup!.kind, 'super-heal-pickup');
  assert.equal(pickup!.team, 'blue');
  const healPop = sim.events.find((e) => e.type === 'popup' && (e as unknown as { heal: boolean }).heal === true) as unknown as { dmg: number } | undefined;
  assert.ok(healPop);
  assert.equal(healPop!.dmg, 250);
});
test('刘泽中放 s1 → 召唤分身进入 summons, 幻心被动使本体伤害 +12%', () => {
  const team = ['liuzezhong', 'wuxiaojun', 'huyufan', 'wanghaozhe'] as typeof ids;
  const sim = liveSim('standard', team);
  const inp = allNone();
  inp[0] = { ...zero(), skill1: true };
  sim.step(DT, inp);
  assert.equal(sim.summons.list.length, 1);
  sim.step(DT, allNone()); // 被动在下一步开头按在场召唤物重算
  assert.equal(sim.summons.list[0].kind, 'clone');
  assert.equal(sim.summons.list[0].hero.stats.attackDamage, 28);
  assert.equal(sim.heroes[0]._summonBonus, 0.12);
  // 分身 5s 后消失, 被动回到 0
  for (let i = 0; i < 320; i++) sim.step(DT, allNone());
  assert.equal(sim.summons.list.length, 0);
  assert.equal(sim.heroes[0]._summonBonus, 0);
});
test('heroSnapshot: 字段齐全且为拷贝', () => {
  const sim = liveSim();
  const h0 = sim.heroes[0];
  h0.hp = 123.6;
  h0.shield = 12.4;
  h0.aimingUlt = true;
  h0.attackIntent = true;
  h0._empoweredAttack = true;
  h0.invisible = true;
  const s = heroSnapshot(h0);
  assert.equal(s.id, 'wuxiaojun');
  assert.equal(s.team, 'blue');
  assert.equal(s.hp, 124);
  assert.equal(s.shield, 12);
  assert.equal(s.maxHp, 650);
  assert.equal(s.aimingUlt, true);
  assert.equal(s.attackIntent, true);
  assert.equal(s.empoweredAttack, true);
  assert.equal(s.invisible, true);
  assert.notEqual(s.pos, h0.pos);
  assert.notEqual(s.skillCooldowns, h0.skillCooldowns);
  assert.deepEqual(s.attackTarget, { x: h0.attackTarget!.pos.x, y: h0.attackTarget!.pos.y });
});

test('时光裂隙 2v2: 掩体仍挡普攻 LOS (隔墙对点不掉血, 冷却照走)', () => {
  const sim = liveSim('epoch');
  const blue0 = sim.heroes[0]; // 武小钧 射程 140
  const red0 = sim.heroes[2];  // 胡宇帆
  blue0.pos.x = 100; blue0.pos.y = 600;
  red0.pos.x = 230; red0.pos.y = 600; // 隔竖墙 {170,540,70,280}, 距 130 ≤ 140
  const attack = allNone();
  attack[0] = { ...zero(), attack: true };
  sim.step(DT, attack);
  assert.equal(blue0.attackCooldown > 0, true, '普攻被 LOS 截断仍进冷却');
  assert.equal(red0.hp, red0.maxHp, '隔墙不造成伤害');
});
test('2v2 TeamSim 掩体碰撞 (clampObstacles): epoch 图站进竖墙内部 → 按最近边推出', () => {
  const sim = liveSim('epoch');
  const blue0 = sim.heroes[0];
  blue0.pos.x = 200; blue0.pos.y = 600; // 掩体 {170,540,70,280} 严格内部 → 推到 x=170
  sim.step(DT, allNone());
  assert.equal(blue0.pos.x, 170);
  assert.equal(blue0.pos.y, 600);
  // 召唤物同样被推 (clampHero 也作用于 summons)
  const sum = (sim as unknown as { summons: { create: (o: unknown, c: { kind: string; pos: { x: number; y: number }; life: number; damageRatio: number; hitsLeft?: number }) => void } }).summons;
  sum.create(sim.heroes[1], { kind: 'decoy', pos: { x: 1500, y: 700 }, life: 5, damageRatio: 0, hitsLeft: 3 }); // 掩体 {1180,540,70,280} 右侧外 → 不动
  sum.create(sim.heroes[1], { kind: 'decoy', pos: { x: 1200, y: 700 }, life: 5, damageRatio: 0, hitsLeft: 3 }); // 内部 (离左边 20 < 离右边 50) → 按最近边推回 x=1180
  sim.step(DT, allNone());
  const list = (sim as unknown as { summons: { list: { hero: { pos: { x: number; y: number } } }[] } }).summons.list;
  assert.deepEqual(list.map((s) => Math.round(s.hero.pos.x)), [1500, 1180]);
});

finish('test-teamsim');




