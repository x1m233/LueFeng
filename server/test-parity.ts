// 1v1 编排对照测试 — server/src/sim.ts (MatchSim, 联机权威) vs src/core/TSMatch.ts (单机/训练)
//
// 背景 (2026-12-28 统一): 两套 1v1 编排已合并到共享核心 src/core/Match1v1.ts — MatchSim 与 TSMatch 都只是
// 策略注入的薄适配层 (introEnd / hitStop / redInput / onPickup / redRespawn / 训练营钩子), 不再有第二份 step 编排。
// 本文件仍做两件事 (防止后续又改回"一边改一边忘"):
//   1) 显式差异清单 DIFFS: 每条差异写一条"它确实存在"的测试 — 任何一边被改掉, 这条测试会先红, 逼人更新清单
//   2) 归一化对照: 对照 harness 只把清单 #1/#2 (入场冻结 / 顿帧) 中和掉, 其余逐帧断言一致:
//      位置 / 血量 / 护盾 / 冷却 / 增益计时 / 灼烧 / 蓄力 / 击杀 / 胜负 / 血包列表 / 事件序列(语义化)
//   另有两类用例: "统一回归" (原差异项被单一编排抹平后的行为锁定) 与 "修复登记"。
//
// 运行: npx tsx test-parity.ts (cwd = server/)
import { test, section, finish, approx, assert } from './test-util';
import { MatchSim } from './src/sim';
import { TSMatch } from '../src/core/TSMatch';
import { Hero } from '../src/core/Hero';
import type { HeroId } from '../src/core/types';
import { HEROES } from '../src/config/heroes';
import { createMapById } from '../src/core/MapDef';
import type { MapId } from '../src/core/MapDef';
import { TIME_LIMIT } from '../src/core/Match';
import type { WasmEvent, WasmInput } from '../src/core/SimTypes';

const DT = 1 / 60;
const INTRO_FRAMES = 186; // TSMatch 无入场冻结; MatchSim 入场冻结 ~3.1s = 186 帧, 第 187 帧起两者同起点
const EMPTY_INPUT: WasmInput = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };

/** 显式差异清单 (审计基线): 两边行为不同且被接受/记录在案的项 — 只剩策略注入导致的行为差异 */
export const DIFFS = [
  { id: 'intro-freeze', desc: '联机(MatchSim)前 3.1s (INTRO_END) 冻结、期间不计时不刷血包; 单机(TSMatch)无入场冻结, 第 1 帧即可操作 (策略 introEnd)' },
  { id: 'hitstop', desc: '联机命中(≥70: 0.06s / <70: 0.035s)冻结推进; 单机无顿帧 (策略 hitStop)' },
  { id: 'pickup-events', desc: '血包治疗: 联机事件 {popup(heal) + pickup}; 单机事件 {skill(kind=heal) + popup(heal)} (策略 onPickup)' },
  { id: 'enemy-ai', desc: '单机红方由 TeamAI/木桩空输入驱动(可被假身骗走位); 联机红方输入完全来自网络 (策略 redInput)' },
  { id: 'respawn-dummy', desc: '单机 trainingDummy 木桩被击杀同帧原地复位(redRespawn=false + afterMatchTick); 联机红方死亡后等待 respawnTimer 再回出生点' },
  { id: 'training-camp', desc: '单机 trainingCamp: killToWin=MAX、超时不计负、可选无限冷却/木桩; 联机无训练营语义' },
  // 2026-12 统一编排 (src/core/Match1v1) 后从清单移除:
  //   summon-target-same-frame — 目标选择时机统一为先选目标再施法 (新召唤物下一帧才被锁定, 双端一致)
  //   attack-event-empowered — attack 事件统一始终带 empowered 布尔
  // 2026-12 修复后从清单移除: summon-bonus-red (TSMatch 敌方也吃幻心)、canyon-map (MatchSim 改用 createMapById 支持 4 图)
] as const;

interface Pair {
  ms: MatchSim;
  ts: TSMatch;
}

