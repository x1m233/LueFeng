// 地图定义 — 纯数据层，无 DOM 依赖
// 大型 1v1 竞技场: 开阔矩形场地，蓝方(左) vs 红方(右)，中央圆形徽记
// 纯对战地图: 无兵线/无塔/无水晶，出生即开打

import type { Vec2 } from './types';

/** 地图定义 */
export interface MapDef {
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
}

/** 创建大型 1v1 竞技场地图 */
export function createStandardMap(): MapDef {
  const width = 2600;
  const height = 1400;

  return {
    width,
    height,
    center: { x: width / 2, y: height / 2 },
    arenaRadius: 320,
    blueSpawn: { x: 400, y: height / 2 },
    redSpawn: { x: width - 400, y: height / 2 },
  };
}
