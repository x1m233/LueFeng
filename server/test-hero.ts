// 内核特征测试 — Hero 实体 + 属性平衡表快照
// 锁定: 五英雄基础属性/技能冷却表、移动/普攻/冷却/护盾/护甲/吸血/死亡复活/控制计时/被动
// 运行: npx tsx test-hero.ts (cwd = server/)
import { test, section, finish, approx, assert } from './test-util';
import { Hero } from '../src/core/Hero';
import type { HeroDef } from '../src/core/types';
import { HEROES } from '../src/config/heroes';
import { SkillExecutor } from '../src/core/Skills';
import { createStandardMap } from '../src/core/MapDef';

const DT = 1 / 60;
const map = createStandardMap();
const EMPTY = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
const mk = (id: keyof typeof HEROES, team: 'blue' | 'red' = 'blue', x = 400, y = 700) =>
  new Hero(HEROES[id], team, { x, y });

/** 无护甲靶子 (排除护甲减免, 便于精确断言数值) */
const bareDef = (id: keyof typeof HEROES): HeroDef => ({
  ...HEROES[id],
  stats: { ...HEROES[id].stats, armor: 0 },
});

// ============================================================
section('属性平衡表快照 (改数值必须同步改表, 防误改)');
const STAT_TABLE: Record<string, { s: number[]; cd: number[] }> = {
  // [maxHp, hpRegen, moveSpeed, attackDamage, attackRange, attackSpeed, armor, lifesteal]
  wuxiaojun:    { s: [650, 3, 320, 85, 140, 1.25, 0.15, 8], cd: [6, 8, 10] },
  zhangxuanhao: { s: [850, 5, 280, 48, 110, 0.9,  0.22, 0], cd: [5, 10, 15] },
  huyufan:      { s: [400, 2, 300, 60, 320, 1.8,  0.1,  5], cd: [6, 10, 12] },
  wanghaozhe:   { s: [550, 3, 340, 70, 160, 1.4,  0.12, 8], cd: [6, 7, 12] },
  liuzezhong:   { s: [450, 2, 310, 55, 260, 1.3,  0.08, 0], cd: [10, 4, 14] },
};
for (const id of Object.keys(STAT_TABLE) as (keyof typeof HEROES)[]) {
  test(`${id} 属性/冷却与快照一致`, () => {
    const d = HEROES[id];
    const { s, cd } = STAT_TABLE[id];
    const got = [
      d.stats.maxHp, d.stats.hpRegen, d.stats.moveSpeed, d.stats.attackDamage,
      d.stats.attackRange, d.stats.attackSpeed, d.stats.armor, d.stats.lifesteal,
    ];
    assert.deepEqual(got, s);
    assert.deepEqual(d.skills.slice(0, 3).map((x) => x.cooldown), cd);
    assert.equal(d.skills[3].type, 'passive');
  });
}
test('武小钧大招为方向型(按住瞄准松开释放), 其余英雄大招非方向型', () => {
  for (const id of Object.keys(HEROES) as (keyof typeof HEROES)[]) {
    assert.equal(!!HEROES[id].skills[2].directional, id === 'wuxiaojun', id);
  }
});

// ============================================================
section('移动');
test('东移 1 秒 = +moveSpeed 像素, 坐标取副本不共享出生点引用', () => {
  const spawn = { x: 400, y: 700 };
  const h = new Hero(HEROES.wuxiaojun, 'blue', spawn);
  assert.notEqual(h.pos, spawn);
  for (let i = 0; i < 60; i++) h.tick(DT, { ...EMPTY, moveX: 1 });
  approx(h.pos.x, 400 + 320, 1e-6);
  approx(h.pos.y, 700);
  approx(h.facing, 0);
});
test('斜向输入不归一化 (各轴独立 ×moveSpeed, 手感由摇杆层负责)', () => {
  const h = mk('wuxiaojun');
  h.tick(DT, { ...EMPTY, moveX: 1, moveY: 1 });
  approx(h.pos.x, 400 + 320 * DT);
  approx(h.pos.y, 700 + 320 * DT);
});
test('减速/加速倍率叠加到移速', () => {
  const h = mk('wuxiaojun');
  h.slowFactor = 0.5;
  h.slowTimer = 1;
  h.tick(DT, { ...EMPTY, moveX: 1 });
  approx(h.pos.x, 400 + 320 * 0.5 * DT);
});
test('按住普攻·射程外自动追击目标', () => {
  const h = mk('wuxiaojun');
  h.attackTarget = { pos: { x: 900, y: 700 }, takeDamage: () => { throw new Error('不应造成伤害'); } };
  h.tick(DT, { ...EMPTY, attack: true });
  approx(h.pos.x, 400 + 320 * DT);
  approx(h.facing, 0);
});
test('按住普攻·射程内自动面向目标不移动', () => {
  const h = mk('wuxiaojun');
  h.attackTarget = { pos: { x: 500, y: 700 }, takeDamage: () => {} };
  const x0 = h.pos.x;
  // 目标在射程(140)内, 但面向需点一下(位移 0)
  h.tick(DT, { ...EMPTY, attack: true });
  approx(h.pos.x, x0);
  assert.equal(h.attackIntent, true);
});

