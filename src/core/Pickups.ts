// 血包系统 — 纯逻辑层 (v0.60.0)
// ADR-0001: 客户端(离线AI)与服务器复用同一套规则
// 两种模式:
//   标准地图: 每 30 秒随机位置刷一个, 最多 2 个共存, 拾取 +100 HP
//   环形地图: 固定 5 个点位轮换刷新（4 角 + 中央超级血包）
//             4 角普通血包 +100 HP, 8s 冷却
//             中央超级血包 +250 HP, 20s 冷却
//
// 手感 > 一切: 拾取用圆-圆碰撞, 判定略放大 + 立即回血, 不做延迟

import type { MapDef } from './MapDef';
import type { Hero } from './Hero';
import type { Vec2 } from './types';

/** 血包效果类型 (供渲染层消费) */
export type PickupEffectType = 'heal-pickup' | 'super-heal-pickup';

/** 血包视觉效果数据 */
export interface PickupEffectData {
  type: PickupEffectType;
  pos: Vec2;
  color: number;
  team: 'blue' | 'red';
  duration: number;
}

/** 单个血包实例 */
export interface Pickup {
  id: number;
  pos: Vec2;
  /** 已被拾取 (等待下次刷新清除) */
  consumed: boolean;
  /** 是否为超级血包（环形地图中央） */
  isSuper?: boolean;
  /** 刷新点索引（固定点位模式用） */
  spotIndex?: number;
}

/** 配置 */
export const MAX_PICKUPS = 2;          // 标准地图: 地图上最多同时存在的血包数量
export const SPAWN_INTERVAL = 30;      // 标准地图: 刷新间隔 (秒)
export const PICKUP_RADIUS = 50;       // 拾取半径 (普通)
export const SUPER_PICKUP_RADIUS = 70; // 拾取半径 (超级)
export const HEAL_AMOUNT = 100;        // 普通回血量
export const SUPER_HEAL_AMOUNT = 250;  // 超级血包回血量
const MAP_MARGIN = 200;         // 随机刷新位置距地图边缘的最小距离
// 固定点位模式下冷却 (秒):
const FIXED_COOLDOWN = 8;       // 普通点位
const SUPER_COOLDOWN = 20;      // 超级点位

/**
 * 血包管理器 — 负责刷新、拾取检测
 * 由对局循环每帧调用 tick(), 由渲染层读取 pickups 列表
 */
export class PickupManager {
  readonly pickups: Pickup[] = [];
  private nextId = 1;
  /** 随机模式计时器 */
  private spawnTimer = 0;
  /** 固定点位模式下每个刷新点的剩余冷却 (秒), <=0 可刷 */
  private spotCooldown: number[] = [];

  constructor(private readonly map: MapDef) {
    if (map.pickupSpawns && map.pickupSpawns.length > 0) {
      // 固定点位模式: 开局 2 秒后开始分批刷
      this.spotCooldown = new Array(map.pickupSpawns.length).fill(0);
      for (let i = 0; i < map.pickupSpawns.length; i++) {
        this.spotCooldown[i] = 2 + i * 0.3; // 错开 0.3s
      }
    }
  }

  /** 使用固定点位模式（环形地图）? */
  private _useFixed(): boolean {
    return !!(this.map.pickupSpawns && this.map.pickupSpawns.length > 0);
  }

  /** 重开/重置（保留地图实例，只清状态） */
  reset(): void {
    this.pickups.length = 0;
    this.nextId = 1;
    this.spawnTimer = 0;
    if (this._useFixed()) {
      for (let i = 0; i < this.spotCooldown.length; i++) {
        this.spotCooldown[i] = 2 + i * 0.3;
      }
    }
  }

  /** 每帧推进: 刷新新血包 + 检测拾取 */
  tick(heroes: Hero[], onPickup: (hero: Hero, effect: PickupEffectData) => void, dt: number = 1 / 60): void {
    // 清除已消耗的
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      if (this.pickups[i].consumed) this.pickups.splice(i, 1);
    }