/** 建一对同英雄/同图的 1v1: MatchSim + TSMatch(木桩 = 无 AI 空输入, 便于逐帧对齐) */
function makePair(blue: HeroId, red: HeroId, mapId: MapId = 'standard'): Pair {
  const ms = new MatchSim(blue, red, mapId);
  const map = createMapById(mapId);
  const player = new Hero(HEROES[blue], 'blue', map.blueSpawn);
  const ts = new TSMatch(
    { playerId: blue, mapId, difficulty: 'normal', trainingDummy: true, enemyHeroId: red },
    player,
  );
  // 归一化 #1 入场冻结: 只推进 MatchSim 的 introTimer, 不跑模拟 (match.elapsedTime 不前进) → 与 TSMatch 同起点
  for (let i = 0; i < INTRO_FRAMES; i++) ms.step(DT, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, { ...EMPTY_INPUT });
  assert.deepEqual(ms.blue.pos, ts.player.pos, '归一化后出生点应一致');
  assert.deepEqual(ms.red.pos, ts.enemy.pos, '归一化后出生点应一致');
  return { ms, ts };
}

/** 归一化 #2 顿帧: 清掉 MatchSim 的 hitStop, 让它像 TSMatch 一样连续推进 */
function neutralizeHitStop(ms: MatchSim): void {
  (ms as unknown as { hitStop: number }).hitStop = 0;
}

/** 原地改坐标 (不能换 pos 对象: TSMatch 的 attackTarget.pos 在构造时捕获了 pos 引用) */
function place(h: Hero, x: number, y: number): void {
  h.pos.x = x;
  h.pos.y = y;
}

/** 事件语义归一化: 抹平清单 #10 的字段差异; 血包相关事件(清单 #3)剔除, 由专门用例校验 */
function normEvents(evs: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of evs) {
    const e = raw as Record<string, unknown>;
    const type = e.type as string;
    if (type === 'pickup') continue;
    if (type === 'skill' && e.kind === 'heal') continue;
    if (type === 'popup' && e.heal === true) continue;
    if (type === 'attack') {
      out.push(`attack:${e.side}:${e.empowered ? 1 : 0}`);
    } else if (type === 'popup') {
      const p = e.pos as { x: number; y: number };
      out.push(`popup:${e.team}:${e.kind}:${e.dmg}:${p.x.toFixed(6)},${p.y.toFixed(6)}`);
    } else if (type === 'skill') {
      const p = e.pos as { x: number; y: number };
      const d = e.direction as { x: number; y: number } | undefined;
      out.push(`skill:${e.kind}:${e.team}:${e.color}:${e.duration}:${e.radius ?? '-'}:${e.skillId ?? '-'}:${d ? `${d.x.toFixed(6)},${d.y.toFixed(6)}` : '-'}:${p.x.toFixed(6)},${p.y.toFixed(6)}`);
    } else if (type === 'kill') {
      out.push(`kill:${e.killerSide}:${e.killerName}:${e.victimName}`);
    } else {
      out.push(JSON.stringify(e));
    }
  }
  return out;
}