// ============================================================
section('普攻 / 护甲 / 吸血 / 强化');
test('普攻命中: 伤害经护甲减免, 冷却 = 1/攻速', () => {
  const atk = mk('wuxiaojun');
  const tgt = mk('zhangxuanhao', 'red', 480, 700); // 距 80 ≤ 140
  let hits = 0;
  atk.attackTarget = { pos: tgt.pos, takeDamage: (d) => { hits++; tgt.takeDamage(d); } };
  atk.tick(DT, { ...EMPTY, attack: true });
  assert.equal(hits, 1);
  approx(atk.attackCooldown, 1 / 1.25);
  approx(tgt.hp, 850 - 85 * (1 - 0.22));
  // 冷却中再按不触发
  atk.tick(DT, { ...EMPTY, attack: true });
  assert.equal(hits, 1);
});
test('普攻射程外不触发 (仍进追击, 冷却保持 0)', () => {
  const atk = mk('wuxiaojun');
  let hits = 0;
  atk.attackTarget = { pos: { x: 900, y: 700 }, takeDamage: () => { hits++; } };
  atk.tick(DT, { ...EMPTY, attack: true });
  assert.equal(hits, 0);
  assert.equal(atk.attackCooldown, 0);
  approx(atk.pos.x, 400 + 320 * DT); // 射程外只追击不攻击
});
test('普攻射程边界: 恰好 140 可命中, 141 先追近 5.33 再命中', () => {
  const atk = mk('wuxiaojun');
  let hits = 0;
  atk.attackTarget = { pos: { x: 400 + 140, y: 700 }, takeDamage: () => { hits++; } };
  atk.tick(DT, { ...EMPTY, attack: true });
  assert.equal(hits, 1);
  // 同帧先追击后结算: 141 距离 → 追到 135.67 ≤ 140 → 同一帧命中
  const atk2 = mk('wuxiaojun');
  let hits2 = 0;
  atk2.attackTarget = { pos: { x: 400 + 141, y: 700 }, takeDamage: () => { hits2++; } };
  atk2.tick(DT, { ...EMPTY, attack: true });
  assert.equal(hits2, 1);
});
test('普攻带吸血 (武小钧 8/次) 并触发 onAttack', () => {
  const atk = mk('wuxiaojun');
  atk.hp = 500;
  let empowered: boolean | undefined;
  atk.onAttack = (e) => { empowered = e; };
  atk.attackTarget = { pos: { x: 450, y: 700 }, takeDamage: () => {} };
  atk.tick(DT, { ...EMPTY, attack: true });
  approx(atk.hp, 500 + 3 * DT + 8, 1e-9); // 先回血 3*dt 再吸血
  assert.equal(empowered, false);
});
test('强化普攻 ×2 并消耗标记', () => {
  const atk = mk('wuxiaojun');
  const tgt = new Hero(bareDef('zhangxuanhao'), 'red', { x: 450, y: 700 });
  atk._empoweredAttack = true;
  let seen: boolean | undefined;
  atk.onAttack = (e) => { seen = e; };
  atk.attackTarget = { pos: tgt.pos, takeDamage: (d) => tgt.takeDamage(d) };
  atk.tick(DT, { ...EMPTY, attack: true });
  approx(tgt.hp, 850 - 170);
  assert.equal(atk._empoweredAttack, false);
  assert.equal(seen, true);
});
test('王浩哲被动·猎杀: 普攻 ×1.2 (70→84)', () => {
  const atk = mk('wanghaozhe');
  const tgt = new Hero(bareDef('zhangxuanhao'), 'red', { x: 450, y: 700 });
  atk.attackTarget = { pos: tgt.pos, takeDamage: (d) => tgt.takeDamage(d) };
  atk.tick(DT, { ...EMPTY, attack: true });
  approx(tgt.hp, 850 - 84);
});
test('刘泽中被动·幻心: _summonBonus=0.12 时普攻 55→62', () => {
  const atk = mk('liuzezhong');
  const tgt = new Hero(bareDef('zhangxuanhao'), 'red', { x: 500, y: 700 });
  atk._summonBonus = 0.12;
  atk.attackTarget = { pos: tgt.pos, takeDamage: (d) => tgt.takeDamage(d) };
  atk.tick(DT, { ...EMPTY, attack: true });
  approx(tgt.hp, 850 - 62);
});
test('胡宇帆被动·猎手本能: 普攻命中后移速 ×1.15 持续 2s', () => {
  const atk = mk('huyufan');
  atk.attackTarget = { pos: { x: 500, y: 700 }, takeDamage: () => {} };
  atk.tick(DT, { ...EMPTY, attack: true });
  assert.equal(atk.speedBuffFactor, 1.15);
  approx(atk.speedBuffTimer, 2);
});
test('掩体 LOS 截断普攻: 命中失败、不触发 onAttack、仍进冷却', () => {
  const atk = mk('wuxiaojun');
  let hits = 0;
  let atkCb = 0;
  atk.losBlocked = () => true;
  atk.onAttack = () => { atkCb++; };
  atk.attackTarget = { pos: { x: 450, y: 700 }, takeDamage: () => { hits++; } };
  atk.tick(DT, { ...EMPTY, attack: true });
  assert.equal(hits, 0);
  assert.equal(atkCb, 0);
  approx(atk.attackCooldown, 1 / 1.25);
});

