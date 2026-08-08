// 字体系统 — Token + BitmapText 字符集
// 设计依据: docs/ui-design-system.md §3 / 交接确认: Fira Code (数据) + system-ui (UI)
// 性能: HUD 数字优先 BitmapText 预渲染字符集, 避免每帧 Text 重生成纹理

/** 字体 Token — MiSans (小米澎湃 OS, 子集化内置) 优先 */
export const FONT = {
  /** 数据/HP/CD/比分/伤害 — 等宽 (MiSans 数字 + 等宽回退) */
  data: "'MiSans', 'Fira Code', 'SF Mono', Consolas, monospace",
  /** 英雄名/提示/按钮 — UI */
  label: "'MiSans', system-ui, -apple-system, sans-serif",
  /** 大标题/界面标题 */
  heading: "'MiSans', system-ui, -apple-system, sans-serif",
  /** 长文本/说明 */
  body: "'MiSans', system-ui, -apple-system, sans-serif",
} as const;

/** 字号阶梯 (mobile-first, 1x scale) */
export const FS = {
  giant: 96,    // 倒计时/胜利
  h1: 48,       // 界面主标题
  h2: 32,       // 区块标题/比分
  h3: 24,       // 卡片标题
  dataLg: 28,   // 大号 HUD 数据 (重击飘字)
  dataMd: 20,   // 标准 HUD 数据 (HP/比分)
  dataSm: 15,   // 小号 HUD 数据 (CD)
  body: 16,     // 正文
  caption: 13,  // 说明/水印/功能按钮
} as const;

/** 字重 */
export const WEIGHT = {
  regular: 400,
  medium: 600,
  bold: 700,
  black: 800,
} as const;

/** BitmapText 字符集 — HUD 数字专用 (预渲染纹理复用) */
export const BITMAP_CHARSET = '0123456789:.!|s%+-/';

/** 双竖线数据前缀 (品牌印记: 终端/军用 HUD 语法) */
export const DATA_PREFIX = '|| ';