/** 逐帧状态对照 (清单外全部必须一致) */
function assertSameState(p: Pair, tag: string): void {
  const { ms, ts } = p;
  for (const [label, a, b] of [['blue', ms.blue, ts.player], ['red', ms.red, ts.enemy]] as const) {
    const t = `${tag} ${label}`;
    assert.equal(a.id, b.id, `${t} id`);
    assert.deepEqual(a.pos, b.pos, `${t} pos`);
    assert.deepEqual(a.prevPos, b.prevPos, `${t} prevPos`);
    assert.equal(a.hp, b.hp, `${t} hp`);
    assert.equal(a.maxHp, b.maxHp, `${t} maxHp`);
    assert.equal(a.state, b.state, `${t} state`);
    assert.equal(a.deaths, b.deaths, `${t} deaths`);
    assert.equal(a.respawnTimer, b.respawnTimer, `${t} respawnTimer`);
    assert.equal(a.facing, b.facing, `${t} facing`);
    assert.equal(a.shield, b.shield, `${t} shield`);
    assert.equal(a.attackCooldown, b.attackCooldown, `${t} attackCooldown`);
    assert.equal(a.attackIntent, b.attackIntent, `${t} attackIntent`);
    assert.equal(a.aimingUlt, b.aimingUlt, `${t} aimingUlt`);
    assert.deepEqual(a.skillCooldowns, b.skillCooldowns, `${t} skillCooldowns`);
    assert.equal(a._empoweredAttack, b._empoweredAttack, `${t} _empoweredAttack`);
    assert.deepEqual(a._burn, b._burn, `${t} _burn`);
    assert.deepEqual(a._healOverTime, b._healOverTime, `${t} _healOverTime`);
    assert.equal(a.slowFactor, b.slowFactor, `${t} slowFactor`);
    assert.equal(a.slowTimer, b.slowTimer, `${t} slowTimer`);
    assert.equal(a.speedBuffFactor, b.speedBuffFactor, `${t} speedBuffFactor`);
    assert.equal(a.speedBuffTimer, b.speedBuffTimer, `${t} speedBuffTimer`);
    assert.equal(a.attackSpeedBuffFactor, b.attackSpeedBuffFactor, `${t} attackSpeedBuffFactor`);
    assert.equal(a.attackSpeedBuffTimer, b.attackSpeedBuffTimer, `${t} attackSpeedBuffTimer`);
    assert.equal(a.invincible, b.invincible, `${t} invincible`);
    assert.equal(a.invincibleTimer, b.invincibleTimer, `${t} invincibleTimer`);
    assert.equal(a.invisible, b.invisible, `${t} invisible`);
    assert.equal(a.invisibleTimer, b.invisibleTimer, `${t} invisibleTimer`);
    assert.equal(a._summonBonus, b._summonBonus, `${t} _summonBonus`);
    assert.equal(a._lzzCharges, b._lzzCharges, `${t} _lzzCharges`);
    assert.equal(a._lzzChargeTimer, b._lzzChargeTimer, `${t} _lzzChargeTimer`);
    assert.equal(a._lzzLastMoveX, b._lzzLastMoveX, `${t} _lzzLastMoveX`);
    assert.equal(a._lzzLastMoveY, b._lzzLastMoveY, `${t} _lzzLastMoveY`);
    assert.equal(a._charmed, b._charmed, `${t} _charmed`);
    assert.equal(a.stats.attackDamage, b.stats.attackDamage, `${t} stats.attackDamage`);
  }
  assert.deepEqual(ms.summons.list.map((s) => [s.kind, s.life, s.damageRatio, s.hitsLeft, s.hero.pos, s.hero.hp]),
    (ts as unknown as { summons: { list: { kind: string; life: number; damageRatio: number; hitsLeft: number; hero: Hero }[] } }).summons.list
      .map((s) => [s.kind, s.life, s.damageRatio, s.hitsLeft, s.hero.pos, s.hero.hp]), `${tag} summons`);
  assert.equal(ms.winner, ts.winner === 'player' ? 'blue' : ts.winner === 'enemy' ? 'red' : ts.winner, `${tag} winner`);
  assert.equal(ms.timeLeft, ts.timeLeft, `${tag} timeLeft`);
  // 形状归一: MatchSim.pickupList 为 {pos,isSuper}, TSMatch.pickups 为 {x,y,isSuper}; 点位内容必须一致
  assert.deepEqual(
    ms.pickupList.map((p) => ({ x: p.pos.x, y: p.pos.y, isSuper: p.isSuper })),
    ts.pickups.map((p) => ({ x: p.x, y: p.y, isSuper: p.isSuper })),
    `${tag} pickups`,
  );
}

/** 同步推一帧, 返回归一化前后的事件 (已剔除血包事件) */
function syncStep(p: Pair, input: WasmInput): { msEv: string[]; tsEv: string[] } {
  const tsEvents: WasmEvent[] = [];
  p.ts.step(DT, input, (e) => tsEvents.push(e));
  p.ms.step(DT, input, { ...EMPTY_INPUT });
  neutralizeHitStop(p.ms);
  return { msEv: normEvents(p.ms.events), tsEv: normEvents(tsEvents) };
}

function syncSteps(p: Pair, frames: number, input: WasmInput, checkEvents = true, tag = ''): void {
  for (let i = 0; i < frames; i++) {
    const e = syncStep(p, input);
    assertSameState(p, `${tag}#${i}`);
    if (checkEvents) assert.deepEqual(e.msEv, e.tsEv, `${tag}#${i} 事件序列`);
  }
}

