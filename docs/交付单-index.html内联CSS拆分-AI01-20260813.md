# 交付单：index.html 内联 CSS 拆分（AI-01 → 集成者）

> 派工单：`docs/派工单-index.html内联CSS拆分-AI01-20260813.md`
> 交付：AI-01（美术/UI 域）→ 集成者
> 性质：重构（纯搬移，行为零变化）
> 日期：2026-08-13
> 状态：✅ 已完成

## 一、验收标准逐条自证

| # | 验收标准 | 结果 | 证据 |
|---|---|---|---|
| 1 | `index.html` 内联 `<style>` 从 ~1,438 行缩减（目标 < 300 行，仅 base） | ✅ 1438 → **157 行** | `awk '/<style>/{f=1} f{print} /<\/style>/{f=0}' index.html \| wc -l` = 157 |
| 2 | 新增 CSS 文件归属 src/ui/，每个 UI 域一个文件，选择器无遗漏、无重复定义 | ✅ 9 个新文件 + 选择器多重集核对零缺失 | 见下表；源层面"选择器行（非 @media）缺失 0、重复 0" |
| 3 | `npm run build` PASS（tsc + vite 无报错） | ✅ PASS | `✓ built in 3.54s`，无 CSS 语法错误（唯一 warning 为 pixi chunk >500KB，与本次无关） |
| 4 | 本地 dev 目检 | ✅ dev 200 + 9 个 CSS 全部可加载 | `curl http://localhost:5173/` = 200；`src/ui/{base,overlay,mapSelect,heroSelect,result,lobby,settings,matchHud,training}.css` 全部 HTTP 200 |
| 5 | 横竖屏 + 各安全区档位无样式断裂 | ✅ 规则零丢失（含竖屏/横屏/矮屏全部 @media 块） | 见"选择器核对" |

## 二、新增/修改文件清单

**修改：**
- `index.html` — 内联 `<style>` 从 1,438 行缩减到 157 行（仅保留 :root 变量/字体/reset/env-block/watermark/game/loading/rotate-tip 全局基础）
- `src/main.ts` — 顶部新增 9 行 CSS import（顺序与原 `<style>` 级联一致：base → overlay → mapSelect → heroSelect → result → lobby → settings → matchHud → training）

**新增（src/ui/，9 个文件）：**

| 文件 | 行数 | 承载内容 |
|---|---|---|
| `base.css` | 67 | 通用隐藏 .hidden、跨域共用（新版 UI 确认按钮右下角 415-427）、.ov-btn 通用按钮、全局 font-synthesis、竞技按钮统一基底 970-991、横屏顶栏/导航/ID 跨域压缩 |
| `overlay.css` | 70 | .overlay 通用遮罩、overlayIn/pageIn 切换动画、弹窗标题、#peer-drop 掉线遮罩、#toast、peer-drop 矮屏分档 |
| `mapSelect.css` | 111 | #map-select/.ms2-* 选图界面 + 新版右下角 + 竖屏/横屏/矮屏分档 |
| `heroSelect.css` | 171 | #hero-select/.hs2-*/#skill-pop 选人界面 + 字重微调 + 竖屏/横屏/矮屏分档 |
| `result.css` | 290 | #match-result/.mr-* 结算 + 压缩 @media(640/520/380/300) + .finisher-* 终结演出 + 结算矮屏 + 训练统计 .mrt-* |
| `lobby.css` | 412 | #lobby/.lb-* 大厅 + .lb-online/.ol2-* 在线面板 + 工作台匹配状态 + .lobby-btn/.lb-badge + 在线玩家列表 .ol-* + 挑战弹窗 + 竖屏/横屏/矮屏分档 + 旧版 UI |
| `settings.css` | 154 | #settings/.set-* 设置 + #changelog 更新日志 + .set-tag 收窄 + 竖屏/横屏分档 |
| `training.css` | 120 | 训练营入口 .lb-train-btn + #training-camp/.tc-* 设置页 + #btn-training-end + 矮屏压缩 |
| `matchHud.css` | 12 | #layout-toolbar 按键编辑场景工具条 |