// ============================================================
section('受伤 / 护盾 / 无敌 / 隐身');
test('无护盾: 伤害 ×(1-护甲)', () => {
  const h = mk('zhangxuanhao');
  const got: [number, string][] = [];
  h.onDamaged = (d, k) => got.push([d, k]);
  h.takeDamage(100);
  approx(h.hp, 850 - 78);
  assert.deepEqual(got, [[78, 'hit']]);
});
test('有护盾: 护盾 -1.5×, 血量 -0.5×护甲后, 回调取整血量伤害', () => {
  const h = mk('zhangxuanhao');
  h.shield = 500;
  const got: number[] = [];
  h.onDamaged = (d) => got.push(d);
  h.takeDamage(100);
  approx(h.shield, 350);
  approx(h.hp, 850 - 39);
  assert.deepEqual(got, [39]);
});
test('护盾吸收到 0 后多余伤害不穿透 (保持 0)', () => {
  const h = mk('zhangxuanhao');
  h.shield = 30;
  h.takeDamage(100);
  assert.equal(h.shield, 0);
  approx(h.hp, 850 - 39);
});
test('silent 伤害不触发 onDamaged; dot 触发且 kind=dot', () => {
  const h = mk('zhangxuanhao');
  const got: string[] = [];
  h.onDamaged = (_d, k) => got.push(k);
  h.takeDamage(10, 'silent');
  assert.deepEqual(got, []);
  h.takeDamage(10, 'dot');
  assert.deepEqual(got, ['dot']);
});
test('无敌 / 隐身期间免疫一切伤害', () => {
  const a = mk('wuxiaojun');
  a.invincible = true;
  a.takeDamage(9999);
  assert.equal(a.hp, 650);
  const b = mk('wanghaozhe');
  b.invisible = true;
  b.takeDamage(9999);
  assert.equal(b.hp, 550);
});
test('减速/加速/攻速增益到期自动复原', () => {
  const h = mk('wuxiaojun');
  h.slowFactor = 0.5; h.slowTimer = 1;
  h.speedBuffFactor = 1.3; h.speedBuffTimer = 1;
  h.attackSpeedBuffFactor = 1.35; h.attackSpeedBuffTimer = 1;
  for (let i = 0; i < 61; i++) h.tick(DT, EMPTY);
  assert.equal(h.slowFactor, 1);
  assert.equal(h.speedBuffFactor, 1);
  assert.equal(h.attackSpeedBuffFactor, 1);
});
test('血量回复: 每秒 +hpRegen, 不超上限', () => {
  const h = mk('zhangxuanhao');
  h.hp = 100;
  for (let i = 0; i < 60; i++) h.tick(DT, EMPTY);
  approx(h.hp, 105, 1e-6);
  h.hp = h.maxHp - 1;
  for (let i = 0; i < 120; i++) h.tick(DT, EMPTY);
  assert.equal(h.hp, h.maxHp);
});