// ============================================================
section('归一化对照 · 清单外必须逐帧一致');
test('S1 纯移动 (标准图): 右/下/左/停 各 30 帧 — 位置/朝向/计时/事件逐帧相同', () => {
  const p = makePair('wuxiaojun', 'zhangxuanhao');
  syncSteps(p, 30, { ...EMPTY_INPUT, moveX: 1 }, true, '右');
  approx(p.ts.player.pos.x, 400 + 320 * 0.5, 1e-6);
  assert.deepEqual(p.ts.player.facing, 0);
  syncSteps(p, 30, { ...EMPTY_INPUT, moveY: 1 }, true, '下');
  approx(p.ts.player.pos.y, 700 + 320 * 0.5, 1e-6);
  syncSteps(p, 30, { ...EMPTY_INPUT, moveX: -1, moveY: -1 }, true, '左上');
  approx(p.ts.player.pos.x, 400, 1e-6);
  approx(p.ts.player.pos.y, 700, 1e-6);
  syncSteps(p, 30, EMPTY_INPUT, true, '停');
  assert.deepEqual(p.ts.player.pos, { x: 400, y: 700 });
});

test('S2 普攻对拼 (标准图): 贴脸按攻 2.5s — 冷却/伤害/吸血/事件逐帧相同', () => {
  const p = makePair('wuxiaojun', 'huyufan');
  place(p.ms.blue, 600, 700); place(p.ms.red, 660, 700);
  place(p.ts.player, 600, 700); place(p.ts.enemy, 660, 700);
  p.ms.blue.hp = 500; p.ts.player.hp = 500; // 留出吸血空间 (满血会被上限截掉)
  // 只有蓝方有输入(红方木桩空输入): 蓝打红 2.5s (~3 下, 胡宇帆 400 血不死 → 不触发木桩复位差异)
  syncSteps(p, 150, { ...EMPTY_INPUT, attack: true }, true, '蓝普攻');
  assert.ok(p.ts.enemy.hp < p.ts.enemy.maxHp, '红方应掉血');
  assert.ok(p.ts.enemy.hp > 0, '红方应仍存活 (致死走 DIFF #4 单独验证)');
  assert.ok(p.ts.player.hp > 500, '武小钧吸血 + 回血应涨血');
});

test('S3 技能全序列 (武小钧 vs 张轩浩): s1 冲刺 → s2 强化 → 普攻 → 大招按住/松手 → 灼烧 tick', () => {
  const p = makePair('wuxiaojun', 'zhangxuanhao');
  place(p.ms.blue, 500, 700); place(p.ms.red, 640, 700);
  place(p.ts.player, 500, 700); place(p.ts.enemy, 640, 700);
  syncSteps(p, 1, { ...EMPTY_INPUT, skill1: true }, true, 's1');
  syncSteps(p, 10, EMPTY_INPUT, true, 's1 后摇');
  syncSteps(p, 1, { ...EMPTY_INPUT, skill2: true }, true, 's2');
  syncSteps(p, 1, { ...EMPTY_INPUT, attack: true }, true, '强化普攻');
  syncSteps(p, 30, EMPTY_INPUT, true, '等冷却');
  // 大招: 按住 5 帧 → 松手那一帧释放
  syncSteps(p, 5, { ...EMPTY_INPUT, skillUlt: true }, true, '大招按住');
  assert.equal(p.ms.blue.skillCooldowns[2], 0, '按住期间 MatchSim 不释放');
  assert.equal(p.ts.player.skillCooldowns[2], 0, '按住期间 TSMatch 不释放');
  syncSteps(p, 1, EMPTY_INPUT, true, '大招松手');
  assert.ok(p.ms.blue.skillCooldowns[2] > 9.9);
  assert.ok(p.ts.player.skillCooldowns[2] > 9.9);
  syncSteps(p, 150, EMPTY_INPUT, true, '灼烧+减速结算');
  assert.equal(p.ts.enemy._burn, null, '灼烧 2s 已结束');
  assert.ok(p.ts.enemy.hp < 850);
});

