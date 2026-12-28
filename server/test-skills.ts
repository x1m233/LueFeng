// 内核特征测试 — 五英雄技能 (SkillExecutor) + 召唤物 (SummonManager)
// 锁定: 伤害参数/射程阈值/冷却/减益与增益数值/魅惑/充能/召唤物生命周期
// 运行: npx tsx test-skills.ts (cwd = server/)
import { test, section, finish, approx, assert } from './test-util';
import { Hero } from '../src/core/Hero';
import type { HeroDef, Team } from '../src/core/types';
import { HEROES } from '../src/config/heroes';
import { SkillExecutor } from '../src/core/Skills';
import type { SkillContext, SkillEffectData } from '../src/core/Skills';
import type { SummonCreateOpts } from '../src/core/Summons';
import { SummonManager } from '../src/core/Summons';

const DT = 1 / 60;
const EMPTY = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
const mk = (id: keyof typeof HEROES, team: Team = 'blue', x = 400, y = 700) => new Hero(HEROES[id], team, { x, y });
const bareDef = (id: keyof typeof HEROES): HeroDef => ({
  ...HEROES[id],
  stats: { ...HEROES[id].stats, armor: 0 },
});
const bare = (id: keyof typeof HEROES, team: Team = 'red', x = 500, y = 700) => new Hero(bareDef(id), team, { x, y });

interface CtxProbe {
  ctx: SkillContext;
  effects: SkillEffectData[];
  summons: SummonCreateOpts[];
}
function probe(caster: Hero, target: Hero | null, escapeDir?: { x: number; y: number }): CtxProbe {
  const effects: SkillEffectData[] = [];
  const summons: SummonCreateOpts[] = [];
  const ctx: SkillContext = {
    caster,
    target,
    escapeDir,
    emitEffect: (e) => effects.push(e),
    emitSummon: (o) => summons.push(o),
  };
  return { ctx, effects, summons };
}

// ============================================================
section('武小钧 · 嗜血狂戈');
test('s1 掠影疾冲: 向前 200px, 落点 80px 内有敌 → 100 伤害 + 灼烧 15/s×3s, 冷却 6', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 650, 700); // 冲刺后 x=600, 距 50 < 80
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  assert.deepEqual(h.pos, { x: 600, y: 700 });
  approx(t.hp, 850 - 100);
  assert.deepEqual(t._burn && { dps: t._burn.dps, remaining: t._burn.remaining }, { dps: 15, remaining: 3 });
  assert.equal(h.skillCooldowns[0], 6);
  assert.equal(p.effects[0].skillId, 'wj-s1');
  assert.equal(p.effects[0].type, 'dash');
  assert.deepEqual(p.effects[0].pos, { x: 600, y: 700 });
});
test('s1 掠影疾冲: 落点 80px 外不造成伤害, 冷却照走', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 400, 700); // 冲刺后距 200
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  assert.equal(t.hp, 850);
  assert.equal(t._burn, null);
  assert.equal(h.skillCooldowns[0], 6);
});
test('s2 瞬锋淬势: 置强化普攻标记, 冷却 8', () => {
  const h = mk('wuxiaojun');
  const p = probe(h, null);
  assert.equal(SkillExecutor.cast(1, p.ctx), true);
  assert.equal(h._empoweredAttack, true);
  assert.equal(h.skillCooldowns[1], 8);
});
test('大招 蚀骨羁敌: 220 内命中 → 灼烧 120/s×2s + 减速 50%×2s, 冷却 10', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 500, 700); // 距 100
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(2, p.ctx), true);
  assert.deepEqual(t._burn && { dps: t._burn.dps, remaining: t._burn.remaining }, { dps: 120, remaining: 2 });
  assert.equal(t.slowFactor, 0.5);
  assert.equal(t.slowTimer, 2);
  assert.equal(h.skillCooldowns[2], 10);
  assert.deepEqual(p.effects.map((e) => e.type), ['wave', 'burn']);
  assert.equal(p.effects[1].skillId, 'wj-ult');
});
test('大招 蚀骨羁敌: 221 外不打, 不耗冷却, 只发灰色空放特效', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 621, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(2, p.ctx), false);
  assert.equal(h.skillCooldowns[2], 0);
  assert.equal(t._burn, null);
  assert.equal(p.effects.length, 1);
  assert.equal(p.effects[0].color, 0x888888);
});
test('大招 护盾目标 50% 抵抗 (随机 <0.5 抵抗: 不挂灼烧/减速但耗冷却)', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 500, 700);
  t.shield = 100;
  const orig = Math.random;
  try {
    Math.random = () => 0.4;
    const p = probe(h, t);
    assert.equal(SkillExecutor.cast(2, p.ctx), true);
    assert.equal(t._burn, null);
    assert.equal(t.slowTimer, 0);
    assert.equal(h.skillCooldowns[2], 10);
    assert.ok(p.effects.some((e) => e.type === 'shield' && e.color === 0x60a060));
    assert.equal(t.shield, 100, '抵抗不吃伤害也不掉盾');
  } finally { Math.random = orig; }
});
test('大招 护盾目标随机 >=0.5 不抵抗: 正常挂灼烧', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 500, 700);
  t.shield = 100;
  const orig = Math.random;
  try {
    Math.random = () => 0.6;
    assert.equal(SkillExecutor.cast(2, probe(h, t).ctx), true);
    assert.equal(t._burn?.dps, 120);
  } finally { Math.random = orig; }
});

