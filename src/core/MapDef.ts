// 地图定义 — 纯数据层，无 DOM 依赖
// 大型 1v1 竞技场: 开阔矩形场地 或 环形竞技场（Ring Arena）
// 纯对战地图: 无兵线/无塔/无水晶，出生即开打

import type { Vec2 } from './types';

export type MapId = 'standard' | 'ring' | 'epoch';

export interface BridgeRect {
  x: number; y: number; w: number; h: number;
}

/** 跑道空气墙已删除 (v0.53.7): 环形跑道不再分割, 岛与跑道全通 */

export interface RingMapParams {
  innerRadius: number;   // R2 中央岛半径（= 跑道内边）
  outerRadius: number;   // R1 跑道外边
  bridgeWidth: number;   // 4 座桥的宽度
  /** 4 座桥的矩形区域（连通跑道与岛） */
  bridges: BridgeRect[];
  /** 超级血包（中央岛中心） */
  superPickup: Vec2;
  /** 4 个象限普通血包（象限中心, R=内外半径中点） */
  cornerPickups: [Vec2, Vec2, Vec2, Vec2];
}

/** 地图定义 */
export interface MapDef {
  id: MapId;
  /** 显示名（选地图界面用） */
  name: string;
  /** 一句话介绍（选地图卡片描述） */
  description: string;
  width: number;
  height: number;
  /** 中央竞技场徽记圆心 */
  center: Vec2;
  /** 中央徽记半径 */
  arenaRadius: number;
  /** 蓝方出生点 (左) */
  blueSpawn: Vec2;
  /** 红方出生点 (右) */
  redSpawn: Vec2;
  /** 固定血包刷新点（含超级血包）；空数组表示沿用原随机刷新 */
  pickupSpawns: Vec2[];
  /** 超级血包（索引指向 pickupSpawns 中的哪一个，-1=无） */
  superPickupIndex: number;
  /** 环形地图专用参数；standard=undefined */
  ring?: RingMapParams;
}

/** 创建大型 1v1 开阔竞技场地图（原版标准地图） */
export function createStandardMap(): MapDef {
  const width = 2600;
  const height = 1400;
  const cx = width / 2;
  const cy = height / 2;
  return {
    id: 'standard',
    name: '标准竞技场',
    description: '2600×1400 开阔场地，自由走位无限制',
    width, height,
    center: { x: cx, y: cy },
    arenaRadius: 320,
    blueSpawn: { x: 400, y: cy },
    redSpawn: { x: width - 400, y: cy },
    pickupSpawns: [],       // 空=原随机刷新
    superPickupIndex: -1,   // 无超级血包
  };
}

/** 创建方案A 环形竞技场 Ring Arena (v0.53.3: 扩大地图+加宽跑道桥, 暗色系) */
export function createRingArenaMap(): MapDef {
  const width = 3200;     // v0.53.3: 2600 → 3200 扩大场地
  const height = 1800;    // v0.53.3: 1400 → 1800
  const cx = width / 2;   // 1600
  const cy = height / 2;  // 900
  const R_OUT = 750;      // v0.53.3: 跑道外边 500 → 750
  const R_IN = 400;       // v0.53.3: 中央岛半径 300 → 400 (跑道宽 350, 原 200)
  const BRIDGE_W = 220;   // v0.53.3: 桥宽 160 → 220 (更醒目)
  const bw2 = BRIDGE_W / 2;
  const BL = R_OUT - R_IN; // 桥长度 350

  // 4 座桥：上(北)/下(南)/左(西)/右(东)
  // 桥矩形从外圈延伸到内圈, 两端各 +20 保证与跑道/岛无缝连通
  const bridges: BridgeRect[] = [
    // 上桥: x=cx-bw2, y=cy-R_OUT, w=BRIDGE_W, h=BL+40
    { x: cx - bw2, y: cy - R_OUT, w: BRIDGE_W, h: BL + 40 },
    // 下桥
    { x: cx - bw2, y: cy + R_IN - 40, w: BRIDGE_W, h: BL + 40 },
    // 左桥
    { x: cx - R_OUT, y: cy - bw2, w: BL + 40, h: BRIDGE_W },
    // 右桥
    { x: cx + R_IN - 40, y: cy - bw2, w: BL + 40, h: BRIDGE_W },
  ];

  // v0.53.4: 曾加入 4 堵径向空气墙分割跑道 → v0.53.7 已删除 (跑道全通)

  // 蓝红出生点: 跑道中段 (距中心 R_MID, 水平方向左右对望, 各守一座桥口)
  const R_MID = (R_IN + R_OUT) / 2;  // 575
  const blueSpawn: Vec2 = { x: cx - R_MID, y: cy };   // (1025, 900)
  const redSpawn: Vec2 = { x: cx + R_MID, y: cy };   // (2175, 900)

  // v0.53.4: 4 个普通血包改放象限中心 (22.5°/112.5°/202.5°/292.5°, 避开墙与桥)
  // 血包不再与墙重叠, 玩家需在象限内绕行/过桥争抢
  const PA = 22.5 * Math.PI / 180;
  const cornerPickups: [Vec2, Vec2, Vec2, Vec2] = [
    { x: cx + R_MID * Math.cos(PA), y: cy + R_MID * Math.sin(PA) },            // 右下象限
    { x: cx + R_MID * Math.cos(Math.PI - PA), y: cy + R_MID * Math.sin(Math.PI - PA) }, // 左下象限
    { x: cx + R_MID * Math.cos(Math.PI + PA), y: cy + R_MID * Math.sin(Math.PI + PA) }, // 左上象限
    { x: cx + R_MID * Math.cos(2 * Math.PI - PA), y: cy + R_MID * Math.sin(2 * Math.PI - PA) }, // 右上象限
  ];
  const superPickup: Vec2 = { x: cx, y: cy };

  return {
    id: 'ring',
    name: '环形竞技场',
    description: '中央岛 + 环形跑道，中央超级血包必争之地',
    width, height,
    center: { x: cx, y: cy },
    arenaRadius: R_IN,   // 中央岛大小（决定徽记半径）
    blueSpawn,
    redSpawn,
    pickupSpawns: [cornerPickups[0], cornerPickups[1], cornerPickups[2], cornerPickups[3], superPickup],
    superPickupIndex: 4,
    ring: {
      innerRadius: R_IN,
      outerRadius: R_OUT,
      bridgeWidth: BRIDGE_W,
      bridges,
      superPickup,
      cornerPickups,
    },
  };
}