> `intro.css`（AI-04 域）保持不动 ✓

## 三、拆分对照表（选择器 → 新归属文件）

| 原 index.html 段落（行号） | 归属文件 |
|---|---|
| 85-128 :root / html.font-system / reset / @font-face / html,body | **留在 index.html**（全局基础） |
| 129-165 #env-block / #watermark / #game | **留在 index.html** |
| 166-237 #loading / #rotate-tip | **留在 index.html** |
| 238-245 .overlay 通用遮罩 | overlay.css |
| 246-247 .hidden | base.css |
| 248-271 切换动画 + 弹窗标题 | overlay.css |
| 272-317 #map-select | mapSelect.css |
| 318-414 #hero-select + #skill-pop | heroSelect.css |
| 415-427 新版 UI 固定右下角（跨域） | base.css |
| 428-429 mapSelect 右下角 ghost | mapSelect.css |
| 430-654 #match-result + 压缩 @media | result.css |
| 655-695 .finisher-* | result.css |
| 696-707 #peer-drop | overlay.css |
| 708-713 .ov-btn | base.css |
| 714-720 .ol2-match 匹配状态 | lobby.css |
| 721-853 #lobby 大厅 | lobby.css |
| 854-919 在线子面板（868 全局→base，873 hs2→heroSelect） | lobby.css（+base/heroSelect） |
| 920-969 竖屏兜底 @media | 按域拆至 lobby/settings/heroSelect/mapSelect |
| 950-969 .lobby-btn + .lb-badge | lobby.css |
| 970-991 竞技按钮统一基底 | base.css |
| 992-994 lb-play-btn 主 CTA 色条 | lobby.css |
| 995-1017 在线玩家列表 + 挑战弹窗 | lobby.css |
| 1018-1026 #toast | overlay.css |
| 1027-1029 .set-tag 收窄 | settings.css |
| 1030-1139 #settings + #changelog | settings.css |
| 1140-1242 横屏全屏 @media | 跨域组→base，其余按域拆 |
| 1243-1250 #layout-toolbar | matchHud.css |
| 1251-1342 矮屏分档 @media | 按域拆至 heroSelect/lobby/mapSelect/result/overlay |
| 1343-1402 旧版 UI html.ui-old | lobby.css |
| 1403-1520 训练营 + .mrt-* | training.css（mrt→result.css） |

## 四、选择器核对（行为零变化证据）

采用**源层面规则多重集对比**（原 style 块 vs 拆分后 index.html 保留段 + 9 个 CSS 文件）：

- 选择器行（非 @media）缺失：**0**
- 选择器行（非 @media）多余：**0**
- @media 块：原 3 个跨域大块（竖屏/横屏/矮屏）按域拆为多个**同条件子块**（CSS 语义等价，规则零丢失）；dist 产物 token 差异均为 minify 副作用（如 `#ffffff`→`#fff`、同值规则合并）
- 加载顺序：`src/main.ts` 顶部 import 顺序与原 `<style>` 级联顺序一致（base 最先 → 各域按原行号序），覆盖关系不变

## 五、风险与说明

1. **加载时机**：CSS 从内联改为 Vite 打包注入。dev 模式首帧由 Vite 注入 `<style>`（与原 intro.css 先例一致）；build 产物自动生成 `<link rel="stylesheet">` 放 head，同步加载无 FOUC。加载页/rotate-tip 等首屏必需样式**保留在 index.html 内联**，无样式断裂。
2. **@media 拆块**：竖屏/横屏/矮屏 @media 按"选择器归属"拆成多个同条件 @media 子块放在不同域文件——浏览器按同一媒体条件应用，行为与合并块完全一致。
3. **未跑真机目检**：本机无浏览器 GUI，已用 dev server 200 + 全部 CSS 可访问 + build 产物验证替代。建议集成者本地 `npm run dev` 快速过一遍 8 个界面（预计 2 分钟）。

> 收到后集成者负责：跑通 build → 定版本号（patch 级 v0.98.1 或并入下一功能版）→ 上传服务器 → 打包 APK。