    if (this._useFixed()) {
      this._tickFixed(heroes, onPickup, dt);
    } else {
      this._tickRandom(heroes, onPickup, dt);
    }
  }

  /** 标准地图：原随机刷新流程 */
  private _tickRandom(heroes: Hero[], onPickup: (hero: Hero, effect: PickupEffectData) => void, dt: number) {
    // 定时刷新 (未达上限才刷)
    this.spawnTimer += dt;
    if (this.spawnTimer >= SPAWN_INTERVAL && this.pickups.length < MAX_PICKUPS) {
      this.spawnTimer = 0;
      this.spawnRandom();
    }
    this._checkPickup(heroes, onPickup);
  }

  /** 环形地图：固定点位轮换刷新 */
  private _tickFixed(heroes: Hero[], onPickup: (hero: Hero, effect: PickupEffectData) => void, dt: number) {
    // 冷却递减
    for (let i = 0; i < this.spotCooldown.length; i++) {
      if (this.spotCooldown[i] > 0) this.spotCooldown[i] -= dt;
    }
    // 从冷却完的点位里尝试刷（不超上限，但环形我们允许同时 5 个点都在场上 → 不设上限）
    const spots = this.map.pickupSpawns!;
    for (let i = 0; i < spots.length; i++) {
      if (this.spotCooldown[i] > 0) continue;
      // 此点位当前场上是否已有未被吃的? 有才跳过（冷却完就刷，被吃掉后冷却重新计）
      const existing = this.pickups.find(p => p.spotIndex === i && !p.consumed);
      if (existing) continue;
      this._spawnAtSpot(i);
    }
    this._checkPickup(heroes, onPickup);
  }

  private _spawnAtSpot(idx: number) {
    const spots = this.map.pickupSpawns!;
    const pos = { x: spots[idx].x, y: spots[idx].y };
    const isSuper = idx === this.map.superPickupIndex;
    this.pickups.push({
      id: this.nextId++,
      pos,
      consumed: false,
      isSuper,
      spotIndex: idx,
    });
  }

  /** 检测拾取 + 触发冷却 + 触发效果 */
  private _checkPickup(heroes: Hero[], onPickup: (hero: Hero, effect: PickupEffectData) => void) {
    for (const pickup of this.pickups) {
      if (pickup.consumed) continue;
      const r = pickup.isSuper ? SUPER_PICKUP_RADIUS : PICKUP_RADIUS;
      for (const hero of heroes) {
        if (!hero.isAlive) continue;
        const dx = hero.pos.x - pickup.pos.x;
        const dy = hero.pos.y - pickup.pos.y;
        if (dx * dx + dy * dy < r * r) {
          pickup.consumed = true;
          const amount = pickup.isSuper ? SUPER_HEAL_AMOUNT : HEAL_AMOUNT;
          hero.heal(amount);
          onPickup(hero, {
            type: pickup.isSuper ? 'super-heal-pickup' : 'heal-pickup',
            pos: { ...pickup.pos },
            color: pickup.isSuper ? 0xffaa00 : 0x40ff60,
            team: hero.team,
            duration: pickup.isSuper ? 0.9 : 0.6,
          });
          // 固定点位模式：被吃掉后启动冷却
          if (this._useFixed() && typeof pickup.spotIndex === 'number') {
            const si = pickup.spotIndex;
            const cd = (si === this.map.superPickupIndex) ? SUPER_COOLDOWN : FIXED_COOLDOWN;
            this.spotCooldown[si] = cd;
          }
          break;
        }
      }
    }
  }

  /** 在地图随机位置生成血包 (避开出生点) */
  private spawnRandom(): void {
    let pos: Vec2;
    let attempts = 0;
    do {
      pos = {
        x: MAP_MARGIN + Math.random() * (this.map.width - MAP_MARGIN * 2),
        y: MAP_MARGIN + Math.random() * (this.map.height - MAP_MARGIN * 2),
      };
      attempts++;
      // 避开出生点附近 300px
      const distBlue = Math.hypot(pos.x - this.map.blueSpawn.x, pos.y - this.map.blueSpawn.y);
      const distRed = Math.hypot(pos.x - this.map.redSpawn.x, pos.y - this.map.redSpawn.y);
      if (distBlue > 300 && distRed > 300) break;
    } while (attempts < 5);

    this.pickups.push({ id: this.nextId++, pos: pos!, consumed: false });
  }
}