test('S4 地形与掩体 (时光裂隙): 掩体推出 + 掩体挡普攻 LOS — 两边一致', () => {
  const p = makePair('wuxiaojun', 'zhangxuanhao', 'epoch');
  const ob = { x: 170, y: 540, w: 70, h: 280 };
  // 蓝方走进掩体内部 (x=200,y=600) → 两边都推到最近边 x=170; 红方在墙外(300)不动
  place(p.ms.blue, 200, 600); place(p.ms.red, 300, 600);
  place(p.ts.player, 200, 600); place(p.ts.enemy, 300, 600);
  syncSteps(p, 1, EMPTY_INPUT, true, '推出');
  assert.equal(p.ts.player.pos.x, ob.x);
  assert.equal(p.ts.enemy.pos.x, 300);
  // 贴墙对打: 蓝(100,600) → 红(230,600) 连线被掩体截断 → 不掉血, 但仍进冷却
  place(p.ms.blue, 100, 600); place(p.ms.red, 230, 600);
  place(p.ts.player, 100, 600); place(p.ts.enemy, 230, 600);
  const hp0 = p.ts.enemy.hp;
  syncSteps(p, 3, { ...EMPTY_INPUT, attack: true }, true, 'LOS 挡');
  assert.equal(p.ts.enemy.hp, hp0, 'LOS 截断 → 零伤害');
  assert.ok(p.ts.player.attackCooldown > 0, '被截断仍消耗冷却');
  // 绕过掩体上方 (y=500 无墙) 同距离可命中
  place(p.ms.blue, 100, 500); place(p.ms.red, 230, 500);
  place(p.ts.player, 100, 500); place(p.ts.enemy, 230, 500);
  p.ts.player.attackCooldown = 0;
  p.ms.blue.attackCooldown = 0;
  syncSteps(p, 3, { ...EMPTY_INPUT, attack: true }, true, '无遮挡');
  assert.ok(p.ts.enemy.hp < hp0, '无遮挡命中掉血');
});

test('S5 环形图 + 血包: 蓝方走到中央吃超级血包 — 血量/血包列表逐帧一致', () => {
  const p = makePair('zhangxuanhao', 'huyufan', 'ring');
  p.ts.player.hp = 100;
  p.ms.blue.hp = 100;
  const before = p.ts.player.hp;
  // 蓝方从 1025 向右走 1.8s 到 1601 (中央 1600 附近), 此后停住等 3.2s 血包刷新
  syncSteps(p, 110, { ...EMPTY_INPUT, moveX: 1 }, true, '走向中央');
  syncSteps(p, 140, EMPTY_INPUT, true, '等刷新/拾取');
  assert.ok(p.ts.player.hp > before + 200, `应吃到超级血包回 250 (${before} → ${p.ts.player.hp})`);
  assert.equal(p.ts.pickups.length, 4, '5 点中超级已消耗 → 剩 4');
});

// ============================================================
section('显式差异清单 DIFFS (每条都必须真实存在; 任一边改了这条会红)');
test('DIFF #1 intro-freeze: MatchSim 冻结 3.1s 不动, TSMatch 第 1 帧就动', () => {
  const ms = new MatchSim('wuxiaojun', 'zhangxuanhao', 'standard');
  const ts = new TSMatch({ playerId: 'wuxiaojun', mapId: 'standard', difficulty: 'normal', trainingDummy: true, enemyHeroId: 'zhangxuanhao' },
    new Hero(HEROES.wuxiaojun, 'blue', createMapById('standard').blueSpawn));
  const inp = { ...EMPTY_INPUT, moveX: 1 };
  ts.step(DT, inp, () => {});
  approx(ts.player.pos.x, 400 + 320 * DT);
  for (let i = 0; i < 186; i++) ms.step(DT, inp, { ...EMPTY_INPUT });
  assert.deepEqual(ms.blue.pos, { x: 400, y: 700 }, 'MatchSim 入场冻结期原地不动');
  ms.step(DT, inp, { ...EMPTY_INPUT });
  approx(ms.blue.pos.x, 400 + 320 * DT);
});

test('DIFF #2 hitstop: 同一击命中后 MatchSim 冻结 3 帧, TSMatch 不冻结', () => {
  const p = makePair('wuxiaojun', 'zhangxuanhao');
  place(p.ms.blue, 500, 700); place(p.ms.red, 600, 600);
  place(p.ts.player, 500, 700); place(p.ts.enemy, 600, 600);
  const tsEv: WasmEvent[] = [];
  p.ts.step(DT, { ...EMPTY_INPUT, attack: true }, (e) => tsEv.push(e));
  p.ms.step(DT, { ...EMPTY_INPUT, attack: true }, { ...EMPTY_INPUT });
  const hitStop = (p.ms as unknown as { hitStop: number }).hitStop;
  assert.ok(hitStop > 0, 'MatchSim 命中后应置 hitStop');
  assert.ok(tsEv.some((e) => e.type === 'popup'), 'TSMatch 同帧产生伤害事件');
  // 下一帧: MatchSim 冻结 (不产出事件、冷却不递减), TSMatch 继续递减冷却
  const cdMs = p.ms.blue.attackCooldown;
  const cdTs = p.ts.player.attackCooldown;
  p.ms.step(DT, EMPTY_INPUT, { ...EMPTY_INPUT });
  const ev2: WasmEvent[] = [];
  p.ts.step(DT, EMPTY_INPUT, (e) => ev2.push(e));
  assert.equal(p.ms.events.length, 0, '冻结帧无事件');
  assert.equal(p.ms.blue.attackCooldown, cdMs, '冻结帧不推进');
  approx(p.ts.player.attackCooldown, cdTs - DT, 1e-12);
});