/** 创建第三张地图：时光裂隙 Epoch Rift（v0.74.0）
 *  三时代交错：左 1/3 远古遗迹 / 中 1/3 时间裂隙 / 右 1/3 赛博都市。
 *  纯开放矩形场地（无墙/无环形约束，ring 参数 undefined），
 *  6 普通 + 1 中央超级固定血包，鼓励三区游走与裂隙争夺。 */
export function createEpochRiftMap(): MapDef {
  const width = 3000;
  const height = 1700;
  const cx = width / 2;   // 1500
  const cy = height / 2;  // 850
  // 三区对称固定血包：蓝侧 2 + 裂隙中轴上下 2 + 红侧 2 + 中央超级（时间水晶）
  const pickupSpawns: Vec2[] = [
    { x: 420, y: cy - 300 },      // 远古区（蓝侧）上
    { x: 420, y: cy + 300 },      // 远古区（蓝侧）下
    { x: cx, y: cy - 500 },       // 裂隙区中轴上（支援争夺）
    { x: cx, y: cy + 500 },       // 裂隙区中轴下
    { x: width - 420, y: cy - 300 },  // 赛博区（红侧）上
    { x: width - 420, y: cy + 300 },  // 赛博区（红侧）下
    { x: cx, y: cy },             // 中央时间水晶（超级）
  ];
  return {
    id: 'epoch',
    name: '时光裂隙',
    description: '三时代交错战场：远古 / 裂隙 / 赛博，中央时间水晶提供超级回复',
    width, height,
    center: { x: cx, y: cy },
    arenaRadius: 360,   // 中央裂隙徽记（比 standard 320 更大）
    blueSpawn: { x: 450, y: cy },
    redSpawn: { x: width - 450, y: cy },
    pickupSpawns,
    superPickupIndex: 6,
  };
}

/**
 * 环形地图地形碰撞检测
 * 传入 mapDef 和当前英雄位置，不合法则推回最近合法点
 * - dist > R_OUT → 沿径向拉回到 R_OUT（跑道外缘）
 * - 岛内/跑道 → 自由活动 (v0.53.5: 删除中圈出入限制与桥, 岛开放; v0.53.7: 删除空气墙, 跑道全通)
 */
export function clampRingPosition(map: MapDef, pos: Vec2): void {
  if (map.id !== 'ring' || !map.ring) return;
  const { outerRadius: R_OUT } = map.ring;
  const cx = map.center.x;
  const cy = map.center.y;

  // Step 1: 夹到地图边界
  pos.x = Math.max(20, Math.min(map.width - 20, pos.x));
  pos.y = Math.max(20, Math.min(map.height - 20, pos.y));

  const dx = pos.x - cx;
  const dy = pos.y - cy;
  const d = Math.hypot(dx, dy);

  if (d <= 0.001) return;  // 中心点

  // Step 2: 超出外圈 → 拉回 R_OUT (岛内与跑道自由活动, 无空气墙)
  if (d > R_OUT) {
    const k = R_OUT / d;
    pos.x = cx + dx * k;
    pos.y = cy + dy * k;
  }
}