// ============================================================
section('死亡 / 复活');
test('致死伤害: hp 归 0, 进入 dead, 记录 deaths, 复活计时 5s 并递增到 7', () => {
  const h = mk('zhangxuanhao');
  h.hp = 10;
  h.takeDamage(100);
  assert.equal(h.state, 'dead');
  assert.equal(h.hp, 0);
  assert.equal(h.deaths, 1);
  approx(h.respawnTimer, 5);
  assert.equal(h.respawnDuration, 7);
});
test('死亡后不再受伤/不重复计 deaths', () => {
  const h = mk('zhangxuanhao');
  h.takeDamage(99999);
  h.takeDamage(99999);
  assert.equal(h.deaths, 1);
});
test('死亡状态 tick 只递减 respawnTimer', () => {
  const h = mk('wuxiaojun');
  h.takeDamage(99999);
  const x0 = h.pos.x;
  for (let i = 0; i < 60; i++) h.tick(DT, { ...EMPTY, moveX: 1 });
  approx(h.respawnTimer, 4, 1e-6);
  assert.equal(h.pos.x, x0);
});
test('respawn: 满血回出生点 + 2s 无敌 + 1.2 倍移速 + 清空冷却/灼烧/攻击力被动', () => {
  const h = mk('wuxiaojun', 'blue', 123, 456);
  h.stats.attackDamage = 128; // 模拟噬血已生效
  h.skillCooldowns = [3, 4, 5];
  SkillExecutor.applyBurn(h, 120, 2);
  h.takeDamage(99999);
  h.respawn({ x: 400, y: 700 });
  assert.equal(h.state, 'alive');
  assert.equal(h.hp, h.maxHp);
  assert.deepEqual(h.pos, { x: 400, y: 700 });
  assert.deepEqual(h.skillCooldowns, [0, 0, 0]);
  assert.equal(h._burn, null);
  assert.equal(h.invincible, true);
  approx(h.invincibleTimer, 2);
  assert.equal(h.speedBuffFactor, 1.2);
  approx(h.speedBuffTimer, 2);
  assert.equal(h.stats.attackDamage, 85);
  // 无敌期间免伤
  h.takeDamage(9999);
  assert.equal(h.hp, 650);
  // 2s 后无敌结束
  for (let i = 0; i < 125; i++) h.tick(DT, EMPTY);
  assert.equal(h.invincible, false);
  assert.equal(h.speedBuffFactor, 1);
});
test('respawnDuration 序列 5,7,9,11,13,15,15 (上限 15)', () => {
  const h = mk('wuxiaojun');
  const seq: number[] = [];
  for (let i = 0; i < 7; i++) {
    h.hp = 1;
    h.invincible = false;
    h.takeDamage(99999);
    seq.push(h.respawnTimer);
    h.respawn({ x: 400, y: 700 });
  }
  assert.deepEqual(seq, [5, 7, 9, 11, 13, 15, 15]);
});

