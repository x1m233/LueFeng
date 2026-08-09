# 终结演出（Finisher）：决胜击杀演出设计

## 背景

对局胜负由「先 3 杀获胜（1v1）/ 先得 10 分（2v2），超时比击杀数」决出（`src/core/Match.ts`）。当前决胜瞬间只有音效 + toast 播报（`main.ts:2044-2052`、`1755-1764`），无任何演出——情绪高点缺失。用户 2026-08-10 提出做「终结特效」，经 grilling 访谈收敛（Q1-Q7 全确认）：**决胜击杀演出，命中瞬间冻结世界，长 4s 不可跳过，2v2 同款含胜方立绘闪现，单机/在线都播**。

基础设施现状（explore 调查报告）：
- 判胜链路：`sim.winner → main.ts:2231 → showResult()`（1v1）；`match_end → onEnd2v2 → showResult2v2`（2v2）——演出插在 showResult 之前
- `Camera`（`src/engine/Camera.ts`）暴露 follow/snapTo/shake + zoom 字段，外部可控制推近/锁定
- `EffectRenderer`（`src/engine/EffectRenderer.ts`，AI-1 独占）纯 Pixi 几何特效，已有 burst/aoe-burst，无慢放/全屏闪
- `FixedTimestepLoop`（`src/core/GameLoop.ts`）固定 60Hz，**无 timeScale 机制**，仅有 hitStop 顿帧（只暂停不慢放）
- `SoundManager` 仅 click/attack/hit/skill/kill/countdown/go，无 victory/defeat

## 决策

### 1. 定位：决胜击杀演出（非通用击杀反馈）

终结特效 = 决出胜负的最后一击（1v1 第 3 杀 / 2v2 第 10 分或超时判胜）的**一次性演出**。不做「每个击杀小特效」——那是独立需求线，不混入本设计。

### 2. 触发与挂点

- 触发：`sim.winner` 产生 / `match_end` 到达（2v2 同）
- 挂点：`main.ts` 中 `if (sim.winner) showResult()` 之前插入 `playFinisher(winnerSide, killerInfo, mode)`；演出结束回调再调 `showResult()`
- **纯客户端表现**：演出不改 sim/服务器、不发消息、不动判定——单机/在线共用同一路径（Q7=a）

### 3. 演出构成（Q3=abc，用户选定）

| 元素 | 规格 |
|---|---|
| a. 慢动作 | 全局 timeScale 0.35，持续约 1.6s 后恢复常速 |
| b. 镜头推近击杀者 | Camera zoom 1.25 + follow/lock 击杀者（2v2 人群分散时 zoom 1.15） |
| c. 全屏脉冲 + 粒子爆发 | 击杀点 EffectRenderer burst 粒子 + 全屏脉冲色闪（胜=瓦红 #FF4655 / 败=暗灰） |

**明确不做**（Q3 用户未选，作为后续增强项，见 §7）：d. 大字定格、e. 胜负音效。

### 4. 时序（总长 ~4s，Q4=c，不可跳过 Q5=a）

| 阶段 | 时间 | 内容 |
|---|---|---|
| 冻结 | T0 – 0.8s | hitStop 拉长至 ~300ms 定格 + timeScale 0.35；击杀点 burst + 全屏脉冲色闪 |
| 特写 | T0.8 – 1.6s | 镜头推近击杀者（zoom 1.25 + 锁定），慢放持续 |
| 定格 | T1.6 – 3s | 恢复常速；胜方高亮光晕 / 败方压暗 |
| 收尾 | T3 – 4s | 镜头回位 + 淡出 → 调 showResult() |

### 5. 输入屏蔽

演出期间屏蔽一切输入（移动/技能/点击 UI），点击**不可跳过**（Q5=a）。演出结束时统一恢复。

### 6. 2v2 差异化（Q6=a 同款）

- 冻结/脉冲/慢放同款；推近目标 = 击杀者（胜方成员）
- T1.6s 定格阶段**胜方队伍立绘闪现**（复用结算立绘素材，横排 4 人），败方压暗

### 7. 后续增强项（本次不做）

若验收后觉缺仪式感，低成本可加：d. 大字定格（FINISH!/VICTORY 斜切大字）、e. 胜负音效（SoundManager 新增 victory/defeat 合成音）。

## 实现层要点（交接给实装者）

- **timeScale**：`src/core/GameLoop.ts` 属 `src/core/**`（ADR-0006 模拟核心只读铁律，唯一写权 AI-3）——若在 GameLoop 加 timeScale 字段需 AI-3 评审；**首选方案**：main.ts 包一层（演出期间按 timeScale 驱动 FixedTimestepLoop 步进），不碰 core
- **镜头**：createMatchScene 返回的 camera 直接控制（zoom/follow/snapTo 已暴露）
- **特效**：EffectRenderer（AI-1 独占）复用/新增 burst + 全屏脉冲（DOM overlay 或 Pixi）
- **编排**：main.ts（集成者独占，本工单即授权 AI-1 实装，完成后交回集成者发布）
- **文件所有权提醒**：main.ts/index.html 属集成者（ADR-0006 表），本次由集成者授权 AI-1 实装；EffectRenderer 本就是 AI-1 独占

## 权衡

| 选项 | 选定 | 理由 |
|---|---|---|
| 慢放 vs 只顿帧 | 慢放（timeScale 0.35） | 顿帧只有「暂停感」无「时间感」，VALORANT 回合结束的爽感来自慢放 |
| 推近击杀者 vs 全景 | 推近击杀者 | 决胜者是情绪焦点；2v2 降 zoom 保全员可见 |
| 4s 不可跳过 vs 2.5s 可跳过 | 4s 不可跳过（用户定） | 仪式感拉满；风险：反复刷对局会重复观看，见 §9 |
| 单机/在线都播 | 都播（用户定） | 演出纯表现零同步成本，体验一致 |

## 风险与缓解

- **4s 不可跳过 × 高频对局**：刷 AI/反复测试时每局看满 4s。缓解：演出一次性的、总时长受限；若实测反感，加「连续对局第二次起缩短/跳过」开关（低成本，用户可后定）
- **timeScale 实施位置**：涉及 core 只读铁律，按 §实现层首选方案（main.ts 包层）规避
- **手机性能**：一次性动效、无长循环（延续「动效全一次性」铁律）；全屏脉冲用廉价方式（CSS/DOM 单层 overlay），不在 Canvas 每帧重绘

## 状态

已批准（grilling 访谈 2026-08-10，Q1-Q7 用户全确认）。实装派工单 `docs/工单-终结演出实装-AI1-20260810.md`。
