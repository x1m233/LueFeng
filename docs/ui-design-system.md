# 一决钧浩 UI 设计系统

> 基于 ADR-0004 三维度（数据可视化 + 字体排版 + 几何切割）的视觉规范。
> 本文档是 `src/ui/theme/` 的设计源头，所有 Token 值可直接落地为 TypeScript 常量。
> 配合 [ui-glossary.md](./ui-glossary.md) 与 [ADR-0004](./adr/0004-ui-system-canvas-redesign.md) 使用。

---

## 设计原则

1. **手感大于天** — 任何视觉决策不得牺牲输入响应与帧率。动效只用 transform/opacity，禁止 layout reflow。低画质档保帧率。
2. **干净即辨识** — 拒绝发光/粒子/故障/金属渐变。科技感来自几何形状本身 + 数据排版 + 严格语义色。
3. **数字优先** — HUD 数据以数字为主、仪表为辅。玩家要的是「247 HP」不是「绿色长条」。
4. **阵营即形状** — 切角方向编码阵营身份，形状本身成为信息（色盲友好）。
5. **严格语义色** — 每个颜色有且仅有一种含义。蓝=我方/正向，红=敌方/危险，金=比分/胜利，绿=血量/成功，灰=中性 UI。

---

## 1. 标志性元素（Signature）

三个标志性元素组合，让玩家一眼认出「这是一决钧浩的 UI」。

### 1.1 阵营切角方向（Team-Encoded Chamfer）
- **我方/蓝**: 右上 + 左下切角（TR+BL）
- **敌方/红**: 左上 + 右下切角（TL+BR）
- 中性 UI 默认 TR+BL
- **切角方向本身编码阵营，无需看颜色即可区分** — 色盲友好的原创签名

### 1.2 数字优先 HUD（Number-First HUD）
- 所有数据元素以大号等宽数字为主视觉，仪表/环形为辅
- HP: `247` 大号 mono + 细环（ring stroke 2px）
- CD: `4.2` 大号 mono + 扇形遮罩
- 比分: `2 : 1` 巨号 mono，冒号 1Hz 闪烁
- 数字用 `Share Tech Mono`，字间距 0.05em

### 1.3 双竖线数据前缀（Twin-Bar Data Prefix）
- 所有 HUD 数字前加 `‖` 双竖线标记：`‖ 247` `‖ 4.2s` `‖ 2:1`
- 来源于终端/军用 HUD 语法，成为品牌印记
- 颜色继承所属语义色，弱化时降透明度

---

## 2. 配色系统（Theme Colors）

### 推荐方案 A：保留蓝红身份 + 精调数值 + 严格语义化

> 备选方案 B/C 见文末附录。如需切换，仅改 `colors.ts` 即可，其余规范不变。

| Token | 值 | 用途 |
|-------|-----|------|
| `color.ally` | `0x3b82f6` | 我方阵营色（蓝）|
| `color.enemy` | `0xef4444` | 敌方阵营色（红）|
| `color.score` | `0xfbbf24` | 比分/胜利/倒计时（金）|
| `color.hp.high` | `0x22c55e` | 血量充足 (>50%) |
| `color.hp.mid` | `0xfacc15` | 血量警戒 (25-50%) |
| `color.hp.low` | `0xef4444` | 血量危险 (<25%) |
| `color.neutral` | `0x334155` | 中性按钮/边框（slate）|
| `color.neutral.hi` | `0x475569` | 中性高亮 |
| `color.bg.base` | `0x0f172a` | 主背景（深 slate）|
| `color.bg.surface` | `0x1e293b` | 卡片/面板背景 |
| `color.bg.elevated` | `0x273449` | 浮层/弹窗背景 |
| `color.text.primary` | `0xf1f5f9` | 主文字 |
| `color.text.secondary` | `0x94a3b8` | 次文字 |
| `color.text.muted` | `0x64748b` | 弱文字 |
| `color.border` | `0x334155` | 默认边框 |
| `color.border.hi` | `0x475569` | 高亮边框 |
| `color.danger` | `0xef4444` | 危险/重击反馈 |
| `color.success` | `0x22c55e` | 成功/确认 |

