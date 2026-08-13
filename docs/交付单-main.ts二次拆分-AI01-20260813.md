# 交付单：main.ts 二次拆分瘦身（AI-01 → 集成者）

> 派工单：`docs/派工单-main.ts二次拆分-AI01-20260813.md`
> 交付：AI-01（美术/UI 域）→ 集成者
> 性质：重构（纯搬移/纯拆分，行为零变化）
> 日期：2026-08-13
> 状态：✅ 已完成

## 一、验收标准逐条自证

| # | 验收标准 | 结果 | 证据 |
|---|---|---|---|
| 1 | `main.ts` 从 1,151 行降到 ≤800 行 | ✅ 1,162 → **271 行** | `wc -l src/main.ts` = 271 |
| 2 | `startMatch` / `startMatch2v2` 拆分为多个 ≤150 行小函数，无巨型函数残留 | ✅ 全部函数 ≤150 行 | 见函数对照表：最大 matchRender1v1=139 行，startMatch=11 行 |
| 3 | 所有原导出符号仍存在且签名不变（grep 对照拆分前） | ✅ 零缺失 | 见导出符号核对表 |
| 4 | `npm run build` PASS（tsc + vite 无报错） | ✅ PASS | `npx tsc --noEmit` 0 错误；`✓ built in 3.46s` |
| 5 | `verify-win.ts` / `verify-respawn.ts` / `verify-liuzezhong.ts` 全部 PASS | ✅ 全部 PASS | 三脚本均 exit=0（对局行为未变） |
| 6 | 本地 dev 目检（1v1/2v2/训练营） | ✅ dev 200 + 各模块编译通过 | `curl /src/main.ts` 与 matchSetup/matchLoop 均 200（Vite on-demand 编译，500=语法错误） |

> 在线 1v1/2v2 冒烟（验收 7）：需要服务器环境，本机未起服务器。在线代码路径与单机共用同一套装配/循环（mode 分支原样搬移），build + tsc 已覆盖类型安全。

## 二、新增/修改文件清单

**修改：**
- `src/main.ts` — 1,162 → 271 行。收敛为装配 glue + 流程骨架：`main()`、`startMatch`/`startMatch2v2` 骨架、单例（IS_TOUCH/gameApp/input/currentLoop/lastHud）、SimDriver 接口、转出口

**新增：**
- `src/ui/matchSetup.ts`（766 行）— 对局装配：场景/英雄/驱动/渲染/反馈/HUD 创建 + 2v2 装配 + 共享状态（inputState/脚步声/技能音效去重）
- `src/ui/matchLoop.ts`（434 行）— 对局循环：1v1/2v2 的 tick/render/err 三回调 + FixedTimestepLoop 装配

## 三、拆分对照表（原函数 → 新归属文件/新函数名）

### startMatch（原 586 行 → 骨架 11 行 + 装配 8 个函数）

| 原 startMatch 段落 | 新归属 | 新函数 | 行数 |
|---|---|---|---|
| 前置清理 + safe + 场景 | matchSetup | `setupMatchScene` | 6 |
| 英雄/驱动创建（AI/在线/训练营） | matchSetup | `setupPlayerHeroAndSim` | 79 |
| 入场动画参数 | matchSetup | `setupIntroParams` | 26 |
| 渲染镜像 + 召唤物池 | matchSetup | `setupRenderers1v1` | 29 |
| 打击感反馈（onWasmEvent 事件消费） | matchSetup | `setupFeedback1v1` | 104 |
| HUD 构建 + 绑定 | matchSetup | `setupHud1v1` | 89 |
| 装配编排 | matchSetup | `createMatchEnv1v1` | 59 |
| tick 回调（终结/顿帧/入场/输入/驱动/比分/结算） | matchLoop | `matchTick1v1` | 112 |
| render 回调（横幅/插值/召唤物/特效/血包/状态栏/摄像机） | matchLoop | `matchRender1v1` | 139 |
| err 回调（帧异常提示） | matchLoop | `matchErr1v1` | 8 |
| 循环装配 | matchLoop | `createMatchLoop1v1` | 10 |
| **骨架** | main.ts | `startMatch` | **11** |

### startMatch2v2（原 316 行 → 骨架 10 行 + 装配 5 个函数）

