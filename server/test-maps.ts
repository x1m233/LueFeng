// 内核特征测试 — 地图定义 / 碰撞夹取 / 掩体 LOS / 血包系统
// 锁定: 四张地图尺寸与固定点位、环形边界夹取、掩体矩形推回与视线截断、血包刷新/拾取/冷却
// 运行: npx tsx test-maps.ts (cwd = server/)
import { test, section, finish, approx, assert } from './test-util';
import {
  createStandardMap, createRingArenaMap, createEpochRiftMap, createCanyonMap, createMapById,
  normalizeMapId, clampRingPosition, clampObstacles, pointInObstacle, segmentBlockedByObstacle,
} from '../src/core/MapDef';
import { HEROES } from '../src/config/heroes';
import { Hero } from '../src/core/Hero';
import {
  PickupManager, PICKUP_RADIUS, SUPER_PICKUP_RADIUS, HEAL_AMOUNT, SUPER_HEAL_AMOUNT,
  MAX_PICKUPS, SPAWN_INTERVAL,
} from '../src/core/Pickups';
import type { PickupEffectData } from '../src/core/Pickups';

const DT = 1 / 60;
const step = (fn: () => void, sec: number) => { for (let i = 0; i < Math.round(sec * 60); i++) fn(); };

// ============================================================
section('地图工厂与尺寸快照');
test('normalizeMapId: 已知 id 原样, 未知/空回退 standard', () => {
  assert.equal(normalizeMapId('ring'), 'ring');
  assert.equal(normalizeMapId('epoch'), 'epoch');
  assert.equal(normalizeMapId('canyon'), 'canyon');
  assert.equal(normalizeMapId('standard'), 'standard');
  assert.equal(normalizeMapId('nope'), 'standard');
  assert.equal(normalizeMapId(undefined), 'standard');
  assert.equal(normalizeMapId(null), 'standard');
});
test('createMapById 四图 id 自洽', () => {
  for (const id of ['standard', 'ring', 'epoch', 'canyon'] as const) {
    assert.equal(createMapById(id).id, id);
  }
});
test('标准竞技场: 2600×1400, 蓝 400 红 2200, 无掩体, 随机血包', () => {
  const m = createStandardMap();
  assert.deepEqual([m.id, m.width, m.height], ['standard', 2600, 1400]);
  assert.deepEqual(m.blueSpawn, { x: 400, y: 700 });
  assert.deepEqual(m.redSpawn, { x: 2200, y: 700 });
  assert.equal(m.obstacles, undefined);
  assert.equal(m.pickupSpawns.length, 0);
  assert.equal(m.superPickupIndex, -1);
});
test('环形竞技场: 3200×1800, 内 400 外 750 桥宽 220, 4 角 + 中央超级, 无掩体', () => {
  const m = createRingArenaMap();
  assert.deepEqual([m.width, m.height], [3200, 1800]);
  assert.deepEqual(m.center, { x: 1600, y: 900 });
  assert.equal(m.ring?.innerRadius, 400);
  assert.equal(m.ring?.outerRadius, 750);
  assert.equal(m.ring?.bridgeWidth, 220);
  assert.equal(m.ring?.bridges.length, 4);
  assert.deepEqual(m.blueSpawn, { x: 1025, y: 900 });
  assert.deepEqual(m.redSpawn, { x: 2175, y: 900 });
  assert.equal(m.pickupSpawns.length, 5);
  assert.equal(m.superPickupIndex, 4);
  assert.deepEqual(m.pickupSpawns[4], { x: 1600, y: 900 });
  approx(Math.hypot(m.pickupSpawns[0].x - 1600, m.pickupSpawns[0].y - 900), 575, 1e-9);
  assert.equal(m.obstacles, undefined);
});
test('时光裂隙: 3000×1700, 7 血包(超级 idx6), 6 掩体竖墙', () => {
  const m = createEpochRiftMap();
  assert.deepEqual([m.width, m.height], [3000, 1700]);
  assert.equal(m.pickupSpawns.length, 7);
  assert.equal(m.superPickupIndex, 6);
  assert.equal(m.obstacles?.length, 6);
  assert.deepEqual(m.blueSpawn, { x: 450, y: 850 });
  assert.deepEqual(m.redSpawn, { x: 2550, y: 850 });
  assert.ok(m.obstacles!.every((o) => o.w === 70 && o.h === 280));
});
test('断崖峡谷: 2800×1500, 5 血包(超级 idx4), 6 段峡谷脊', () => {
  const m = createCanyonMap();
  assert.deepEqual([m.width, m.height], [2800, 1500]);
  assert.equal(m.pickupSpawns.length, 5);
  assert.equal(m.superPickupIndex, 4);
  assert.deepEqual(m.pickupSpawns[4], { x: 1400, y: 750 });
  assert.equal(m.obstacles?.length, 6);
  assert.ok(m.obstacles!.every((o) => o.w === 260 && o.h === 100));
});

