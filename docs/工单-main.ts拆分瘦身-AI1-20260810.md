# 工单：main.ts 拆分瘦身（2788 行 → 目标 ≤1000 行）

> 派发：集成者 → AI-1（美术/UI 域）
> 性质：重构（纯搬移，行为零变化）
> 依据：`docs/adr/0006-parallel-domain-architecture.md`（拆分先例：intro/heroSelect/mapSelect）、用户 2026-08-10 确认「来」（同意拆分）
> 状态：✅ 已完成（2026-08-10 拆分瘦身至 996 行 + 本地验证通过，见 `docs/工单-交接-main拆分瘦身-集成者-20260810.md`）

---

## 一、背景与目标

`src/main.ts` 已达 **2788 行**，所有流程（大厅/设置/选人/对局/结算/终结演出/训练营/在线）全塞一个文件：
- v0.84 曾因巨型闭包残留一行 `return` 导致「单机 3:0 不结算」回归，排查困难
- `showResult` 是闭包内函数，外部无法直调 → 1v1 结算至今无法自动化测试

**目标**：按域拆到 `src/ui/**`，main.ts 只留装配 glue + 对局流程（≤1000 行）。
**铁律**：① 行为零变化（纯搬移，不改逻辑）② 不碰 `src/core/**`、`server/src/**`、`src/net/**` ③ 不删不改名导出符号（`playFinisher`/`showResult2v2`/`build2v2Hud` 等被 verify 工具/外部引用）④ 回归保护优先。

## 二、拆分映射（按此实施）

### 1. `src/ui/lobby.ts`（大厅 + 在线面板，~750 行）
`updateTopbar` / `showOverlay` / `resumeLobbyBgm` / `readBgmLobby` / `readLobbyBgm` / `readLobbyStream` / `readBgmVolume` / `applyBgmVolume` / `setNavTab` / `backFromSettings` / `refreshLobby` / `readAIDifficulty` / `updatePlayBtn` / `setLobbyMode` / `setupLobby` / `bindGroup` / `setOnlineStatus` / `hideOnlinePanels` / `showMatchingPanel` / `connectOnline` / `disconnectOnline` / `enterOnlineSelect` / `startOnlineMatch` / `setupOnlinePanel` + 相关模块级状态（`lobbyMode`/`settingsReturnTo` 等）

### 2. `src/ui/settings.ts`（设置 + 主题 + 更新日志，~350 行）
`applyPaletteSelection` / `refreshThemeSelection` / `buildThemePicker` / `readUiVersion` / `applyUiVersion` / `anchorOldMatchPanel` / `initOldMatchPanelAnchor` / `setupSettings` / `renderChangelog` / `renderChangelogBody` / `applyQualityUi` / `applyQualityLive`

### 3. `src/ui/result.ts`（结算 + 终结演出，~320 行）
`playResultAnim` / `animateScoreText` / `pulseScoreEl` / `animateNum` / `render1v1Vs` / `render1v1Hero` / `render2v2Heroes` / `playFinisher`(导出保持) / `finisherTick` / `finisherCamera` / `playFinisherAtk` / `startFinisherFly` / `hideFinisherFly` / `showResult2v2`(导出保持) / `FinisherState` 接口

### 4. `src/ui/training.ts`（训练营，~150 行）
`setupTrainingCamp` + `pendingTraining` / `activeTrainingCamp` 状态

### 5. 留在 main.ts（装配 glue + 对局流程，目标 ≤1000 行）
`main()` / `startMatch` / `startMatch2v2` / `cleanupMatch` / `createMatchScene` / `createPopupSystem` / `createToastSystem` / `createHintTip` / `syncPickupLayer` / `createHeroStatus` / `build2v2Hud`(导出保持) / `initWatermark` / `detectDevice` / `finishLoading` / `applyFontSelection` / `applyGlassSelection` / `uiFontFamily` / `enterFullscreen` / `toast` / `createLayoutEditor`

## 三、实施要求

1. **纯搬移优先**：函数原样移动，仅补 import/export。**禁止顺手重构逻辑**（行为变化留到后续工单）
2. 跨模块共享状态：抽到新模块 `export` 或经参数传递（如 `finisher` 状态进 `src/ui/result.ts` 内部，暴露 `getFinisher()`/`setFinisher()` 或让 `playFinisher`/`finisherTick` 自管理——**保持对外接口不变**）
3. `main()` 装配顺序不变；`setupLobby`/`setupSettings` 等在 `main` 里按原顺序调用
4. 每个文件顶部注明归属（`// AI-1 独占 (ADR-0006)`），更新 `docs/adr/0006` 文件所有权表补充新文件
5. 拆分完成后 `main.ts` 行数报告（前后对比写进交接工单）

## 四、验收标准（全部通过才交回）

1. `npx tsc --noEmit` 零错误；`npm run build` 通过
2. **行为零变化**（CDP 全流程）：大厅 → 切换模式（solo/multi）→ 训练营浮层（打开/关闭）→ 选人 → 选图 → 对局 → 3:0 结算（终结演出 + 训练统计）→ 再来一局 → 返回大厅 → 设置面板（主题/UI版本/难度切换）→ 更新日志——全部与拆分前一致，零 console 异常
3. 回归工具全绿：`tools/verify-win.ts`（3 杀获胜）、`tools/verify-respawn.ts`（复活）、`game-封存/tools/verify-g60-solo.mjs`（单机 e2e）、`verify-g60-ws.mjs` / `verify-g60-ws2v2.mjs`（在线 1v1/2v2）
4. `main.ts` ≤1000 行（报告前后行数）
5. git diff 只含搬移（可用 `git diff -w` 目检，无逻辑改动痕迹）

## 五、验证证据（完成后填入）

- [ ] tsc / build 通过
- [ ] CDP 全流程 + 零 console 异常
- [ ] verify-win / verify-respawn / verify-g60-solo / ws / ws2v2 全绿
- [ ] main.ts 行数：2788 → ____ 行
- [ ] 归属注释 + ADR-0006 所有权表已更新

## 六、交接

实装 + 验证通过后派交接工单给集成者（参照既有格式），集成者统一发布（版本升号 + 三件套 + 冒烟 + commit）。**AI-1 不碰** `deploy-server.*` / `build-apk.bat` / 版本号。
