# 分域并行开发架构（4 域 + 集成者）

## 背景

项目功能面扩张（大厅/选人/选地图/在线对战/片头动画/多主题/多地图），单会话串行开发成为瓶颈。用户要求把项目按领域拆给多个 AI 并行开发，并"先重构、再并行"。

> **各域开工前必读**：[作者偏好与开发约定](../developer-conventions.md)（作者特殊习惯 + 硬性开发约定，冲突即不合规）。

## 决策

### 1. 五个开发域 + 一个集成者

| 域 | 职责 | 独占文件（唯一写权） | 红线（只读/禁止写） |
|----|------|--------------------|--------------------|
| AI-1 美术/UI | 视觉语言、主题色、HUD、UI 组件、英雄素材、选人/选地图界面 | `src/ui/**`（含拆分后 heroSelect.ts/mapSelect.ts/online.ts）、`src/engine/HudButtons.ts`、`src/engine/EffectRenderer.ts`、`assets/heroes/**`、`docs/ui-*.md` | `src/core/**`、`src/config/heroes.ts`、intro、网络、服务器 |
| AI-2 地图设计 | 地图布局、血包/道具点、地图渲染、地图预览工具 | `src/core/MapDef.ts`、`src/core/Pickups.ts`、`src/engine/MapRenderer.ts`、`docs/map-*.md`、`src/mapPreview.ts`、`map-preview.html` | 英雄数值、UI、intro |
| AI-3 玩法/英雄平衡 | 英雄数值、技能、AI、对局规则、模拟核心 | `src/config/heroes.ts`、`src/core/Hero.ts`、`src/core/Skills.ts`、`src/core/Match.ts`、`src/core/AI.ts`、`src/core/GameState.ts`、`src/core/types.ts`、`docs/decisions/**` | UI、地图渲染、intro、服务器实现 |
| AI-4 开场动画 | 片头动画素材、文案、播放逻辑 | `src/ui/intro.ts`（拆分后）、`src/ui/intro.css`、`public/assets/intro/**`、`intro-copy/**` | 其余全部 |
| AI-5 在线/服务器工程 | 服务器实现、网络协议、连接管理、心跳保活、重连 | `server/src/**`（含 index/gateway/room/matchmaking/sim）、`src/net/**`（client/protocol） | UI、地图、英雄数值、intro |
| 集成者（主会话） | 工单中枢、合并各域产出、统一回归、版本、发布 | `index.html`、`src/main.ts`、`src/config/changelog.ts`、`docs/adr/**`、`deploy-server.ps1`、`build-apk.bat`、`android/gradle.properties` | 各域独占文件只读 |

> **v0.58.0 更新**：登记 AI-5 在线/服务器域（2026-08-06，作者确认）。`server/src/**` 与 `src/net/**` 由集成者划转 AI-5 实现；集成者保留 index.html/main.ts/changelog 与发布（部署/APK/版本）权，server 文件仅在部署时经 deploy-server.ps1 同步。

### 1.1 模拟核心只读铁律（AI-3 与 AI-5 交界）

`src/core/**` 是客户端（AI 模式）与服务器（在线模式）共享的模拟核心，**唯一写权归 AI-3**。服务器端 `server/src/sim.ts` 归 AI-5 实现，但必须与 `src/core/**` 逻辑一致（两端一致铁律）；sim.ts 改动若涉及模拟行为，需 AI-3 评审后落地。

### 2. 一次性拆分重构（并行前置条件）

- intro 的 HTML/CSS/JS 从 `index.html`/`main.ts` 抽出到 `src/ui/intro.ts`（独立样式注入），`index.html` 不再含 intro 内容
- 选人/选地图界面逻辑从 `main.ts` 拆到 `src/ui/heroSelect.ts` / `src/ui/mapSelect.ts`
- 拆完后每个域只碰自己的文件，杜绝公共区写冲突

### 3. 协作与发布流程

- 各域在自己的独占文件内并行开发，**不直接发布**
- 域产出 → 集成者合并 → 统一诊断回归（片头/选人/选地图/在线全链路 CDP 脚本）→ 一次性升版本 + `deploy-server.ps1` + `build-apk.bat` 归档
- 版本号、changelog、APK 归档权归集成者（避免并行期间版本冲突）

## 权衡

| 选项 | 选定 | 理由 |
|------|------|------|
| 同仓库分域 vs 独立子项目 | 同仓库分域 | 当前规模 monorepo 接线成本过高；文件所有权 + 集成者已能隔离冲突 |
| 先重构 vs 靠约定划界 | 先重构 | index.html/main.ts 是真实公共区，靠约定必然覆盖 |
| core 共享 vs 复制 | core 共享（沿用铁律） | 保证两端模拟一致，避免线上/离线行为分叉 |

## 状态

已批准（v0.57.6）。拆分重构已完成：

- **intro** → `src/ui/intro.ts` + `src/ui/intro.css`（AI-4 独占；index.html 移除 intro HTML/CSS/内联脚本）
- **选人界面** → `src/ui/heroSelect.ts`（AI-1 独占，回调式接入 main.ts）
- **选地图界面** → `src/ui/mapSelect.ts`（AI-1 独占，含选中地图状态 `getSelectedMapId()`）
- main.ts 瘦身为集成装配层（约 -260 行）
- 全流程 CDP 回归（片头→大厅→选人→技能弹窗→选地图→开局）PASS

**v0.58.0 追加**：登记 AI-5 在线/服务器域（server/src/**、src/net/** 划转），在线大厅 UI 拆分至 `src/ui/online.ts`（集成者），AI-1 矮屏分档推广收编。

**v0.58.2 协作模式变更（作者确认，省成本）**：默认由**集成者直接实施**各域工作（含 UI/地图/玩法/服务器/片头日常改动与修复），不再为每个改动启用独立域 AI；仅两类情况才派域：① 大而独立、需长时间专注的需求（如克制设计+新英雄素材全流程、HUD 重构）② 用户明确要求多需求并行加速时。文件所有权表仍有效（作为读写边界与交接依据），但"谁实施"以工单中枢（集成者）判断为准。

**v0.90.0 追加（main.ts 拆分瘦身工单，AI-1 实施）**：`src/main.ts` 2788 行按域拆分至 `src/ui/**`，拆分后 main.ts ≤1000 行（装配 glue + 对局流程）。新增 AI-1 独占文件：`src/ui/lobby.ts`（大厅+在线面板）、`src/ui/settings.ts`（设置+主题+更新日志）、`src/ui/result.ts`（结算+终结演出，含 `playFinisher/showResult2v2/showResult1v1` 导出）、`src/ui/training.ts`（训练营+状态）、`src/ui/bgm.ts`（BGM 控制，打破 result↔lobby 环）、`src/ui/heroStatus.ts`（英雄状态栏+2v2 HUD，`build2v2Hud` 导出保持）、`src/ui/feedback.ts`（飘字/toast/提示）、`src/ui/watermark.ts`（水印+加载）、`src/ui/matchScene.ts`（场景/清理/血包）、`src/ui/layoutEditor.ts`（按键编辑）、`src/ui/misc.ts`（toast/全屏/字体质感）。共享状态经 export + setter（`setMatchEnded/setCurrentLoop/setLastHud` 等）；`showResult1v1` 由 startMatch 闭包参数化拆出。纯搬移、行为零变化（tsc/build/CDP 全流程/5 个 verify 工具全绿）。

首个并行批次可基于此文件所有权表启动。