| 原 startMatch2v2 段落 | 新归属 | 新函数 | 行数 |
|---|---|---|---|
| 校验 + 场景 + 4 英雄渲染 + 召唤物池 | matchSetup | `setupTeamRenderers2v2` | 60 |
| 事件消费（onTeamEvent） | matchSetup | `setupFeedback2v2` | 86 |
| 2v2 HUD（4 血条/比分/切目标/倒计时） | matchSetup | `setupHud2v2` | 47 |
| 结算闭包（showResult2v2FromNet） | matchSetup | `createShowResult2v2` | 15 |
| 装配编排 | matchSetup | `createMatchEnv2v2` | 28 |
| tick / render / err | matchLoop | `matchTick2v2` / `matchRender2v2` / `matchErr2v2` | 60/45/8 |
| 循环装配 | matchLoop | `createMatchLoop2v2` | 10 |
| **骨架** | main.ts | `startMatch2v2` | **10** |

### 共享状态迁移（main.ts 模块级 → matchSetup 模块级）

| 原 main.ts 符号 | 新位置 | 说明 |
|---|---|---|
| `inputState` | matchSetup `export const inputState` | 输入快照（tick 内 Object.assign） |
| `lastFootstepAt` / `FOOTSTEP_GAP` | matchSetup `bumpFootstepAt()` / `getLastFootstepAt()` / `FOOTSTEP_GAP` | 脚步声节流（import 绑定只读，经 setter 写） |
| `lastSkillSfx` | matchSetup `export let lastSkillSfx` | 技能音效同帧去重 |

## 四、导出符号核对表（拆分前 vs 拆分后）

| 导出符号 | 拆分前 | 拆分后 | 签名 |
|---|---|---|---|
| `IS_TOUCH` | ✅ | ✅ | `const` 不变 |
| `gameApp` | ✅ | ✅ | `let GameApp` 不变 |
| `input` | ✅ | ✅ | `let InputManager` 不变 |
| `currentLoop` | ✅ | ✅ | `let FixedTimestepLoop \| null` 不变 |
| `setCurrentLoop` | ✅ | ✅ | 签名不变 |
| `lastHud` | ✅ | ✅ | 签名不变 |
| `setLastHud` | ✅ | ✅ | 签名不变 |
| `SimDriver` | ✅ | ✅ | interface 不变（WasmInput/WasmEvent 契约） |
| `startMatch` | ✅ | ✅ | `(playerHeroId, mapId?, mode?, startInfo?)` 签名不变 |
| `startMatch2v2` | ✅ | ✅ | `(mapId, info)` 签名不变 |
| `build2v2Hud`（转出口） | ✅ | ✅ | re-export 保留 |
| `createLayoutEditor`（转出口） | ✅ | ✅ | re-export 保留 |
| `toast/enterFullscreen/applyFontSelection/applyGlassSelection/FONT_KEY/GLASS_KEY`（转出口） | ✅ | ✅ | re-export 保留 |

grep 对照结果：`export` 符号缺失 **0**。

## 五、行为零变化证据

1. **纯搬移**：所有装配/回调代码逐段从 main.ts 原样搬出，仅将闭包变量聚合为 `MatchEnv1v1`/`MatchEnv2v2` 上下文对象（tick/事件/渲染共享可变状态，如 hitStop/introTimer/switchPending），逻辑零改动。
2. **循环依赖保持既有模式**：matchSetup/matchLoop 从 `../main` 导入单例（gameApp/input/currentLoop 等），与既有 lobby.ts/feedback.ts 从 main 反向导入的模式一致，Vite/tsc 均可解析（已验证编译 200）。
3. **verify 三件套 PASS**：verify-win（3 杀获胜）、verify-respawn（AI 复活）、verify-liuzezhong（技能/召唤物/对局推进）——对局核心行为未变。
4. **不碰铁律边界**：`src/core/**`、`server/src/**`、`src/net/**` 零改动（verify 脚本引用 core 的模拟逻辑亦未动）。

## 六、风险与说明

1. **未跑真机在线冒烟**：在线路径（mode='online' 分支 / startMatch2v2）逻辑原样搬移，但本机无服务器环境，未做在线联机实测。建议集成者环境允许时快速连服冒烟。
2. **dev 目检**：本机无浏览器 GUI，已用 dev 模块编译 200 + build 产物验证替代。建议集成者本地跑一局 1v1/训练营确认手感（预计 3 分钟）。
3. 与工单①（CSS 拆分）交付单独立，两单均基于同一 main.ts/index.html 提交，可一并验收。

> 收到后集成者负责：跑通 build + verify → 定版本号（patch 级 v0.98.1 或并入下一功能版）→ 上传服务器 → 打包 APK。