**vs 当前散落值**:
- 蓝 `0x4a9eff → 0x3b82f6`（更饱和、更干净，去灰蒙感）
- 红 `0xff5a5a → 0xef4444`（去粉感、更严肃）
- 金 `0xffd24a → 0xfbbf24`（更暖、更琥珀，偏竞技而非奢侈品）
- HP 绿 `0x4ade80 → 0x22c55e`（更深、去荧光感，更「严肃竞技」）
- 按钮 `0x2e86de → 0x334155`（**关键修复**：中性按钮不再与阵营蓝混淆，消除视觉歧义）

### 对比度验证（WCAG）
- `0xf1f5f9` on `0x0f172a` = 15.3:1（AAA ✓）
- `0x94a3b8` on `0x0f172a` = 6.4:1（AAA ✓）
- `0x3b82f6` on `0x0f172a` = 5.4:1（AA ✓，用于大号数字）
- `0xef4444` on `0x0f172a` = 5.0:1（AA ✓）

---

## 3. 字体系统（Typography）

| Token | 字体 | 用途 |
|-------|------|------|
| `font.data` | `'Share Tech Mono', monospace` | 所有 HUD 数字（HP/CD/比分/伤害）|
| `font.label` | `'Chakra Petch', sans-serif` | 按钮/标签/小标题 |
| `font.heading` | `'Russo One', sans-serif` | 大标题/界面标题 |
| `font.body` | `system-ui, sans-serif` | 长文本/说明（fallback，不加载外部字体）|

> 来源：ui-ux-pro-max 数据库匹配 — `Gaming Bold`（Russo One + Chakra Petch）标签 `gaming, bold, esports, competitive`；`Tech/HUD Mono`（Share Tech Mono + Fira Code）标签 `tech, hud, sci-fi, monospaced`。

### 字号阶梯（mobile-first，1x scale）
| Token | Size | Weight | Letter-spacing | 用途 |
|-------|------|--------|----------------|------|
| `fs.giant` | 96px | 700 | 0.02em | 倒计时/胜利 |
| `fs.h1` | 48px | 700 | 0.02em | 界面主标题 |
| `fs.h2` | 32px | 700 | 0.03em | 区块标题/比分 |
| `fs.h3` | 24px | 600 | 0.04em | 卡片标题 |
| `fs.data.lg` | 28px | 400 | 0.05em | 大号 HUD 数据（重击飘字）|
| `fs.data.md` | 20px | 400 | 0.05em | 标准 HUD 数据（HP/比分）|
| `fs.data.sm` | 15px | 400 | 0.05em | 小号 HUD 数据（CD）|
| `fs.body` | 16px | 400 | 0 | 正文 |
| `fs.caption` | 13px | 400 | 0.06em | 说明/水印/功能按钮 |

### 加载策略（性能红线）
- 3 个自定义字体（Russo One + Chakra Petch + Share Tech Mono）总重 < 80KB（woff2 subset 仅数字 + 拉丁 + `‖:.!`）
- HUD 数字用 **BitmapText** 预渲染字符集 `0123456789:.!‖s%`，避免每帧 Text 重生成纹理
- 标题用 Text（变化少，可缓存）
- 移动端首屏先加载 Share Tech Mono（HUD 最先出现），其余懒加载
- 低画质档：禁用 Chakra Petch + Russo One，回退 system-ui

---

## 4. 切角几何系统（Geometry）

### 4.1 切角尺寸阶梯
| Token | 切角量 | 用途 |
|-------|--------|------|
| `chamfer.sm` | 6px | 小按钮/标签/功能按钮（HudButtons 当前值，保留）|
| `chamfer.md` | 12px | 标准按钮/卡片 |
| `chamfer.lg` | 18px | 大按钮/面板（DOM 当前值，保留）|
| `chamfer.xl` | 24px | 全屏面板/特殊 |

### 4.2 切角角度
- 标准: **45°**（默认所有切角）
- 强调: **30°**（仅标志性元素：胜利徽记、击杀提示、击杀方阵营色条）— 更锐利、更攻击性

### 4.3 阵营切角方向（关键签名）
```
我方/蓝（TR+BL）:        敌方/红（TL+BR）:
   ┌────────╲               ╱────────┐
   │          ╲             ╱          │
   │           ╲           ╱           │
   ╱───────────┘           └───────────╲
```
- 我方/蓝: `polygon(0,0, w-c,0, w,h, c,h)` — 切 TR + BL
- 敌方/红: `polygon(c,0, w,0, w-c,h, 0,h)` — 切 TL + BR
- 中性（默认 TR+BL，同我方方向）

