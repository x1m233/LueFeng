// 动效系统 — 缓动函数 + 时长 Token
// 设计依据: docs/ui-design-system.md §5 / design-system/junhao-pk/DESIGN-DECISIONS.md 任务4
// 铁律: 退出动画 ≤ 进入动画时长; 战斗数据即时 (不缓动)

/** 时长阶梯 (ms) — 0ms = 即时 (手感核心) */
export const DUR = {
  instant: 0,      // 按下瞬间响应
  micro: 80,       // 按下视觉延迟 (白闪)
  fast: 150,       // 微交互 (hover/state)
  base: 200,       // 标准过渡
  screen: 240,     // 屏幕入场
  screenOut: 180,  // 屏幕出场 (快于入场 — 手感原则)
  emphasis: 320,   // 强调动效 (胜利/击杀)
} as const;

/** 缓动函数: 输入 t∈[0,1] → 输出 eased t */
export const ease = {
  /** power3.out — 通用出场, 干脆收尾 */
  out: (t: number) => 1 - (1 - t) ** 3,
  /** power4.out — 强调出场 */
  outStrong: (t: number) => 1 - (1 - t) ** 4,
  /** power1.inOut — 屏幕切换 */
  inOut: (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  /** back.out(1.4) — 回弹/确认 (按键释放) */
  back: (t: number) => {
    const c1 = 1.4;
    const c3 = c1 + 1;
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
  },
  /** 线性 — 按下 (无迟疑) */
  linear: (t: number) => t,
};
