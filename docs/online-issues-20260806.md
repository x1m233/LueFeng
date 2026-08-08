# AI-5 在线/服务器域问题清单（2026-08-06）

> 版本锚点：v0.57.7 ｜ 作者：AI-5（在线/服务器工程域）
> 交付对象：集成者评审排期。本轮零代码改动，仅审计存档。
> 相关文档：[HANDOVER.md](HANDOVER.md)、[developer-conventions.md](developer-conventions.md)、[ADR-0001](adr/0001-authoritative-server-shared-core.md)

## 修复状态（集成者更新，v0.58.0）

- ✅ **A1**（challenge-cancelled fromId 语义）：已统一为「恒为发起方 id」；sweep 超时与 disconnect 目标断开分支修正
- ✅ **B1**（挑战取消/超时后发起方面板卡死）：已修复——`onChallengeCancelled` 增加发起方等待态重置（与 `onChallengeDeclined` 对称），reason=timeout 提示「挑战超时未接受」
- ✅ **B2**（房间超时后房主面板卡死）：已修复——`error` 新增 `code` 字段，`room-timeout` 触发工作台面板复位
- ✅ **同类**（匹配超时面板停留）：`queue-timeout` code 已落地，匹配面板复位
- 修复验证：双端 CDP 三场景（对方断开/挑战超时/房间超时）PASS，无 `Runtime.exceptionThrown`

## A. 协议层（`src/net/protocol.ts`，AI-5 域，改动必须两端同步）

| # | 问题 | 现状/影响 | 建议 | 优先级 |
|---|------|-----------|------|--------|
| A1 | `challenge-cancelled` 的 `fromId` 两端语义不一致 | `server/src/matchmaking.ts` sweep 超时扫描发 `fromId: targetId`；`disconnect()` 发 `fromId: p.id`（发起方）。客户端 `onChallengeCancelled()` 忽略该字段，无显性 bug，但语义脏，客户端无法区分"被对方取消/超时取消" | 统一为 `fromId = 发起方 id`，协议注释写明含义；客户端据此区分提示文案 | P1 |
| A2 | `queued`/`matched` 死协议面 | 服务器发送、客户端 switch 零分支消费（`src/main.ts` 分发器无对应 case），仅靠 `start` 紧随兜底 | 二选一：客户端消费 `matched`（提前展示对手英雄，为开局预载）或服务器停发，避免契约漂移 | P2 |
| A3 | `error` 无消息类型 | 匹配超时/房间超时/挑战失败/房间不存在/无法接受挑战全走 `error` toast，无法支撑"匹配失败回退 UI"（TODO #3） | 扩展为带 `code` 字段或新增 `queue-timeout` 等专用消息（与 AI-3/集成者对齐后落） | P1 |
| A4 | 无心跳/保活协议 | 服务器无 ping，客户端无 watchdog；移动网络切换时死连接占位，对局冻结无感知（见 B6/C1） | 服务器 ws 30s ping；客户端收包 watchdog（5s 无 snapshot 即提示），属协议+两端联动 | P0 |
| A5 | `input.seq` 无实际用途 | 服务器 `forwardInput` 忽略 seq，WS 本身保证有序 | 保留或移除，注释说明即可 | P3 |

## B. 服务器（`server/src/*`，AI-5 域）

