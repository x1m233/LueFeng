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

  /** 外部 ticker 驱动 (startWith): 与 Pixi 渲染合并为单循环 */
  private ticker: { add(fn: () => void): void; remove(fn: () => void): void } | null = null;
  private tickerFn: (() => void) | null = null;

  constructor(
    private readonly sim: Simulatable,
    private readonly onRender: (alpha: number, dt: number) => void,
    private readonly onFrameError?: (err: unknown) => void,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  /** 用外部循环驱动 (如 Pixi ticker): 逻辑与渲染合并为单循环,
   *  避免独立 rAF 与 Pixi 渲染双循环在主线程互相挤占导致帧率暴跌 */
  startWith(ticker: { add(fn: () => void): void; remove(fn: () => void): void }): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.ticker = ticker;
    this.tickerFn = () => this.frame(performance.now());
    ticker.add(this.tickerFn);
  }

  stop(): void {
    this.running = false;
    if (this.ticker && this.tickerFn) {
      this.ticker.remove(this.tickerFn);
      this.ticker = null;
      this.tickerFn = null;
    } else {
      cancelAnimationFrame(this.rafId);
    }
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

    // 单帧异常不中断循环: 否则 raf 链断裂 → 画面永久定格 (卡死) + 输入停发被判掉线
    // tick 与渲染分开 try: tick 异常不影响渲染最后一帧 (画面不会定格)
    try {
      // 固定步长推进模拟
      while (this.accumulator >= FixedTimestepLoop.TICK_MS) {
        this.sim.tick(FixedTimestepLoop.TICK_MS / 1000); // 转秒
        this.accumulator -= FixedTimestepLoop.TICK_MS;
      }

      // 插值因子: 当前 tick 内的进度
      this.alpha = this.accumulator / FixedTimestepLoop.TICK_MS;
    } catch (err) {
      console.error('[game-loop] tick 异常已跳过 (防卡死):', err);
      this.onFrameError?.(err);
    }

    // 渲染 (即使 tick 异常也执行, 画面保持更新不冻结; 跟随屏幕刷新率, 不再锁 60fps)
    // renderDt: 本帧真实间隔(秒, 上限 50ms) — 渲染层动画/特效必须按真实时间推进,
    // 否则在 90/120/144Hz 屏幕上用固定 1/60 会让特效与镜头速度翻倍
    try {
      this.onRender(this.alpha, Math.min(0.05, frameTime / 1000));
    } catch (err) {
      console.error('[game-loop] render 异常已跳过 (防卡死):', err);
      this.onFrameError?.(err);
    }

    // 仅独立 rAF 模式 (start) 自注册下一帧; startWith (Pixi ticker 驱动) 由外部 ticker 每帧调用,
    // 若这里也注册 rAF 会形成第二条驱动链且旧 rAF 未取消 → frame 调用数逐帧累积 → onRender 高频重复执行
    if (!this.ticker) {
      this.rafId = requestAnimationFrame(this.frame);
    }
  };
}