// ============================================================
section('地形碰撞 / 掩体 / LOS');
test('环形边界: 外圈外点沿径向拉回 R_OUT=750; 圈内/岛内/中心保持', () => {
  const m = createRingArenaMap();
  const p = { x: 1600 + 800, y: 900 };
  clampRingPosition(m, p);
  approx(p.x, 2350, 1e-9);
  approx(p.y, 900, 1e-9);
  const inside = { x: 1600 + 700, y: 900 };
  clampRingPosition(m, inside);
  approx(inside.x, 2300, 1e-9);
  const island = { x: 1650, y: 920 };
  clampRingPosition(m, island);
  assert.deepEqual(island, { x: 1650, y: 920 });
  const center = { x: 1600, y: 900 };
  clampRingPosition(m, center);
  assert.deepEqual(center, { x: 1600, y: 900 });
});
test('环形边界: 斜向超界拉回圆周上 (半径 = 750)', () => {
  const m = createRingArenaMap();
  const p = { x: 1600 + 600, y: 900 + 800 };
  clampRingPosition(m, p);
  approx(Math.hypot(p.x - 1600, p.y - 900), 750, 1e-6);
});
test('非环形地图 clampRingPosition 不改坐标', () => {
  const m = createStandardMap();
  const p = { x: 99999, y: -50 };
  clampRingPosition(m, p);
  assert.deepEqual(p, { x: 99999, y: -50 });
});
test('clampObstacles: 矩形内沿最近边推出; 墙缘/墙外不动; 无掩体地图 no-op', () => {
  const m = createEpochRiftMap();
  const o = m.obstacles![0]; // { x:170, y:540, w:70, h:280 }
  const p1 = { x: o.x + 20, y: o.y + 100 }; // 离左边 20 最近 → 推回 x=o.x
  clampObstacles(m, p1);
  assert.equal(p1.x, o.x);
  assert.equal(p1.y, o.y + 100);
  const p2 = { x: o.x + 20, y: o.y + o.h - 5 }; // 离下边 5 最近 → 推回 y=底
  clampObstacles(m, p2);
  assert.equal(p2.y, o.y + o.h);
  const p3 = { x: o.x, y: o.y + 100 }; // 贴边(严格内部才推) → 不动
  clampObstacles(m, p3);
  assert.deepEqual(p3, { x: o.x, y: o.y + 100 });
  const p4 = { x: o.x - 1, y: o.y + 100 };
  clampObstacles(m, p4);
  assert.deepEqual(p4, { x: o.x - 1, y: o.y + 100 });
  // 标准图无掩体
  const std = createStandardMap();
  const p5 = { x: 200, y: 600 };
  clampObstacles(std, p5);
  assert.deepEqual(p5, { x: 200, y: 600 });
});
test('pointInObstacle: 严格内部 true, 墙缘 false', () => {
  const m = createCanyonMap();
  const o = m.obstacles![0]; // { x:800, y:380, w:260, h:100 }
  assert.equal(pointInObstacle(m, o.x + 1, o.y + 1), true);
  assert.equal(pointInObstacle(m, o.x, o.y + 50), false);
  assert.equal(pointInObstacle(m, o.x + o.w - 1, o.y + 50), true);
  assert.equal(pointInObstacle(m, o.x + o.w, o.y + 50), false);
  assert.equal(pointInObstacle(createStandardMap(), 800, 380), false);
});
test('掩体 LOS: 穿过障碍被截断; 上下/旁路不被截断; 无掩体图恒 false', () => {
  const m = createEpochRiftMap();
  const o = m.obstacles![0]; // x 170..240, y 540..820
  // 水平穿过
  assert.equal(segmentBlockedByObstacle(m, 100, 600, 300, 600), true);
  // 从上方绕过
  assert.equal(segmentBlockedByObstacle(m, 100, 500, 300, 500), false);
  // 中轴通道 y=850 全程无遮挡
  assert.equal(segmentBlockedByObstacle(m, 450, 850, 2550, 850), false);
  // 斜线穿过墙角附近: (100,830)→(300,700) 会穿入
  assert.equal(segmentBlockedByObstacle(m, 100, 830, 300, 700), true);
  // 只差 1px 没碰到
  assert.equal(segmentBlockedByObstacle(m, 100, o.y - 1, 300, o.y - 1), false);
  assert.equal(segmentBlockedByObstacle(createStandardMap(), 0, 0, 2600, 1400), false);
});
test('峡谷脊缺口可通行: 上脊 y=430 在 x∈[800,1060] 被挡, 在缺口 [1060,1400] 不被挡', () => {
  const m = createCanyonMap();
  assert.equal(segmentBlockedByObstacle(m, 780, 430, 1200, 430), true);
  assert.equal(segmentBlockedByObstacle(m, 1100, 430, 1380, 430), false);
});