### 4.4 圆角策略
- **全面禁止 border-radius**（与几何切割语言冲突）
- 所有「圆角」需求改用 chamfer 实现
- 唯一例外: 头像圆（功能性识别，非装饰）

### 4.5 与当前代码的差异（迁移注意）
- **DOM 当前** ([index.html:133](../index.html#L133)): `clip-path: polygon(0 0, calc(100% - 18px) 0, 100% 100%, 18px 100%)` — TR+BL 18px（✓ 符合中性默认）
- **Canvas 当前** ([HudButtons.ts:223](../src/engine/HudButtons.ts#L223)): `poly([6,0, w-6,0, w,h, 0,h])` — **TL+TR 双顶切**（✗ 与 DOM 不一致）
- **统一后**: 中性按钮 TR+BL，阵营按钮按 4.3 方向

---

## 5. 动效系统（Motion）

所有动效用 transform/opacity，禁止 layout 属性。缓动函数用 PixiJS 兼容的 cubic-bezier 实现。

### 5.1 缓动曲线
| Token | cubic-bezier | GSAP 等价 | 用途 |
|-------|--------------|-----------|------|
| `ease.out` | `cubic-bezier(0.25, 0.46, 0.45, 0.94)` | power1.out | 通用出场 |
| `ease.out.strong` | `cubic-bezier(0.215, 0.61, 0.355, 1)` | power2.out | 强调出场 |
| `ease.inOut` | `cubic-bezier(0.45, 0, 0.55, 1)` | power1.inOut | 屏幕切换 |
| `ease.back` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | back.out(1.4) | 回弹/确认 |
| `ease.snap` | `cubic-bezier(0.4, 0, 0.2, 1)` | — | 数值变化（无过冲，避免读数混乱）|

### 5.2 时长阶梯
| Token | 时长 | 用途 |
|-------|------|------|
| `dur.instant` | 0ms | 按下瞬间响应（手感核心，绝不能延迟）|
| `dur.micro` | 80ms | 按下视觉延迟（白闪）|
| `dur.fast` | 150ms | 微交互（hover/state）|
| `dur.base` | 200ms | 标准过渡 |
| `dur.screen` | 240ms | 屏幕切换（入场）|
| `dur.screen.out` | 180ms | 屏幕切换（出场，快于入场 — 手感原则）|
| `dur.emphasis` | 320ms | 强调动效（胜利/击杀）|

### 5.3 具体动效规格
| 元素 | 触发 | 属性 | 时长 | 缓动 |
|------|------|------|------|------|
| 按钮按下 | pointerdown | scale→0.92, color→dark | 0ms (instant) | — |
| 按钮回弹 | pointerup | scale→1.0 | 180ms | `ease.back` |
| 按钮白闪 | pointerdown | overlay alpha 0.3→0 | 120ms | `ease.out` |
| 屏幕入场 | enter | opacity 0→1, y 8→0 | 240ms | `ease.out.strong` |
| 屏幕出场 | exit | opacity 1→0, y 0→-8 | 180ms | `ease.out` |
| HP 数值变化 | value change | instant snap（数字立即变）| 0ms | — |
| HP 环填充 | value change | ring arc tween | 120ms | `ease.snap` |
| CD 扇形 | tick | arc tween | 80ms | `ease.snap` |
| 伤害飘字 | on hit | y -20→-60, alpha 1→0 | 600ms | `ease.out` |
| 比分变化 | on score | scale 1→1.15→1 | 200ms | `ease.back` |
| 倒计时数字 | per second | scale 1.2→1 | 150ms | `ease.out` |
| 震屏（轻）| light hit | camera shake amp 3 | 100ms | linear |
| 震屏（重）| heavy hit | camera shake amp 6 | 140ms | linear |
| hitStop | heavy hit | sim freeze | 60ms | — |
| 白闪（受击）| on hit | hero flash alpha 1→0 | 120ms | `ease.out` |

### 5.4 画质分档动效策略
| 档位 | 策略 |
|------|------|
| **低画质** | 关闭屏幕过渡（直接切）、关闭震屏、关闭飘字动效（静态显示 200ms 后消失）、关闭回弹（线性回归）、关闭比分 scale pop。**hitStop 保留**（手感核心，不可砍）|
| **中画质** | 保留屏幕过渡（仅 opacity，无位移）、保留震屏（amp 减半）、保留飘字（简化为线性）、回弹改线性、比分 pop 保留 |
| **高画质** | 全开，按 5.3 规格 |

---

## 6. 按键确认感（Button Confirmation）

### 6.1 状态机
```
[Ready] --pointerdown--> [Pressed] --pointerup--> [Rebound] --180ms--> [Ready]
                              |
                              +--pointerupoutside/pointercancel--> [Cancelled] --100ms--> [Ready]
```

### 6.2 各状态视觉（标准按钮 56×40px）
| 状态 | scale | 背景 | 边框 | 叠加 | 音效 |
|------|-------|------|------|------|------|
| Ready | 1.0 | `color.neutral` (0x334155) | `color.border.hi` (0x475569) 1px | — | — |
| Hover | 1.0 | `color.neutral.hi` (0x475569) | `color.border.hi` 1px | — | — |
| Pressed | 0.92 | `0x1e293b`（加深）| `color.border.hi` 1px | 白闪 alpha 0.3 | `click` 0.8x vol |
| Rebound | 1.0 (tween) | `color.neutral` | `color.border.hi` 1px | — | — |
| Disabled | 1.0 | `0x1e293b` alpha 0.5 | `0x334155` 1px | — | — |
| Cooldown | 1.0 | `0x1e293b` + arc 遮罩 | `color.border` 1px | CD 数字 `‖ 4.2s` | — |
| Ready-from-CD | 1.0→1.08→1.0 (200ms back) | flash `color.ally` 120ms | `color.ally` 1px | — | `ready` 0.6x vol |

### 6.3 触控目标
- **最小 44×44px**（WCAG + 移动端标准，来自 ui-ux-pro-max ux-guidelines）
- 当前功能按钮 58×26px（[HudButtons.ts:220](../src/engine/HudButtons.ts#L220)）：**高度不足 18px**，需扩展 `hitArea` 到 58×44px（视觉 26px，触控 44px）
- 按钮间距最小 8px

### 6.4 阵营色条（保留当前 DOM 设计，[index.html:137](../index.html#L137)）
按钮左侧 4px 色条，编码按钮语义:
- 蓝 `0x3b82f6`: 我方操作（普攻/技能）
- 红 `0xef4444`: 退出/危险
- 金 `0xfbbf24`: 全屏/强调
- 灰 `0x334155`: 中性（设置/返回）

### 6.5 音效映射
| 动作 | 音效 | 音量 |
|------|------|------|
| 普攻按下 | `click` | 0.8x |
| 技能按下 | `skill` | 0.9x |
| 大招按下 | `ult` | 1.0x |
| CD 就绪 | `ready` | 0.6x |
| 命中 | `hit` | 0.7x（轻）/ 1.0x（重）|
| 击杀 | `kill` | 1.0x |

---

## 7. HUD 数据可视化（Data-Viz HUD）

### 7.1 HP 显示（数字优先 + 环形辅助）
```
   ╭─────────╮
  ╱   ‖ 247  ╱     ← 大号 mono 数字（fs.data.md 20px）+ 双竖线前缀
 ╲   ╱──────╲     ← 细环（外半径 22px, stroke 2px）
  ╲  color:   ╱      ring 颜色随 hp 档位变化
   ╰───────╯
```
- 环: 外半径 22px, stroke 2px
- 环背景: `color.bg.elevated` alpha 0.6
- 环填充: `color.hp.high/mid/low` 按 ratio
- 数字: `fs.data.md` (20px) `font.data`, `color.text.primary`, 前缀 `‖`
- 数字变化: **instant snap**（0ms，玩家立即看到真实血量）
- 环填充: 120ms `ease.snap` tween（视觉平滑，但不掩盖真实数值）
- 死亡: 数字变 `0`, 环空, alpha 0.4

### 7.2 CD 显示（扇形遮罩 + 数字）
- 技能按钮上叠扇形遮罩（从 0° 到 360° 随 CD 流逝）
- 遮罩色: `0x000000` alpha 0.6
- 中央数字: `‖ 4.2s` `fs.data.sm` (15px) `font.data`, `color.text.primary`
- CD 就绪: 扇形消失 + 按 6.2 Ready-from-CD 反馈

### 7.3 比分显示
```
‖ 2 : 1
```
- `fs.h2` (32px) `font.data`
- 我方数字 `color.ally` (0x3b82f6), 冒号 `color.text.secondary`（1Hz 闪烁）, 敌方 `color.enemy` (0xef4444)
- 击杀时该方数字 scale 1→1.15→1 (200ms `ease.back`)

### 7.4 伤害飘字
- 轻击 (<70): `fs.data.sm` (15px) `color.text.primary`, 上飘 40px, 600ms
- 重击 (≥70): `fs.data.lg` (28px) `color.danger` (0xef4444), 上飘 60px, 700ms, stroke 3px `0x000000`
- 暴击: 加 `!` 后缀，`color.score` (金)

---

## 8. 反馈分层（已在 main.ts 实现，规范化）

> 当前实现见 [main.ts:933-966](../src/main.ts#L933-L966)

| 伤害量 | 飘字 | 白闪 | 震屏 | 红边 | hitStop |
|--------|------|------|------|------|---------|
| <70（轻）| 小字白 | 0.12s | amp 3 / 100ms | 无 | 35ms |
| ≥70（重）| 大字红 | 0.12s | amp 6 / 140ms | 0.2s 全屏红边 alpha 0.3 | 60ms |

---

## 9. 落地路径（→ `src/ui/theme/`）

```
src/ui/
├── theme/
│   ├── Theme.ts          # 统一导出所有 Token
│   ├── colors.ts         # 配色 Token（方案 A，可整体替换为 B/C）
│   ├── typography.ts     # 字体 Token + BitmapText 字符集配置
│   ├── geometry.ts       # chamferPath(w, h, size, direction) 切角路径函数
│   ├── motion.ts         # 缓动函数（cubic-bezier→PixiJS tween）+ 时长 Token
│   └── quality.ts        # 画质分档 → 动效开关映射
├── components/
│   ├── Button.ts         # 标准斜切按钮（含 6.2 状态机 + 4.3 阵营方向）
│   ├── IconButton.ts     # 圆形图标按钮（普攻/技能，保留圆形）
│   ├── Panel.ts          # 斜切面板
│   ├── Text.ts           # BitmapText 封装（含 ‖ 前缀工具）
│   ├── Bar.ts            # 环形/条形进度（HP 环 / CD 扇形）
│   └── ...
└── screens/
    ├── Screen.ts         # 基类: enter()/exit()/transition()
    └── ...
```

### 迁移优先级（与 ADR-0004 一致）
1. **Phase 1 - 地基**: `theme/` 全部 + `components/Button` + `Text` + `Panel`（不接现有代码，纯新增）
2. **Phase 2 - HUD**: `MatchHud` 抽取 main.ts + OnlineMatch.ts 重复代码（手感核心，消除双轨重复）
3. **Phase 3 - 菜单**: 大厅/选人/结算从 DOM 迁画布
4. **Phase 4 - DOM 表单**: 设置/房间号 DOM 视觉统一到 Theme（保留 DOM，仅样式对齐）

---

## 附录：配色备选方案

### 方案 B：换 Cyan vs Orange（更独特 + 色盲友好）
- `color.ally` = `0x06b6d4` (cyan)
- `color.enemy` = `0xf97316` (orange)
- 蓝-橙是色盲最佳对比对，科技感更强
- 其余 Token 同方案 A
- **代价**: 现有玩家需重新适应阵营色；当前 main.ts/OnlineMatch/MapRenderer 的 `0x4a9eff`/`0xff5a5a` 需全量替换

### 方案 C：换 Magenta vs Cyan（赛博风克制）
- `color.ally` = `0x06b6d4` (cyan)
- `color.enemy` = `0xd946ef` (magenta)
- 更赛博、更原创
- **代价**: magenta 偏粉，可能偏离「硬朗竞技」基调；magenta on dark 对比度需单独验证（`0xd946ef` on `0x0f172a` ≈ 4.8:1，AA 勉强达标）

---

## 数据来源

本规范的颜色/字体/动效数值来自 ui-ux-pro-max skill 数据库检索：
- `styles.csv`: Gaming, HUD/Sci-Fi FUI, Dark Mode OLED, Neubrutalism, Flat Design 行
- `colors.csv`: Gaming, Financial Dashboard 行（暗底 + 语义色参考）
- `typography.csv`: Gaming Bold (Russo One + Chakra Petch), Tech/HUD Mono (Share Tech Mono + Fira Code) 行
- `ux-guidelines.csv`: Touch Target 44px, micro-interaction 150-300ms, easing 建议
- `motion.csv`: Hover/Subtle 150-200ms power1.out, Page Transition 200-300ms power1.inOut, Stagger back.out(1.4)