// ============================================================
section('张轩浩 · 磐石之盾');
test('s1 磐石重击: 120 内 → 120 伤害 + 减速 30%×2s, 冷却 5; 大招冷却 ×0.8', () => {
  const h = mk('zhangxuanhao');
  h.skillCooldowns[2] = 10;
  const t = bare('zhangxuanhao', 'red', 500, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  approx(t.hp, 850 - 120);
  assert.equal(t.slowFactor, 0.7);
  assert.equal(t.slowTimer, 2);
  assert.equal(h.skillCooldowns[0], 5);
  assert.equal(h.skillCooldowns[2], 8);
  assert.equal(p.effects[0].type, 'ground-slam');
  assert.equal(p.effects[0].radius, 120);
  assert.equal(p.effects[0].skillId, 'zx-s1');
});
test('s1 磐石重击: 120 外只有特效不造成伤害, 仍减大招冷却并进冷却', () => {
  const h = mk('zhangxuanhao');
  h.skillCooldowns[2] = 10;
  const t = bare('zhangxuanhao', 'red', 521, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  assert.equal(t.hp, 850);
  assert.equal(t.slowTimer, 0);
  assert.equal(h.skillCooldowns[0], 5);
  assert.equal(h.skillCooldowns[2], 8);
  assert.equal(p.effects.length, 1);
});
test('s2 坚韧护盾: 护盾重置为 shieldMax(500) 不可叠加 + 移速 ×2×3s, 冷却 10', () => {
  const h = mk('zhangxuanhao');
  h.shield = 200;
  const p = probe(h, null);
  assert.equal(SkillExecutor.cast(1, p.ctx), true);
  assert.equal(h.shield, 500);
  assert.equal(h.speedBuffFactor, 2);
  assert.equal(h.speedBuffTimer, 3);
  assert.equal(h.skillCooldowns[1], 10);
  assert.equal(p.effects[0].skillId, 'zx-s2');
});
test('大招 大地回春: 挂 100/s×4s 持续治疗, 冷却 15', () => {
  const h = mk('zhangxuanhao');
  h.hp = 400;
  const p = probe(h, null);
  assert.equal(SkillExecutor.cast(2, p.ctx), true);
  assert.deepEqual(h._healOverTime, { perSecond: 100, remaining: 4 });
  assert.equal(h.skillCooldowns[2], 15);
  assert.equal(p.effects[0].type, 'heal');
  assert.equal(p.effects[0].duration, 5);
  for (let i = 0; i < 60 * 4 + 2; i++) SkillExecutor.tickPassives(h, DT);
  approx(h.hp, 400 + 100 * 4, 1.8);
});

// ============================================================
section('胡宇帆 · 追猎之瞳');
test('s1 击退弹: 400 内 → 90 伤害 + 击退 120px, 冷却 6', () => {
  const h = mk('huyufan');
  const t = bare('huyufan', 'red', 600, 700); // 距 200
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  approx(t.hp, 400 - 90);
  assert.deepEqual(t.pos, { x: 720, y: 700 });
  assert.equal(h.skillCooldowns[0], 6);
  assert.deepEqual(p.effects[0].direction, { x: 1, y: 0 });
  assert.equal(p.effects[0].radius, 120);
  assert.equal(p.effects[0].skillId, 'hyf-s1');
});
test('s1 击退弹: 400 外不打不耗冷却', () => {
  const h = mk('huyufan');
  const t = bare('huyufan', 'red', 801, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), false);
  assert.equal(t.hp, 400);
  assert.equal(h.skillCooldowns[0], 0);
  assert.equal(p.effects.length, 0);
});
test('s2 疾风骤雨: 攻速 ×1.35 + 移速 ×1.3 持续 3s, 冷却 10', () => {
  const h = mk('huyufan');
  assert.equal(SkillExecutor.cast(1, probe(h, null).ctx), true);
  assert.equal(h.attackSpeedBuffFactor, 1.35);
  assert.equal(h.attackSpeedBuffTimer, 3);
  assert.equal(h.speedBuffFactor, 1.3);
  assert.equal(h.speedBuffTimer, 3);
  assert.equal(h.skillCooldowns[1], 10);
});
test('大招 致命狙击: 400 内 → 210 伤害 + 减速 50%×3s, 冷却 12', () => {
  const h = mk('huyufan');
  const t = bare('huyufan', 'red', 700, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(2, p.ctx), true);
  approx(t.hp, 400 - 210);
  assert.equal(t.slowFactor, 0.5);
  assert.equal(t.slowTimer, 3);
  assert.equal(h.skillCooldowns[2], 12);
  assert.deepEqual(p.effects[0].pos, { x: 700, y: 700 });
  assert.equal(p.effects[0].radius, 46);
  assert.equal(p.effects[0].skillId, 'hyf-ult');
});
test('大招 致命狙击: 400 外不打不耗冷却', () => {
  const h = mk('huyufan');
  const t = bare('huyufan', 'red', 801, 700);
  assert.equal(SkillExecutor.cast(2, probe(h, t).ctx), false);
  assert.equal(h.skillCooldowns[2], 0);
  assert.equal(t.hp, 400);
});

// ============================================================
section('王浩哲 · 绝命猎手');
test('s1 影袭: 向目标连穿 4×100px, 每段落点 130 内造成 40 伤害', () => {
  const h = mk('wanghaozhe'); // 攻 70, 射程 160
  const t = bare('zhangxuanhao', 'red', 620, 700); // 落点 500/600/700 命中, 800 不中 → 3 段
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  assert.deepEqual(h.pos, { x: 800, y: 700 });
  approx(t.hp, 850 - 120);
  assert.equal(h.skillCooldowns[0], 6);
  assert.equal(p.effects[0].type, 'slash');
  assert.equal(p.effects[0].skillId, 'whz-s1');
});
test('s1 影袭: 全程 130 外 → 无伤害无斩击特效, 仍返回成功并进冷却', () => {
  const h = mk('wanghaozhe');
  const t = bare('zhangxuanhao', 'red', 1000, 700); // 落点 500..800, 最近距 200
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  assert.equal(t.hp, 850);
  assert.equal(h.skillCooldowns[0], 6);
  assert.equal(p.effects.length, 0);
});
test('s2 破军斩: 目标 <30% 血 → 削到 10% 血 (非斩杀区间 140 伤害)', () => {
  const h = mk('wanghaozhe');
  const t = bare('zhangxuanhao', 'red', 550, 700);
  t.hp = 850 * 0.25; // 212.5 → <30%
  const seen: number[] = [];
  t.onDamaged = (d) => seen.push(d);
  assert.equal(SkillExecutor.cast(1, probe(h, t).ctx), true);
  assert.equal(t.hp, 85);
  assert.deepEqual(seen, [85]);
  assert.equal(h.skillCooldowns[1], 7);
  // 正常区间 140
  const t2 = bare('zhangxuanhao', 'red', 550, 700);
  const h2 = mk('wanghaozhe');
  assert.equal(SkillExecutor.cast(1, probe(h2, t2).ctx), true);
  approx(t2.hp, 850 - 140);
});
test('s2 破军斩: 无甲目标 <20% 直接斩杀', () => {
  const h = mk('wanghaozhe');
  const t = bare('zhangxuanhao', 'red', 550, 700);
  t.hp = 850 * 0.15; // 127.5
  assert.equal(SkillExecutor.cast(1, probe(h, t).ctx), true);
  assert.equal(t.hp, 0);
  assert.equal(t.state, 'dead');
  assert.equal(t.deaths, 1);
});
test('s2 破军斩 "低于 20% 直接斩杀": 带甲目标直接击杀 (真实伤害无视护甲); 带盾也斩杀', () => {
  const h = mk('wanghaozhe');
  const t = mk('zhangxuanhao', 'red', 550, 700); // 甲 0.22, 满 850
  t.hp = 850 * 0.15; // 127.5
  assert.equal(SkillExecutor.cast(1, probe(h, t).ctx), true);
  assert.equal(t.state, 'dead');
  assert.equal(t.hp, 0);
  // 带盾: 同样直接斩杀 (takeTrueDamage 不走护盾/护甲)
  const h2 = mk('wanghaozhe');
  const t2 = mk('zhangxuanhao', 'red', 550, 700);
  t2.hp = 850 * 0.15;
  t2.shield = 500;
  assert.equal(SkillExecutor.cast(1, probe(h2, t2).ctx), true);
  assert.equal(t2.state, 'dead');
});
test('s2 破军斩: 200 外不打不耗冷却', () => {
  const h = mk('wanghaozhe');
  const t = bare('zhangxuanhao', 'red', 601, 700);
  assert.equal(SkillExecutor.cast(1, probe(h, t).ctx), false);
  assert.equal(h.skillCooldowns[1], 0);
  assert.equal(t.hp, 850);
});
test('大招 绝影: 瞬移目标身后 60px + 攻速 ×1.4×1.5s + 隐身 1.5s, 冷却 12', () => {
  const h = mk('wanghaozhe');
  const t = bare('zhangxuanhao', 'red', 800, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(2, p.ctx), true);
  assert.deepEqual(h.pos, { x: 740, y: 700 });
  assert.equal(h.facing, 0);
  assert.equal(h.invisible, true);
  assert.equal(h.invisibleTimer, 1.5);
  assert.equal(h.attackSpeedBuffFactor, 1.4);
  assert.equal(h.attackSpeedBuffTimer, 1.5);
  assert.equal(h.skillCooldowns[2], 12);
  assert.equal(p.effects[0].skillId, 'whz-ult');
});

// ============================================================
section('刘泽中 · 魅影幻术');
test('s1 幻影分身: 召唤 1 分身 (50% 攻击/5s), 冷却 10', () => {
  const h = mk('liuzezhong');
  const p = probe(h, null);
  assert.equal(SkillExecutor.cast(0, p.ctx), true);
  assert.equal(p.summons.length, 1);
  assert.deepEqual(p.summons[0], { kind: 'clone', pos: { x: 400, y: 700 }, life: 5, damageRatio: 0.5 });
  assert.equal(h.skillCooldowns[0], 10);
  assert.equal(p.effects[0].skillId, 'lzz-s1');
});
test('s2 诱饵幻象: 原地留假身(5s/受击3次) + 本体沿摇杆方向位移 140px, 充能 -1, 不走 CD', () => {
  const h = mk('liuzezhong');
  const p = probe(h, null, { x: 0, y: 1 });
  assert.equal(SkillExecutor.cast(1, p.ctx), true);
  assert.deepEqual(p.summons[0], { kind: 'decoy', pos: { x: 400, y: 700 }, life: 5, damageRatio: 0, hitsLeft: 3 });
  assert.deepEqual(h.pos, { x: 400, y: 840 });
  approx(h.facing, Math.PI / 2);
  assert.equal(h._lzzCharges, 2);
  assert.equal(h.skillCooldowns[1], 0);
  assert.equal(p.effects[0].skillId, 'lzz-s2');
});
test('s2 无摇杆输入: 退回最后移动方向', () => {
  const h = mk('liuzezhong');
  h._lzzLastMoveX = -1;
  h._lzzLastMoveY = 0;
  assert.equal(SkillExecutor.cast(1, probe(h, null, { x: 0, y: 0 }).ctx), true);
  assert.deepEqual(h.pos, { x: 260, y: 700 });
});
test('s2 无摇杆也无移动史: 向面向反方向退 140px', () => {
  const h = mk('liuzezhong');
  h.facing = 0;
  assert.equal(SkillExecutor.cast(1, probe(h, null).ctx), true);
  assert.deepEqual(h.pos, { x: 260, y: 700 });
});
test('s2 充能耗尽(0)不可放: 不位移不召唤', () => {
  const h = mk('liuzezhong');
  h._lzzCharges = 0;
  const p = probe(h, null, { x: 1, y: 0 });
  assert.equal(SkillExecutor.cast(1, p.ctx), false);
  assert.deepEqual(h.pos, { x: 400, y: 700 });
  assert.equal(p.summons.length, 0);
  assert.equal(p.effects.length, 0);
});
test('大招 魅影乱舞: 450 内 → 魅惑 1.5s + 召唤 2 分身 (40%/6s), 冷却 14', () => {
  const h = mk('liuzezhong');
  const t = bare('zhangxuanhao', 'red', 700, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(2, p.ctx), true);
  assert.equal(t._charmed, true);
  assert.equal(t._charmedTimer, 1.5);
  assert.equal(t._charmSource, h);
  assert.equal(p.summons.length, 2);
  assert.deepEqual(p.summons.map((s) => [s.kind, s.life, s.damageRatio, s.pos.x]), [
    ['clone', 6, 0.4, 340], ['clone', 6, 0.4, 460],
  ]);
  assert.equal(h.skillCooldowns[2], 14);
  assert.equal(p.effects[0].skillId, 'lzz-ult');
});
test('大招 魅影乱舞: 451 外不打不耗冷却不魅惑', () => {
  const h = mk('liuzezhong');
  const t = bare('zhangxuanhao', 'red', 851, 700);
  const p = probe(h, t);
  assert.equal(SkillExecutor.cast(2, p.ctx), false);
  assert.equal(h.skillCooldowns[2], 0);
  assert.equal(t._charmed, false);
  assert.equal(p.summons.length, 0);
});
test('魅惑: 目标不能放技能; tick 时被牵着走向施法者(无视输入), 1.5s 后解除', () => {
  const h = mk('liuzezhong');
  const t = mk('wanghaozhe', 'red', 700, 700); // 速 340
  SkillExecutor.cast(2, probe(h, t).ctx);
  // 被魅惑不能放技能
  assert.equal(SkillExecutor.cast(0, probe(t, h).ctx), false);
  // tick 1 帧: 向施法者(左)移动 340*dt, 无视 moveX=+1 的输入
  t.tick(DT, { ...EMPTY, moveX: 1 });
  approx(t.pos.x, 700 - 340 * DT);
  assert.equal(t._charmPos, h.pos);
  // 跑满 1.5s 解除
  for (let i = 0; i < 95; i++) t.tick(DT, EMPTY);
  assert.equal(t._charmed, false);
  assert.equal(t._charmSource, null);
  assert.equal(t._charmPos, null);
});
test('冷却中二次施放无效', () => {
  const h = mk('wuxiaojun');
  const t = bare('zhangxuanhao', 'red', 500, 700);
  assert.equal(SkillExecutor.cast(0, probe(h, t).ctx), true);
  const x = h.pos.x;
  assert.equal(SkillExecutor.cast(0, probe(h, t).ctx), false);
  assert.equal(h.pos.x, x);
});
test('被动槽(index 3) 不能主动施放', () => {
  const h = mk('wuxiaojun');
  assert.equal(SkillExecutor.cast(3, probe(h, null).ctx), false);
});

// ============================================================
section('召唤物 SummonManager');
test('分身: 攻击力 = round(本体基础攻 × ratio), 自动普攻 owner 当前目标', () => {
  const owner = mk('liuzezhong'); // 55 × 0.5 = 27.5 → 28
  const t = bare('zhangxuanhao', 'red', 450, 700);
  owner.attackTarget = { pos: t.pos, takeDamage: (d) => t.takeDamage(d) };
  const events: { type: string }[] = [];
  const sm = new SummonManager(events);
  sm.create(owner, { kind: 'clone', pos: { x: 400, y: 700 }, life: 5, damageRatio: 0.5 });
  assert.equal(sm.list[0].hero.stats.attackDamage, 28);
  sm.tick(DT);
  approx(t.hp, 850 - 28);
  assert.equal(sm.list[0].hero.attackCooldown > 0, true);
  assert.deepEqual(events, [{ type: 'attack', side: 'player', empowered: false }]);
});
test('假身: 站桩不攻击; 受击 3 次消失, dot 不扣次数; 受击上报 onSummonHit', () => {
  const owner = mk('liuzezhong');
  owner.attackTarget = { pos: { x: 420, y: 700 }, takeDamage: () => { throw new Error('假身不应攻击'); } };
  const events: { type: string }[] = [];
  const sm = new SummonManager(events);
  const hits: string[] = [];
  sm.onSummonHit = (d, k) => hits.push(`${d}:${k}`);
  sm.create(owner, { kind: 'decoy', pos: { x: 400, y: 700 }, life: 5, damageRatio: 0, hitsLeft: 3 });
  const decoy = sm.list[0].hero;
  sm.tick(DT);
  decoy.takeDamage(10, 'dot');
  assert.equal(sm.list[0].hitsLeft, 3);
  decoy.takeDamage(10); decoy.takeDamage(10);
  assert.equal(sm.list[0].hitsLeft, 1);
  sm.tick(DT);
  assert.equal(sm.list.length, 1);
  decoy.takeDamage(10);
  sm.tick(DT);
  assert.equal(sm.list.length, 0);
  assert.equal(decoy.state, 'dead');
  // 假身继承本体护甲 (刘泽中 0.08): 10 → 9.2 → 回调取整 9
  assert.deepEqual(hits, ['9:dot', '9:hit', '9:hit', '9:hit']);
  assert.ok(events.every((e) => e.type === 'popup'));
});
test('分身在 5s 生命耗尽后消失; owner 死亡时召唤物一并消散', () => {
  const owner = mk('liuzezhong');
  const sm = new SummonManager([] as { type: string }[]);
  sm.create(owner, { kind: 'clone', pos: { x: 400, y: 700 }, life: 1, damageRatio: 0.5 });
  assert.equal(sm.hasActive(owner), true);
  for (let i = 0; i < 62; i++) sm.tick(DT);
  assert.equal(sm.list.length, 0);
  assert.equal(sm.hasActive(owner), false);
  sm.create(owner, { kind: 'clone', pos: { x: 400, y: 700 }, life: 5, damageRatio: 0.5 });
  owner.takeDamage(99999);
  sm.tick(DT);
  assert.equal(sm.list.length, 0);
});
test('byTeam 只返回该队未阵亡召唤物', () => {
  const blue = mk('liuzezhong', 'blue');
  const red = mk('liuzezhong', 'red');
  const sm = new SummonManager([] as { type: string }[]);
  sm.create(blue, { kind: 'clone', pos: { x: 400, y: 700 }, life: 5, damageRatio: 0.4 });
  sm.create(red, { kind: 'decoy', pos: { x: 800, y: 700 }, life: 5, damageRatio: 0, hitsLeft: 3 });
  assert.equal(sm.byTeam('blue').length, 1);
  assert.equal(sm.byTeam('red').length, 1);
  assert.equal(sm.byTeam('blue')[0].owner, blue);
});

finish('test-skills');
