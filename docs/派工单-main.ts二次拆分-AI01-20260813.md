# 派工单：main.ts 二次拆分瘦身（1,151 行 → 目标 ≤800 行）

> 派发：集成者 → AI-01（美术/UI 域）
> 性质：重构（纯搬移，行为零变化）
> 依据：代码库健康度体检（2026-08-13）——main.ts 上次拆分（2026-08-10）后从 996 行回涨到 **1,151 行**，超目标 ≤1000 行 15%；且 `startMatch` 单函数约 **586 行**、`startMatch2v2` 约 316 行，为全库最难的巨型函数。先例：`docs/工单-main.ts拆分瘦身-AI1-20260810.md`
> 用户确认：2026-08-13「可以」（同意派工重构）
> 状态：⏳ 待实施

---

## 一、背景与目标

`src/main.ts` 已达 **1,151 行**（上次拆分到 996 行后，v0.97 系列迭代又把对局逻辑塞了回来）。问题：

- `startMatch` 单函数 ~586 行：对局初始化 + 渲染镜像 + 输入 + 事件消费 + HUD + 结算全在一个函数里
- `startMatch2v2` ~316 行，与 startMatch 有大量相似编排（地图/相机/特效层/拾取层/HUD/循环）
- main.ts 仍承担「对局流程」职责，但组织方式让新增英雄/技能/结算改动都要触碰这个巨型函数

**目标**：把对局流程内的可独立部分继续下放到 `src/ui/**` 与 `src/engine/**`，main.ts 收敛为装配 glue + 流程骨架（目标 ≤800 行），`startMatch` 拆分为多个小函数（每个 ≤150 行）。

**铁律**：① 行为零变化（纯搬移/纯拆分，不改逻辑）② 不碰 `src/core/**`、`server/src/**`、`src/net/**` ③ 不删不改名导出符号（`build2v2Hud`/`createLayoutEditor`/`IS_TOUCH`/`gameApp`/`currentLoop` 等被外部引用）④ 回归保护优先。

## 二、拆分建议（按此实施，可自行调整粒度）

### 1. `startMatch` 内拆出对局装配 → `src/ui/matchSetup.ts`（新建）
- 地图 + 摄像机 + 特效/血包层装配（复用 `createMatchScene`，将调用处收拢）
- 英雄渲染镜像 + 对局驱动创建（玩家英雄/敌方 AI 创建逻辑）
- HUD 构建 + 绑定
- 输入绑定
- 目标：`startMatch` 从 586 行降到骨架（创建场景 → 建循环 → 启动），具体步骤函数化

### 2. `startMatch2v2` 与 `startMatch` 共用骨架 → `src/ui/matchSetup.ts`
- 两者共享的「场景创建 → 渲染层 → 循环启动」顺序收敛为公共步骤函数
- 2v2 特有逻辑（NetMatch 桥接/队伍渲染）保留在各自函数

### 3. 对局事件消费 → `src/ui/matchLoop.ts`（新建，可选）
- 每帧 tick 内的事件分发（拾取/伤害/技能/击杀/胜负判定）如可独立则移出

### 4. 留在 main.ts（装配 glue + 流程骨架，目标 ≤800 行）
`main()` / `startMatch`（骨架）/ `startMatch2v2`（骨架）/ `cleanupMatch` / `createMatchScene` / `createPopupSystem` / `createToastSystem` / `createHintTip` / `syncPickupLayer` / `createHeroStatus` / `build2v2Hud`(导出保持) / `initWatermark` / `detectDevice` / `finishLoading` / `enterFullscreen` / `toast` / `createLayoutEditor` 等

## 三、实施要求

1. **纯搬移/纯拆分优先**：函数原样移动或按原逻辑拆小，**禁止顺手重构逻辑**（行为变化留到后续工单）
2. 跨模块共享状态：抽到新模块 `export` 或经参数传递，**保持对外接口不变**
3. `main()` 装配顺序不变；导出符号一个都不能少
4. 拆分后每个新函数 ≤150 行，注释说明职责

## 四、验收标准（提交交付单时逐条自证）

1. [ ] `main.ts` 从 1,151 行降到 ≤800 行
2. [ ] `startMatch` / `startMatch2v2` 拆分为多个 ≤150 行小函数，无巨型函数残留
3. [ ] 所有原导出符号仍存在且签名不变（grep 对照拆分前）
4. [ ] `npm run build` PASS（tsc + vite 无报错）
5. [ ] `npx tsx tools/verify-win.ts` / `verify-respawn.ts` / `verify-liuzezhong.ts` 全部 PASS（对局行为未变）
6. [ ] 本地起 `npm run dev` 目检：单机 1v1 / 2v2 / 训练营 各打一局，行为与拆分前一致
7. [ ] 在线 1v1/2v2 冒烟 PASS（若本地可连服务器）

## 五、交付物

- 新增/修改文件清单
- 拆分对照表（原函数 → 新归属文件/新函数名）
- 导出符号核对表（拆分前 vs 拆分后）
- 验证证据（build 输出 + verify 输出 + 目检记录）

---

> 交付后回传集成者整合。收到交付单后集成者负责：跑通验证 → 定版本号（本次为纯重构，patch 级 v0.98.1 或并入下一功能版）→ 上传服务器 → 打包 APK。
