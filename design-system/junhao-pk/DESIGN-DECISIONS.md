# 一决钧浩 UI 设计决策总表

> 设计师 skill (ui-ux-pro-max) 交付物
> 回答交接说明中"设计师 skill 的任务"5 个维度
> 依据：ADR-0004 + ui-ux-pro-max 研究 + 用户审美约束

---

## 用户审美约束（硬性边界）

- ✅ 干净简洁、原创非模板、有辨识度
- ✅ 手感大于天（输入响应 + 稳定帧率 > 画面）
- ✅ 画质分档（低/中/高），低画质保帧率
- ❌ 反对：金属渐变、发光效果、故障效果、粒子背景

---

## 任务 1：标志性元素（Signature）

**目标**：让玩家一眼认出"这是一决钧浩的 UI"。

### 三大签名手法

| # | 手法 | 实现 | 辨识点 |
|---|------|------|--------|
| 1 | **斜切角面板** | 右上角 8px 45° 切角，其余直角 | 所有面板/按钮统一倒角方向 |
| 2 | **双显数据仪表** | 环形/扇形 + 中央数字（HP/CD/能量） | 数据不靠颜色单独传达 |
| 3 | **硬投影按压** | 按下位移=阴影偏移，机械按键感 | 按键有实体回弹手感 |

### 不做的事（与用户约束一致）
- ❌ 发光描边（glow）
- ❌ 金属渐变背景
- ❌ 故障/扫描线特效
- ❌ 粒子背景

---

## 任务 2：配色精调（Color）

### 决策：保留 Palette A 为默认，B/C 备选

| Palette | 阵营 | 风格 | 用途 |
|---------|------|------|------|
| **A（默认）** | 蓝 #3b82f6 vs 红 #ef4444 | 经典竞技 | 当前身份，电竞惯例 |
| B | 青 #06b6d4 vs 橙 #f97316 | 色盲友好 | 色觉障碍用户 |
| C | 青 #06b6d4 vs 品红 #d946ef | 赛博克制 | 备选风格 |

**理由**：
- 当前蓝红配色符合电竞高对比惯例（Digital Signage/Gaming 行业数据支撑）
- 已在 `src/ui/theme/palette.ts` 实现三套，运行时通过 `VITE_PALETTE` 切换
- 金色比分 `#fbbf24` 保留（比 `#ffd24a` 更饱和、辨识度更高）
- HP 三态绿/黄/红保留（WCAG 数据可视化最佳实践）

### 已落地
- `palette.ts`：三套配色 Token（pixi/css/rgb 三态）
- `Theme.ts`：Canvas 取 `Theme.color.*`，DOM 取 `--{kebab}` CSS 变量
- `applyThemeToDOM()`：启动时注入 CSS 变量 + `data-palette` 属性

---

## 任务 3：切角角度（Bevel Angles）

### 决策：右上角 8px 45° 统一斜切

| 参数 | 值 | 说明 |
|------|-----|------|
| 切角位置 | 右上角 | 仅一角，方向感强 |
| 切角尺寸 | 8px × 8px | 移动端可见但不抢戏 |
| 切角角度 | 45°（等腰直角） | 8x8 形成等腰直角三角形 |
| 其余圆角 | 0px | 全直角，锐利感 |
| 边框宽度 | 2px（普通）/ 3px（大招/强调） | 硬朗线条 |

### 实现
```css
/* DOM */
clip-path: polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 0 100%);
border-radius: 0;
```
```ts
// PixiJS Graphics
const W = 100, H = 40, CUT = 8;
g.poly([0, 0, W - CUT, 0, W, CUT, W, H, 0, H]).fill(color);
```

### 分级
- 普通面板/按钮：8px 切角
- 大招按钮：12px 切角（更大，强调）
- Toast/飘字：无切角（临时元素，保持轻量）

---

## 任务 4：动效曲线（Motion Curves）

### 决策：退出快于进入，按下用 linear（干脆）

| 场景 | 时长 | 缓动函数 | 理由 |
|------|------|----------|------|
| 按键按下 | 100ms | `linear` | 干脆，无迟疑 |
| 按键释放 | 120ms | `ease-out` | 回弹感 |
| HP 条减少 | 150ms | `ease-out` | 顺滑过渡 |
| HP 条回复 | 200ms | `ease-out` | 比减少慢，感知"恢复" |
| 飘字上升 | 800ms | `ease-out` | 消失快于出现 |
| Toast 淡入 | 150ms | `ease-out` | 快速呈现 |
| Toast 淡出 | 200ms | `ease-in` | 退出更快 |
| 入场 VS | 1000ms | `ease-out` | 1s 内完成 |
| 倒计时数字 | 0ms | 无 | 数字跳变，不缓动 |
| 页面切换 | 400ms | `power2.inOut` | 标准转场 |