test('DIFF #3 pickup-events: 环形图吃超级血包 — MatchSim 发 pickup 事件, TSMatch 发 skill(kind=heal), 治疗量都为 250', () => {
  const p = makePair('zhangxuanhao', 'huyufan', 'ring');
  place(p.ms.blue, 1600, 900);
  place(p.ts.player, 1600, 900);
  p.ts.player.hp = 100;
  p.ms.blue.hp = 100;
  let msPickEv: Record<string, unknown>[] = [];
  let tsPickEv: WasmEvent[] = [];
  for (let i = 0; i < 210; i++) {
    const tsEvents: WasmEvent[] = [];
    p.ts.step(DT, EMPTY_INPUT, (e) => tsEvents.push(e));
    p.ms.step(DT, EMPTY_INPUT, { ...EMPTY_INPUT });
    neutralizeHitStop(p.ms);
    if (p.ms.events.some((e) => e.type === 'pickup')) msPickEv = p.ms.events as unknown as Record<string, unknown>[];
    if (tsEvents.some((e) => e.type === 'skill' && (e as unknown as { kind: string }).kind === 'heal')) tsPickEv = tsEvents;
    if (msPickEv.length && tsPickEv.length) break;
  }
  assert.ok(msPickEv.find((e) => e.type === 'pickup' && e.kind === 'super-heal-pickup'), 'MatchSim: pickup 事件 kind=super-heal-pickup');
  const healEv = tsPickEv.find((e) => e.type === 'skill' && (e as unknown as { kind: string }).kind === 'heal') as unknown as { duration: number };
  assert.ok(healEv, 'TSMatch: skill(kind=heal) 事件');
  assert.equal(healEv.duration, 0.9);
  assert.equal(p.ts.player.hp, p.ms.blue.hp, '双方治疗量一致');
  assert.ok(p.ts.player.hp > 300, '吃了 +250');
});

test('DIFF #4 respawn-dummy: MatchSim 红方死后等 5s 回出生点; TSMatch 木桩同帧原地满血复位', () => {
  // MatchSim: 红方死亡 → 计时 → 5s 后回 redSpawn 满血 + 2s 无敌
  const ms = new MatchSim('wuxiaojun', 'zhangxuanhao', 'standard');
  ms.red.takeDamage(99999);
  for (let i = 0; i < 200; i++) ms.step(DT, { ...EMPTY_INPUT }, { ...EMPTY_INPUT }); // 越过顿帧
  // 红方命中时 hitStop 冻结: 用长循环等它复活
  for (let i = 0; i < 600 && ms.red.state === 'dead'; i++) ms.step(DT, { ...EMPTY_INPUT }, { ...EMPTY_INPUT });
  assert.equal(ms.red.state, 'alive', '5s 后应复活');
  assert.deepEqual(ms.red.pos, { x: 2200, y: 700 });
  assert.equal(ms.red.hp, 850);
  assert.equal(ms.red.invincible, true);
  // TSMatch 木桩: 同帧复位
  const ts = new TSMatch({ playerId: 'wuxiaojun', mapId: 'standard', difficulty: 'normal', trainingDummy: true, enemyHeroId: 'zhangxuanhao' },
    new Hero(HEROES.wuxiaojun, 'blue', createMapById('standard').blueSpawn));
  ts.enemy.takeDamage(99999);
  ts.step(DT, EMPTY_INPUT, () => {});
  assert.equal(ts.enemy.state, 'alive', '木桩同帧复位');
  assert.equal(ts.enemy.hp, 850);
  assert.equal(ts.enemy.invincible, false);
  assert.equal(ts.playerKills, 1, '击杀已计分');
});