// ============================================================
section('血包系统');
const h = (id: keyof typeof HEROES, x: number, y: number) => new Hero(HEROES[id], 'blue', { x, y });
test('环形图(固定点位): 错峰 2~3.2s 刷出 5 个点, 中央为超级血包', () => {
  const m = createRingArenaMap();
  const pm = new PickupManager(m);
  step(() => pm.tick([], () => {}, DT), 2.1);
  assert.equal(pm.pickups.length, 1, '2.1s 只刷出第 0 个点');
  step(() => pm.tick([], () => {}, DT), 1.3);
  assert.equal(pm.pickups.length, 5);
  assert.deepEqual(pm.pickups.map((p) => p.spotIndex), [0, 1, 2, 3, 4]);
  assert.deepEqual(pm.pickups.map((p) => !!p.isSuper), [false, false, false, false, true]);
  assert.equal(PICKUP_RADIUS, 50);
  assert.equal(SUPER_PICKUP_RADIUS, 70);
});
test('拾取超级血包: +250 HP, 事件 super-heal-pickup, 20s 冷却后原位重刷', () => {
  const m = createRingArenaMap();
  const pm = new PickupManager(m);
  step(() => pm.tick([], () => {}, DT), 3.3);
  assert.equal(pm.pickups.length, 5);
  const hero = h('zhangxuanhao', 1600, 900); // 站中央
  hero.hp = 100;
  const evs: PickupEffectData[] = [];
  pm.tick([hero], (_x, e) => evs.push(e), DT);
  approx(hero.hp, 100 + SUPER_HEAL_AMOUNT);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'super-heal-pickup');
  assert.equal(evs[0].color, 0xffaa00);
  pm.tick([hero], () => {}, DT); // 已消耗的下帧清除
  assert.equal(pm.pickups.some((p) => p.isSuper), false);
  // 19s 后还没刷
  hero.pos.x = 1025; hero.pos.y = 900; // 挪开
  step(() => pm.tick([], () => {}, DT), 19);
  assert.equal(pm.pickups.some((p) => p.isSuper), false);
  step(() => pm.tick([], () => {}, DT), 1.2);
  assert.equal(pm.pickups.some((p) => p.isSuper), true);
});
test('拾取普通血包: +100 HP, 8s 冷却; 满血也能吃 (不溢出)', () => {
  const m = createRingArenaMap();
  const pm = new PickupManager(m);
  step(() => pm.tick([], () => {}, DT), 3.3);
  const spot = m.pickupSpawns[0];
  const hero = h('zhangxuanhao', spot.x, spot.y);
  hero.hp = 700;
  const evs: PickupEffectData[] = [];
  pm.tick([hero], (_x, e) => evs.push(e), DT);
  approx(hero.hp, 700 + HEAL_AMOUNT);
  assert.equal(evs[0].type, 'heal-pickup');
  assert.equal(evs[0].color, 0x40ff60);
  const hero2 = h('zhangxuanhao', spot.x, spot.y);
  hero2.hp = hero2.maxHp;
  step(() => pm.tick([], () => {}, DT), 8.2);
  pm.tick([hero2], () => {}, DT);
  assert.equal(hero2.hp, hero2.maxHp);
});
test('拾取半径边界: 距普通血包 49 可吃, 51 不可; 死亡英雄不可拾取', () => {
  const m = createRingArenaMap();
  const pm = new PickupManager(m);
  step(() => pm.tick([], () => {}, DT), 3.3);
  const spot = m.pickupSpawns[1];
  const far = h('zhangxuanhao', spot.x + 51, spot.y);
  far.hp = 500;
  pm.tick([far], () => {}, DT);
  assert.equal(far.hp, 500);
  const dead = h('zhangxuanhao', spot.x, spot.y);
  dead.state = 'dead';
  dead.hp = 0;
  pm.tick([dead], () => {}, DT);
  assert.equal(dead.hp, 0);
  assert.equal(pm.pickups.some((p) => p.spotIndex === 1 && !p.consumed), true);
  const near = h('zhangxuanhao', spot.x + 49, spot.y);
  near.hp = 500;
  pm.tick([near], () => {}, DT);
  approx(near.hp, 600);
});
test('同帧争抢: 按传入顺序先到先得', () => {
  const m = createRingArenaMap();
  const pm = new PickupManager(m);
  step(() => pm.tick([], () => {}, DT), 3.3);
  const spot = m.pickupSpawns[2];
  const a = h('wuxiaojun', spot.x, spot.y); a.hp = 300;
  const b = h('zhangxuanhao', spot.x, spot.y); b.hp = 300;
  pm.tick([a, b], () => {}, DT);
  assert.equal(a.hp, 400);
  assert.equal(b.hp, 300);
});
test('标准图(随机): 30s 刷 1 个, 距双方出生点 >300, 最多 2 个共存, 吃一个后立即补刷', () => {
  const m = createStandardMap();
  const orig = Math.random;
  let calls = 0;
  Math.random = () => (calls++ < 2 ? 0.5 : 0.25); // 第 1 个血包 (1300,700), 之后 (750,450)
  try {
    const pm = new PickupManager(m);
    step(() => pm.tick([], () => {}, DT), SPAWN_INTERVAL - 0.5);
    assert.equal(pm.pickups.length, 0);
    step(() => pm.tick([], () => {}, DT), 1);
    assert.equal(pm.pickups.length, 1);
    assert.deepEqual(pm.pickups[0].pos, { x: 1300, y: 700 });
    step(() => pm.tick([], () => {}, DT), SPAWN_INTERVAL);
    assert.equal(pm.pickups.length, MAX_PICKUPS);
    step(() => pm.tick([], () => {}, DT), SPAWN_INTERVAL);
    assert.equal(pm.pickups.length, MAX_PICKUPS, '满 2 个不再刷');
    // 吃掉一个 → 下一帧立刻补
    const p0 = pm.pickups[0];
    const hero = h('zhangxuanhao', p0.pos.x, p0.pos.y);
    hero.hp = 500;
    pm.tick([hero], () => {}, DT);
    assert.equal(hero.hp, 600);
    pm.tick([], () => {}, DT);
    assert.equal(pm.pickups.filter((p) => !p.consumed).length, MAX_PICKUPS);
  } finally { Math.random = orig; }
});
test('随机血包避开出生点 300px: 第一次落点太近被拒, 重试后接受', () => {
  const m = createStandardMap();
  const seq = [0.05, 0.5, 0.5, 0.5]; // x=200+0.05*2200=310 (距蓝出生点 90 <300 拒), 第二次 x=1300
  let i = 0;
  const orig = Math.random;
  Math.random = () => seq[Math.min(i++, seq.length - 1)];
  try {
    const pm = new PickupManager(m);
    step(() => pm.tick([], () => {}, DT), SPAWN_INTERVAL + 0.1);
    assert.equal(pm.pickups.length, 1);
    assert.deepEqual(pm.pickups[0].pos, { x: 1300, y: 700 });
    assert.equal(i, 4);
  } finally { Math.random = orig; }
});
test('reset(): 清空血包与计时, 重新从 2s 错峰开始', () => {
  const pm = new PickupManager(createRingArenaMap());
  step(() => pm.tick([], () => {}, DT), 3.3);
  assert.equal(pm.pickups.length, 5);
  pm.reset();
  assert.equal(pm.pickups.length, 0);
  pm.tick([], () => {}, DT);
  assert.equal(pm.pickups.length, 0);
  step(() => pm.tick([], () => {}, DT), 2.1);
  assert.equal(pm.pickups.length, 1);
});

finish('test-maps');
