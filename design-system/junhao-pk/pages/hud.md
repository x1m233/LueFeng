# HUD 页面设计覆盖 — 对局内 HUD

> 本文件规则 **覆盖** MASTER.md。HUD 是手感核心，优先级最高。
> 依据：ADR-0004 + ui-ux-pro-max 研究（Kinetic Brutalism / Gauge Chart / Touch UX）

---

## 1. 设计原则（不可妥协）

| 原则 | 含义 | 红线 |
|------|------|------|
| **手感大于天** | 输入响应 < 1 帧，HUD 更新不得阻塞主循环 | HUD 绘制 ≤ 2ms/帧 |
| **数据双显** | 任何量化状态 = 环形/条形 + 数字（不靠颜色单独传达） | HP/CD 必须有数字 |
| **锐利几何** | 0px 圆角 + 斜切角，禁止圆角软化 | border-radius: 0 |
| **硬反馈** | 按键有明显缩放+变色+回弹+震动 | 按下 100ms 内必有视觉变化 |
| **画质分档** | 低画质砍装饰保帧率，高画质加细节 | low 档无网格线/无阴影 |

---

## 2. 标志性元素（Signature）

让玩家一眼认出"这是一决钧浩的 UI"的三个签名手法：

### 2.1 斜切角面板（Bevel Cut Panel）
所有信息面板/按钮的**右上角**统一斜切 8px，形成倒角缺口。
```
clip-path: polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 0 100%);
```
- PixiJS 用 `Graphics.poly()` 绘制 5 点多边形
- 仅右上角切，其余三角保持直角 → 方向感+辨识度
- 切角角度固定 45°（8x8 等腰）

### 2.2 双显数据仪表（Dual-Readout Gauge）
血量/冷却/能量统一用"环形扇形 + 中央数字"：
- **HP**：环形进度（外环）+ 中央大号数字（HP/MAX）
- **CD**：扇形遮罩扫过 + 中央倒计时秒数
- **能量**：竖向条 + 顶部数字
- 数字字体：Fira Code（等宽），字重 700，字距 -1

### 2.3 硬投影按压（Hard-Shadow Press）
按键按下时位移 = 阴影偏移量（机械按键手感）：
- 静态：`translate(0,0)` + 硬阴影 `offset(4px, 4px) #000`
- 按下：`translate(4px, 4px)` + 阴影消失
- 100ms 线性过渡，无缓动（干脆）

---

## 3. 配色（基于 Theme.color）

| 用途 | Token | PixiJS |
|------|-------|--------|
| 蓝方/我方 | `Theme.color.ally` | 0x3b82f6 |
| 红方/敌方 | `Theme.color.enemy` | 0xef4444 |
| 比分/强调 | `Theme.color.score` | 0xfbbf24 |
| HP 高 | `Theme.color.hpHigh` | 0x22c55e |
| HP 中 | `Theme.color.hpMid` | 0xfacc15 |
| HP 低 | `Theme.color.hpLow` | 0xef4444 |
| 面板底 | `Theme.color.bgSurface` | 0x1e293b |
| 面板高 | `Theme.color.bgElevated` | 0x273449 |
| 边框 | `Theme.color.border` | 0x334155 |
| 文字主 | `Theme.color.textPrimary` | 0xf1f5f9 |

**禁止**：硬编码 `0x4a9eff` / `0xff5a5a` / `0xffd24a` 等魔法数字，全部走 `Theme.color.*`。

---

## 4. 字体

| 角色 | 字体 | 字重 | 字距 |
|------|------|------|------|
| 数据/HP/CD/比分 | Fira Code | 700 | -1 |
| 英雄名/提示 | system-ui | 600 | 0 |
| 大招倒计时 | Fira Code | 800 | -2 |
| 飘字伤害 | monospace | 700 | 0 |

PixiJS Text `fontFamily: 'Fira Code, monospace'`，降级 system-ui。

---

## 5. 按键确认感（Button Feel）

### 5.1 普攻大键（attack）
| 状态 | 视觉 | 时长 |
|------|------|------|
| 静态 | 深底(0x1a1f2a) + 白边框 alpha 0.55 + 硬阴影 4px | — |
| 按下 | 亮底(0x2a2f3a) + 白边框 alpha 0.95 + scale 0.92 + 位移 4px + 震动 | 100ms |
| 释放 | 回弹到静态 | 120ms |

### 5.2 技能键
- 普通技能：白边框 2px
- 大招：金边框(`Theme.color.score`) 3px + 按下时金底 flood
- CD 期间：扇形遮罩从 360° → 0° 扫过 + 中央数字倒计时
- CD 就绪：边框闪烁 1 次（200ms）提示可用

### 5.3 反馈分层（ADR-0004）
| 事件 | 反馈 | 强度 |
|------|------|------|
| 普攻命中 | 飘字 + 白闪 | 轻 |
| 技能命中 | 飘字 + 白闪 + 轻震(2.5px) | 中 |
| 暴击/大招 | 大飘字 + 红边 + 重震(5px) + hitStop 60ms | 重 |
| 击杀 | Toast + 音效 + 全屏闪 | 重 |

---

## 6. 布局（安全区感知）

```
┌─────────────────────────────────────┐
│ [我方头像|HP条|名]  比分  [敌方|HP|名]│ ← 顶部状态栏 (safe+10)
│                                     │
│              [世界画面]              │
│                                     │
│                          [大招]      │
│                    [技能2][技能1]    │ ← 右下操作区
│                      [普攻大键]      │
│ [摇杆]                              │
└─────────────────────────────────────┘
```
- 所有 HUD 元素相对屏幕边距 = `safeOffset`（localStorage `yjh-safe-offset`）
- 顶部状态栏 y = 10 + safe
- 操作按钮组贴右下，摇杆贴左下

---

## 7. 动效曲线

| 场景 | 时长 | 缓动 |
|------|------|------|
| 按键按下 | 100ms | linear（干脆） |
| 按键释放 | 120ms | ease-out |
| HP 条变化 | 150ms | ease-out |
| 飘字上升 | 800ms | ease-out（消失快于出现） |
| 入场 VS 动画 | 1000ms | ease-out |
| 倒计时数字 | 即时 | 无（数字跳变） |
| Toast 淡入 | 150ms | ease-out |
| Toast 淡出 | 200ms | ease-in |

**铁律**：退出动画快于进入动画（UX 最佳实践）。

---

## 8. 画质分档

| 元素 | low | medium | high |
|------|-----|--------|------|
| 网格线 | ❌ | ✅ | ✅ |
| 硬阴影 | ❌ | ❌ | ✅ |
| 飘字描边 | 1px | 2px | 3px |
| 震屏幅度 | ×0.7 | ×1.0 | ×1.0 |
| 特效粒子 | ❌ | 少 | 多 |

---

## 9. 性能红线

- HUD 容器 `sortableChildren = false`，用 `zIndex` 静态分层
- Graphics 重绘仅在状态变化时调用 `clear()` + redraw，不每帧重画
- Text 用 `BitmapText` 替代 `Text`（如果数字字符集固定）
- 飘字/Toast 用对象池，不每帧 `new Text()`
- HUD 更复用 `Ticker` 而非自建 `requestAnimationFrame`