test('DIFF #5 enemy-ai: TSMatch 非木桩敌方会被 AI 驱动移动; MatchSim 无人输入则原地不动', () => {
  const orig = Math.random;
  Math.random = () => 0.5;
  try {
    const ts = new TSMatch({ playerId: 'wuxiaojun', mapId: 'standard', difficulty: 'normal', enemyHeroId: 'zhangxuanhao' },
      new Hero(HEROES.wuxiaojun, 'blue', createMapById('standard').blueSpawn));
    const ex0 = ts.enemy.pos.x;
    for (let i = 0; i < 180; i++) ts.step(DT, EMPTY_INPUT, () => {});
    assert.notEqual(ts.enemy.pos.x, ex0, 'AI 应向玩家靠近');
    const ms = new MatchSim('wuxiaojun', 'zhangxuanhao', 'standard');
    for (let i = 0; i < 200; i++) ms.step(DT, { ...EMPTY_INPUT }, { ...EMPTY_INPUT });
    assert.deepEqual(ms.red.pos, { x: 2200, y: 700 }, 'MatchSim 无 AI, 红方不动');
  } finally { Math.random = orig; }
});

test('DIFF #6 training-camp: TSMatch 训练营 killToWin=MAX / 木桩复位 / 无限冷却 / 目标杀数 / 不计负', () => {
  const ts = new TSMatch({
    playerId: 'liuzezhong', mapId: 'standard', difficulty: 'normal',
    trainingCamp: true, trainingDummy: true, enemyHeroId: 'zhangxuanhao',
    trainingKillGoal: 2, trainingInfiniteCooldown: true,
  }, new Hero(HEROES.liuzezhong, 'blue', createMapById('standard').blueSpawn));
  assert.equal(ts.killToWin, Number.MAX_SAFE_INTEGER);
  assert.equal(ts.trainingMode, true);
  // 无限冷却: 连按技能 冷却不涨, 刘泽中二技能充能保持 3
  for (let i = 0; i < 5; i++) {
    ts.step(DT, { ...EMPTY_INPUT, skill1: true, skill2: true }, () => {});
  }
  assert.deepEqual(ts.player.skillCooldowns, [0, 0, 0]);
  assert.equal(ts.player._lzzCharges, 3);
  // 木桩: 打死即回满; 2 杀达标; winner 永不为 'player'
  ts.enemy.takeDamage(99999);
  ts.step(DT, EMPTY_INPUT, () => {});
  assert.equal(ts.enemy.hp, ts.enemy.maxHp);
  assert.equal(ts.playerKills, 1);
  assert.equal(ts.trainingGoalReached, false);
  ts.step(DT, EMPTY_INPUT, () => {}); // 推进一帧让 Match.enemyWasDead 复位 (木桩复位发生在 match.tick 之后)
  ts.enemy.takeDamage(99999);
  ts.step(DT, EMPTY_INPUT, () => {});
  assert.equal(ts.trainingGoalReached, true);
  assert.equal(ts.winner, null, '训练营无胜负语义');
  // 超过 5 分钟也不判负: elapsedTime 被钉在 TIME_LIMIT 之下
  for (let i = 0; i < 18200; i++) ts.step(DT, EMPTY_INPUT, () => {});
  assert.equal(ts.winner, null);
  assert.ok(ts.timeLeft > 0 && ts.timeLeft < 2, `timeLeft=${ts.timeLeft}`);
  assert.equal(ts.trainingGoalReached, true);
});

// ============================================================
section('修复登记 (原 knownGap: 敌方幻心 / MatchSim canyon)');
test('幻心: TSMatch 敌方为刘泽中也吃 +12%; 无召唤物时清零 (双方同规则)', () => {
  const ts = new TSMatch({ playerId: 'wuxiaojun', mapId: 'standard', difficulty: 'normal', trainingDummy: true, enemyHeroId: 'liuzezhong' },
    new Hero(HEROES.wuxiaojun, 'blue', createMapById('standard').blueSpawn));
  // 让敌方刘泽中放出分身 (木桩无输入 → 直接走内核创建)
  ts.step(DT, EMPTY_INPUT, () => {});
  assert.equal(ts.enemy._summonBonus, 0);
  (ts as unknown as { summons: { create: (o: Hero, c: { kind: string; pos: { x: number; y: number }; life: number; damageRatio: number }) => void } })
    .summons.create(ts.enemy, { kind: 'clone', pos: ts.enemy.pos, life: 5, damageRatio: 0.5 });
  ts.step(DT, EMPTY_INPUT, () => {});
  assert.equal(ts.enemy._summonBonus, 0.12);
  assert.equal(ts.player._summonBonus, 0, '玩家不是刘泽中且无召唤物 → 0');
});

