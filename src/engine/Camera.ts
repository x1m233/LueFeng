// 摄像机 — 跟随目标，限制在地图边界内
// 手感大于天: 平滑跟随但不过度延迟，避免晕眩

import type { Container, Rectangle } from 'pixi.js';
import type { Vec2 } from '@core/types';

export class Camera {
  private x = 0;
  private y = 0;
  /** 目标位置 */
  private targetX = 0;
  private targetY = 0;
  /** 跟随平滑度 (0=瞬间, 1=不动) */
  private smoothing = 0.12;
  /** 缩放 */
  zoom = 1;
  /** 镜头震动 (打击感) */
  private shakeTime = 0;
  private shakeMag = 0;
  private shakeDur = 1;

  constructor(
    private viewport: Rectangle,
    private mapWidth: number,
    private mapHeight: number,
  ) {}

  /** 触发镜头震动: 随时间衰减的随机偏移 */
  shake(mag: number, dur: number): void {
    this.shakeMag = mag;
    this.shakeDur = dur;
    this.shakeTime = dur;
  }

  /** 设置跟随目标 */
  follow(pos: Vec2): void {
    this.targetX = pos.x;
    this.targetY = pos.y;
  }

  /** 瞬移 (初始化用) */
  snapTo(pos: Vec2): void {
    this.x = this.targetX = pos.x;
    this.y = this.targetY = pos.y;
    this.apply(this.viewport);
  }

  /** 每帧更新 (渲染线程调用; dt=真实帧间隔秒, 默认 1/60 兼容旧调用) */
  update(viewport: Rectangle, dt: number = 1 / 60): void {
    this.viewport = viewport;

    // 平滑插值朝目标移动 (按真实帧间隔换算, 高刷屏上跟随速度与 60Hz 一致)
    const k = 1 - Math.pow(1 - this.smoothing, dt * 60);
    this.x += (this.targetX - this.x) * k;
    this.y += (this.targetY - this.y) * k;

    // 震动偏移: 随机抖动, 随剩余时间线性衰减
    let ox = 0;
    let oy = 0;
    if (this.shakeTime > 0) {
      this.shakeTime -= dt;
      const k = Math.max(0, this.shakeTime / this.shakeDur);
      ox = (Math.random() * 2 - 1) * this.shakeMag * k;
      oy = (Math.random() * 2 - 1) * this.shakeMag * k;
    }

    this.apply(viewport, ox, oy);
  }

  private apply(viewport: Rectangle, ox = 0, oy = 0): void {
    // 摄像机中心 = 位置，偏移使中心对准视口中央
    let camX = this.x - viewport.width / 2 / this.zoom + ox;
    let camY = this.y - viewport.height / 2 / this.zoom + oy;

    // 限制在地图边界内
    camX = Math.max(0, Math.min(camX, this.mapWidth - viewport.width / this.zoom));
    camY = Math.max(0, Math.min(camY, this.mapHeight - viewport.height / this.zoom));

    // 保存用于世界坐标→屏幕坐标转换
    this._camLeft = camX;
    this._camTop = camY;
  }

  private _camLeft = 0;
  private _camTop = 0;

  get camLeft() { return this._camLeft; }
  get camTop() { return this._camTop; }

  /** 应用变换到世界容器 */
  applyToWorld(world: Container): void {
    world.x = -this._camLeft * this.zoom;
    world.y = -this._camTop * this.zoom;
    world.scale.set(this.zoom);
  }
}