### 铁律
- **退出动画 ≤ 进入动画时长**（UX 最佳实践，避免等待感）
- **战斗数据即时**（HP/CD 数字不缓动，保证读数准确）
- **`prefers-reduced-motion`**：低画质档砍所有装饰动画，仅保留按键反馈

---

## 任务 5：按键确认感（Button Feel）

### 决策：Kinetic Brutalism 按压范式

基于 ui-ux-pro-max 研究中 Kinetic Brutalism (Mobile) 的按钮反馈参数：

#### 普攻大键（attack，半径 40px）

| 状态 | 底色 | 边框 | 缩放 | 位移 | 阴影 | 震动 |
|------|------|------|------|------|------|------|
| 静态 | 0x1a1f2a α0.85 | 白 α0.55 3px | 1.0 | (0,0) | 4px 硬投影 | — |
| 按下 | 0x2a2f3a α0.85 | 白 α0.95 3px | 0.92 | (4,4) | 消失 | vibrate(10) |
| 释放 | → 静态 | → 静态 | → 1.0 | → (0,0) | → 回归 | — |

- 过渡：100ms linear（按下）/ 120ms ease-out（释放）

#### 技能键（半径 29/34px）

| 类型 | 静态边框 | 按下 | CD 期间 | 就绪提示 |
|------|----------|------|---------|----------|
| 普通技能 | 白 2px α0.6 | 白 α0.95 + scale 0.92 | 扇形遮罩扫过 + 数字 | 边框闪 1 次 200ms |
| 大招 | 金 3px α0.6 | 金底 flood + scale 0.92 | 扇形遮罩 + 数字 | 金边闪 1 次 200ms |

#### 触摸优化（手感关键）

```css
/* 杀 300ms 点击延迟 */
touch-action: manipulation;
```
```ts
// 按下即触发，不等 touchend
navigator.vibrate(10); // 短震动确认
```

#### 反馈分层（ADR-0004 对齐）

| 事件 | 飘字 | 闪屏 | 震屏 | hitStop | 音效 |
|------|------|------|------|---------|------|
| 普攻命中 | -X 白 | 白闪 | — | — | hit |
| 技能命中 | -X 白 | 白闪 | 2.5px | — | hit |
| 暴击/大招 | -X 大红 | 红边 | 5px | 60ms | crit |
| 击杀 | Toast | 全屏闪 | 5px | — | kill |

---

## 迁移路径对齐（交接说明三步）

### 第一步：UI 模块地基（当前进行中）
- ✅ `src/ui/theme/palette.ts` — 三套配色 Token
- ✅ `src/ui/theme/Theme.ts` — Canvas/DOM 出口
- ⬜ `src/ui/components/` — Button/Panel/Text/Bar（用本决策表的切角+按压参数）
- ⬜ `src/ui/screens/` — Screen 基类（进入/退出动画用本表动效曲线）

### 第二步：迁移对局 HUD
- 用 `MatchHud` 组件统一 main.ts + OnlineMatch.ts 重复代码
- 按本表"双显数据仪表"重做 HP/CD
- 按本表"按键确认感"重做操作按钮

### 第三步：迁移菜单界面
- 大厅/选人/结算从 DOM 迁画布
- 设置/房间号输入保留 DOM，用 `--{kebab}` CSS 变量统一风格

---

## 技术栈约束

| 项 | 值 |
|----|-----|
| 引擎 | PixiJS v8 (`Text, Container, Graphics`) |
| 构建 | Vite + TypeScript |
| 移动端 | Capacitor APK, WebView `http://localhost` |
| 服务器 | Node.js + ws, 权威服务器 |
| 字体 | Fira Code (数据) + system-ui (UI) |

## 版本与部署

- 版本号：`src/config/changelog.ts` `CURRENT_VERSION`，格式 X.Y.Z
- APK 命名：`junhao-v{版本}-{yyyyMMdd}-debug.apk`
- 三套配色 APK：`applicationId` 加后缀 `-a`/`-b`/`-c`
- 部署：`deploy-server.bat` 一键上传 dist + 重启 Node
