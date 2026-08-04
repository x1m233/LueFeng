// 固定步长游戏循环 — 纯逻辑层，无 DOM 依赖
// ADR-0001: 可被 Node.js 服务器复用
// 原理: 模拟以固定步长 (tick) 推进，渲染以可变步长插值
// 这保证物理/技能/碰撞在不同帧率下行为一致 — 手感大于天

export interface Simulatable {
  /** 推进一个固定步长 */
  tick(dt: number): void;
}

export class FixedTimestepLoop {
  private accumulator = 0;
  private lastTime = 0;
  private running = false;
  private rafId = 0;

  /** 模拟步长 (ms)，60Hz */
  static readonly TICK_MS = 1000 / 60;
  /** 最大累积时间 (ms)，防止卡顿后追赶过久 */
  static readonly MAX_ACCUM = 200;

  /** 0~1 的插值因子，供渲染层使用 */
  alpha = 0;

  constructor(
    private readonly sim: Simulatable,
    private readonly onRender: (alpha: number) => void,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  private frame = (now: number) => {
    if (!this.running) return;

    let frameTime = now - this.lastTime;
    this.lastTime = now;

    // 防止卡顿后追赶过久 (如切换标签页回来)
    if (frameTime > FixedTimestepLoop.MAX_ACCUM) {
      frameTime = FixedTimestepLoop.MAX_ACCUM;
    }

    this.accumulator += frameTime;

    // 固定步长推进模拟
    while (this.accumulator >= FixedTimestepLoop.TICK_MS) {
      this.sim.tick(FixedTimestepLoop.TICK_MS / 1000); // 转秒
      this.accumulator -= FixedTimestepLoop.TICK_MS;
    }

    // 插值因子: 当前 tick 内的进度
    this.alpha = this.accumulator / FixedTimestepLoop.TICK_MS;

    // 渲染
    this.onRender(this.alpha);

    this.rafId = requestAnimationFrame(this.frame);
  };
}