// ============================================================
section('持续效果 / 被动');
test('灼烧: dps×持续秒数 经护甲结算, 结束后清空, 每 0.1s 弹一次 dot 数字', () => {
  const h = new Hero(bareDef('zhangxuanhao'), 'blue', { x: 400, y: 700 });
  let dots = 0;
  h.onDamaged = (_d, k) => { if (k === 'dot') dots++; };
  SkillExecutor.applyBurn(h, 60, 2); // 60/s × 2s = 120
  for (let i = 0; i < 30; i++) SkillExecutor.tickPassives(h, 0.1);
  approx(h.hp, 850 - 120, 1e-6);
  assert.equal(h._burn, null);
  assert.ok(dots >= 19 && dots <= 21, `dot 数字次数 ${dots}`);
});
test('灼烧致死: 死亡后 _burn 被清空且不继续结算', () => {
  const h = new Hero(bareDef('huyufan'), 'blue', { x: 400, y: 700 });
  h.hp = 10;
  SkillExecutor.applyBurn(h, 60, 2);
  for (let i = 0; i < 30; i++) SkillExecutor.tickPassives(h, 0.1);
  assert.equal(h.state, 'dead');
  assert.equal(h._burn, null);
});
test('持续治疗: 100/s × 4s (先治疗后扣时, 尾帧多结算 1 tick ≈401.7)', () => {
  const h = mk('zhangxuanhao');
  h.hp = 100;
  h._healOverTime = { perSecond: 100, remaining: 4 };
  for (let i = 0; i < 300; i++) SkillExecutor.tickPassives(h, DT);
  approx(h.hp, 100 + 100 * (4 + DT), 1e-6);
  assert.equal(h._healOverTime, null);
  // 已超上限时治疗封顶
  h.hp = h.maxHp - 10;
  h._healOverTime = { perSecond: 100, remaining: 4 };
  for (let i = 0; i < 300; i++) SkillExecutor.tickPassives(h, DT);
  assert.equal(h.hp, h.maxHp);
});
test('武小钧被动·噬血: 血量档位 70%/50%/30% → 攻击 ×1/1.15/1.3/1.5', () => {
  const h = mk('wuxiaojun');
  const cases: [number, number][] = [
    [0.8, 85], [0.65, 98], [0.45, 111], [0.2, 128],
  ];
  for (const [ratio, expect] of cases) {
    h.hp = 650 * ratio;
    h._passiveDirty = true;
    SkillExecutor.tickPassives(h, DT);
    assert.equal(h.stats.attackDamage, expect, `ratio=${ratio}`);
  }
});
test('武小钧被动·噬血 通过回血标记脏位生效 (普攻吸血 → 下一帧重算)', () => {
  const h = mk('wuxiaojun');
  SkillExecutor.tickPassives(h, DT); // 清掉初始脏位 → 85
  h.hp = 650 * 0.8;
  h.takeDamage(150); // 520 - 127.5 = 392.5 → 60.4% 血线 → 应 1.15 档
  h.heal(8);         // 吸血/回血置脏
  SkillExecutor.tickPassives(h, DT);
  assert.equal(h.stats.attackDamage, 98);
});
test('武小钧被动·噬血 纯受伤(无回血)后应立即按新血线重算攻击', () => {
  const h = mk('wuxiaojun');
  SkillExecutor.tickPassives(h, DT); // 清脏位
  h.hp = 650 * 0.8;
  h.takeDamage(150); // hp 392.5 → 60.4%
  SkillExecutor.tickPassives(h, DT);
  assert.equal(h.stats.attackDamage, 98); // 60.4% 血线 → 1.15x → round(85*1.15)=98
});
test('张轩浩被动·不屈 受击自动减全部冷却 0.5s; dot/silent 不触发', () => {
  const h = mk('zhangxuanhao');
  h.skillCooldowns = [5, 9, 12];
  h.takeDamage(50, 'hit');
  assert.deepEqual(h.skillCooldowns.map((x) => Math.round(x * 10) / 10), [4.5, 8.5, 11.5]);
  h.takeDamage(5, 'dot');     // 灼烧不触发
  h.takeDamage(5, 'silent');  // 静默不触发
  assert.deepEqual(h.skillCooldowns.map((x) => Math.round(x * 10) / 10), [4.5, 8.5, 11.5]);
});
test('张轩浩被动·不屈 算法本体: onTakeDamage 手动调用时各冷却 -0.5 且不为负', () => {
  const h = mk('zhangxuanhao');
  h.skillCooldowns = [5, 0.2, 12];
  SkillExecutor.onTakeDamage(h);
  assert.deepEqual(h.skillCooldowns, [4.5, 0, 11.5]);
});
test('刘泽中二技能充能: 3 格起, 每 4s 逐格回充, 封顶 3, 不走 CD', () => {
  const h = mk('liuzezhong');
  assert.equal(h._lzzCharges, 3);
  h._lzzCharges = 0;
  h._lzzChargeTimer = 0;
  h.skillCooldowns[1] = 0;
  assert.equal(h.canCastSkill(1), false);
  for (let i = 0; i < 60 * 4 + 2; i++) h.tick(DT, EMPTY); // 4s (+2 帧容差)
  assert.equal(h._lzzCharges, 1);
  for (let i = 0; i < 60 * 4; i++) h.tick(DT, EMPTY);
  assert.equal(h._lzzCharges, 2);
  for (let i = 0; i < 60 * 4; i++) h.tick(DT, EMPTY);
  assert.equal(h._lzzCharges, 3);
  for (let i = 0; i < 60 * 8; i++) h.tick(DT, EMPTY);
  assert.equal(h._lzzCharges, 3);
  assert.equal(h.skillCooldowns[1], 0);
});
test('死亡时不能施放技能', () => {
  const h = mk('wuxiaojun');
  h.takeDamage(99999);
  assert.equal(h.canCastSkill(0), false);
});

finish('test-hero');