| # | 问题 | 现状/影响 | 建议 | 优先级 |
|---|------|-----------|------|--------|
| B1 | 挑战超时/取消后，**发起方等待面板卡死** | 发起方处于槽位等待态时收到 `challenge-cancelled` → `src/ui/online.ts` `onChallengeCancelled()` 只 toast 不重置（`onChallengeDeclined` 有 `showRoomTeamHome()`，cancelled 没有）。根因在 UI（AI-1/集成者域），需服务器协议语义支撑（A1） | 上报集成者/AI-1：`onChallengeCancelled` 增加与 `onChallengeDeclined` 同款重置；服务器配合 A1 | P0 |
| B2 | 房间超时后**房主面板卡死** | `matchmaking.ts` sweep 只发 `error` toast，房主 UI 仍停在房间槽位 | 同 B1：需客户端重置 + 建议专门消息（复用 A3 code 机制） | P0 |
| B3 | 对局中断线**立即判负**，无重连宽限 | `server/src/room.ts` `disconnect()` 直接 `end`。TODO #1 核心，属玩法决策 | 与 AI-3/集成者对齐：是否给 10~15s 宽限（宽限内发零输入包挂机、对手见"对手网络中断"，超时判胜）；AI-5 域实现宽限状态机 | P0（需决策） |
| B4 | `enqueue` 非 idle 静默失败 | `matchmaking.ts` `enqueue()` return 无提示，用户点"开始匹配"无反应 | 失败时回 `error`（复用 A3） | P2 |
| B5 | `acceptChallenge` 只校验 from 不校验 target 状态 | target 若已非 idle（如重复操作）仍 `createMatch`，可能产生冲突对局 | 创建对局前对双方状态做最终校验 | P1 |
| B6 | 无服务器空闲超时/心跳 | 死连接（非正常 close）长期占 active/players，对局侧"对方未断线但无输入" | 与 A4 一体：ws ping + 客户端 watchdog；服务器对 `game` 态死连接超时判负 | P0 |
| B7 | `leave` 消息死代码面 | 客户端 `leave()` 从未被调用（退出走 `close()`），服务器有分支 | 确认后移除或改由 `leave` 走优雅退出（对局中离开=认输提示） | P3 |

## C. 客户端 NetClient（`src/net/client.ts`，AI-5 域）

| # | 问题 | 建议 | 优先级 |
|---|------|------|--------|
| C1 | 无自动重连 | 断线回大厅后可自动重连重进（新连接新 id，需确认玩家列表语义可接受）；与 B3 宽限配合时支持"对局中重连续战" | P0 |
| C2 | `send` 未连接时静默丢弃 | 连接刚断时发 `queue`/`challenge` 无声失败 → UI 卡匹配态无反馈。改：未连接时抛 toast 或入队待发 | P1 |
| C3 | `connect()` CONNECTING 竞态 | `connected` 为 false 时二次 `connect()` 会建第二个 socket 泄漏 | 增加 `connecting` 状态保护 | P2 |
| C4 | host 解析 `startsWith('ws')` | `http://...` 形式会被拼成 `ws://http://...` | 统一按协议前缀解析 | P3 |

## D. 跨域上报（非 AI-5 域，仅整理）

- **D1**：B1/B2 根因在 `src/ui/online.ts` `onChallengeCancelled`/房间超时处理（AI-1/集成者域）：cancelled 与 declined 处理不对称，缺等待面板重置。
- **D2**：匹配中 WS 断开，`hero-select` 遮罩遮挡下回大厅逻辑（`src/main.ts` `anyOnlineVisible` 判定）——集成者复核 hero-select 态断线路径。
- **D3**：暂停对局发零输入包（developer-conventions §9）由 OnlineMatch 负责（集成者/共享域），本次审计未见独立实现，建议集成者核实 `pauseInput` 是否真发零输入包。
- **D4**：任何协议改动后需集成者升 `src/config/changelog.ts` 版本 + 部署，本轮零改动故无需。

## E. 回归压测清单（实现 A~C 后执行，双端 CDP 模式）

1. 匹配 → 开局 → 断线 → 回大厅 → 重连 → 无 `Runtime.exceptionThrown`
2. 挑战 60s / 房间 120s / 队列 120s 超时：**双方**都能正确复位 UI 与提示
3. 建房后房主断线 → 房间即清 + 对手无残留状态
4. 端口占用（5555）错误提示（已实现，回归确认）
5. 移动网络切换模拟（杀 WS 不触发 close）→ 心跳检测 → 提示 → 回大厅

## 建议执行顺序

A1+B1/B2 修复（卡死问题，最小改动）→ A4+B6+C1（断线重连/心跳，需先与集成者定 B3 宽限决策）→ A3+B4 匹配体验 → A2/A5/B7/C3/C4 清理。