test('MatchSim 支持 canyon (断崖峡谷): 出生点/掩体/尺寸与 TSMatch 同图一致', () => {
  const p = makePair('wuxiaojun', 'zhangxuanhao', 'canyon'); // makePair 内断言出生点一致
  const map = (p.ms as unknown as { map: { id: string; width: number; height: number; obstacles: unknown[] } }).map;
  assert.equal(map.id, 'canyon');
  assert.equal(map.width, 2800);
  assert.equal(map.height, 1500);
  assert.equal(map.obstacles.length, 6);
  // canyon 横墙 {800,380,260,100}: 蓝方站进去 → 两边都按最近边推出
  place(p.ms.blue, 900, 420); place(p.ts.player, 900, 420);
  syncSteps(p, 1, EMPTY_INPUT, true, 'canyon 推出');
  assert.equal(p.ts.player.pos.y, 380); // 距上边 40 < 距下边 60 → 推上
  assert.equal(p.ms.blue.pos.y, 380);
});

// ============================================================
section('统一回归 (原差异项: 召唤物当帧锁定 / attack 事件 empowered 字段)');
test('统一回归: 刘泽中诱饵假身 — 施放当帧敌方仍锁定本体, 下一帧才切到假身 (双端一致)', () => {
  const p = makePair('liuzezhong', 'wuxiaojun');
  // 施放二技能: 假身留在原地 (400,700), 本体因无摇杆方向按面向反方向位移 140 → x=260
  syncSteps(p, 1, { ...EMPTY_INPUT, skill2: true }, true, '放诱饵');
  assert.equal(p.ts.summons.list.length, 1, '应生成 1 个假身');
  assert.equal(p.ts.summons.list[0].kind, 'decoy');
  assert.equal(p.ts.player.pos.x, 260, '本体按面向反方向位移 140 (400 → 260)');
  const s0 = p.ts.summons.list[0].hero;
  // 选目标发生在施法之前 → 当帧 attackTarget 仍指向本体 (pos 为本体 pos 引用), 不是假身
  assert.notEqual(p.ts.enemy.attackTarget?.pos, s0.pos, '施放当帧敌方不应锁定新假身');
  assert.notEqual(p.ms.red.attackTarget?.pos, p.ms.summons.list[0].hero.pos, 'MatchSim 同规则');
  // 下一帧: 假身距敌方更近 → 两端都切到假身
  syncSteps(p, 1, EMPTY_INPUT, true, '下一帧锁定');
  assert.equal(p.ts.enemy.attackTarget?.pos, s0.pos, '下一帧敌方锁定假身');
  assert.equal(p.ms.red.attackTarget?.pos, p.ms.summons.list[0].hero.pos, 'MatchSim 同规则');
});

test('统一回归: attack 事件两端都始终带 empowered 布尔字段 (普攻为 false)', () => {
  const p = makePair('wuxiaojun', 'huyufan');
  place(p.ms.blue, 600, 700); place(p.ms.red, 660, 700);
  place(p.ts.player, 600, 700); place(p.ts.enemy, 660, 700);
  const tsEv: WasmEvent[] = [];
  p.ts.step(DT, { ...EMPTY_INPUT, attack: true }, (e) => tsEv.push(e));
  p.ms.step(DT, { ...EMPTY_INPUT, attack: true }, { ...EMPTY_INPUT });
  const ma = p.ms.events.find((e) => e.type === 'attack') as unknown as { empowered?: unknown } | undefined;
  const ta = tsEv.find((e) => e.type === 'attack') as unknown as { empowered?: unknown } | undefined;
  assert.ok(ma, 'MatchSim 应发出 attack 事件');
  assert.ok(ta, 'TSMatch 应发出 attack 事件');
  assert.equal(typeof ma!.empowered, 'boolean', 'MatchSim attack 事件带 empowered 布尔');
  assert.equal(typeof ta!.empowered, 'boolean', 'TSMatch attack 事件带 empowered 布尔');
  assert.equal(ma!.empowered, false);
  assert.equal(ta!.empowered, false);
});

finish('test-parity');



