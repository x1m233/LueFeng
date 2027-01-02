<div align="center">

<img src="docs/assets/banner.jpg" alt="掠锋 LUE FENG" width="100%" />

# 掠锋 · LUE FENG

**浏览器里打的 2D MOBA —— 1v1 / 2v2，服务端权威模拟，打开网页就能开团。**

<img src="https://img.shields.io/badge/版本-1.4.0--beta-c8102e?style=flat-square" alt="version" />
<img src="https://img.shields.io/badge/客户端-TypeScript%20%2B%20PixiJS%208-3178c6?style=flat-square" alt="client" />
<img src="https://img.shields.io/badge/服务端-Node%20%2B%20WebSocket%20%2B%20SQLite-3c873a?style=flat-square" alt="server" />
<img src="https://img.shields.io/badge/对战-1v1%20%2F%202v2-1f1f1f?style=flat-square" alt="mode" />
<img src="https://img.shields.io/badge/英雄-5%20位-d97706?style=flat-square" alt="heroes" />
<img src="https://img.shields.io/badge/战场-4%20张-6b7280?style=flat-square" alt="maps" />

[在线试玩](http://124.221.0.97:5555/) · [管理后台](http://124.221.0.97:5566/) · [交付工单](docs/交付工单-赛季结算修复-20261129.md)

</div>

---

## 这是什么

掠锋是一款跑在浏览器里的 2D 即时对战 MOBA。没有下载、没有安装，进网页 → 登录 → 选英雄 → 开局。战斗结算、匹配、段位、赛季全部由服务端权威模拟决定，客户端只负责输入与渲染，改本地内存不会改战绩。

- **1v1 单挑 / 2v2 组队**，房间与匹配双入口，另有局域网直连与训练营单机模式
- **5 位英雄**，每人 2 主动 + 1 终极 + 1 被动，定位覆盖爆发、持续、射手、刺客、幻术
- **4 张战场**，含三时代交错的「时光裂隙」与上下峡谷结构的「断崖峡谷」
- **完整长线系统**：账号体系、ELO 天梯与段位、30 天赛季与季末结算奖励、好友与在线状态、全网排行榜、战绩与成就墙、金币钻石与英雄收集

<table>
<tr>
<td width="50%"><img src="docs/assets/shot-personal-center.png" alt="个人中心" /></td>
<td width="50%"><img src="docs/assets/shot-leaderboard.png" alt="排行榜" /></td>
</tr>
<tr>
<td><em>个人中心 · 段位 / 胜率 / 场均击杀 / 近 20 场走势</em></td>
<td><em>排行榜 · 全网天梯 + 当前赛季标注</em></td>
</tr>
<tr>
<td><img src="docs/assets/shot-result.png" alt="2v2 结算" /></td>
<td><img src="docs/assets/shot-record.png" alt="战绩" /></td>
</tr>
<tr>
<td><em>对局结算 · 胜负 / 击杀 / 金币钻石掉落</em></td>
<td><em>战绩 · 比赛记录与上季结算结果</em></td>
</tr>
</table>

<img src="docs/assets/shot-map.png" alt="时光裂隙地图" width="100%" />

<p align="center"><em>时光裂隙 Epoch Rift · 三时代交错战场，固定血包点位</em></p>

## 英雄

| 英雄 | 称号 | 定位 | 核心机制 |
|---|---|---|---|
| 武小钧 | 嗜血狂戈 | 爆发 | 血量越低攻击力越高，烈焰灼烧减速 |
| 张轩浩 | 磐石之盾 | 持续 | 护盾与持续回血，受击减少冷却 |
| 胡宇帆 | 追猎之瞳 | 射手 | 击退打断突进，攻速移速爆发 |
| 王浩哲 | 绝命猎手 | 刺客 | 四段穿插，低血斩杀 |
| 刘泽中 | 魅影幻术 | 幻术 | 分身召唤与魅惑控制，克制爆发 |

免费英雄 2 位，其余用金币解锁（2000 / 2500 / 3000）。

## 技术架构

```mermaid
flowchart LR
    subgraph C["客户端 · src/"]
        UI["ui/ 界面与 HUD"]
        EN["engine/ PixiJS 渲染"]
        CO["core/ 本地模拟 · 预测"]
        NE["net/ 协议 · WS · P2P"]
    end
    subgraph S["服务端 · server/src/"]
        GW["gateway 网关"]
        MM["matchmaking 匹配"]
        RM["room 房间"]
        SI["sim 权威模拟"]
        AU["auth 账号 · scrypt"]
        DB[("db · SQLite v14")]
        SEA["season 赛季结算"]
    end
    NE -->|"协议 v2 · permessage-deflate"| GW
    GW --> MM --> RM --> SI
    RM --> DB
    SI --> SEA --> DB
    CO -.->|"快照插值 / 客户端预测"| EN
```

| 层 | 技术 | 说明 |
|---|---|---|
| 渲染 | PixiJS 8 | WebGL2 管线，分块打包，移动端首屏体积敏感 |
| 客户端 | TypeScript + Vite 6 | `src/{core,engine,net,ui,config}` 五域分离 |
| 服务端 | Node + tsx + `ws` | 权威模拟、房间、匹配、网关一体 |
| 存储 | better-sqlite3 | 账号 / 好友 / 战绩 / 资产 / 评分，schema 已到 v14 |
| 账号 | scrypt + token | 零明文口令，30 天 TTL 滑动续期，限流与会话踢出 |
| 移动端 | Capacitor 8 | 可打包为 Android WebView 壳 |
| 音效 | Tone.js + 素材 | 双风格引擎，12 技能专属音效 |

## 目录结构

```
game-latest/
├── src/                 客户端
│   ├── core/            对局核心：英雄、技能、拾取、召唤物、Match1v1（单机/联机 1v1 共享编排）、TeamSim 2v2、TSMatch 单机适配层
│   ├── engine/          渲染层：地图、英雄、特效、输入、音效、画质分档
│   ├── net/             协议 v2、WS 客户端、P2P 主机/加入、断线补报
│   ├── ui/              44 个界面模块：大厅、选人、HUD、结算、个人中心…
│   └── config/          英雄数值、地图定义、版本更新日志
├── server/src/          服务端
│   ├── index.ts         启动引导：DB/鉴权/匹配池初始化 + 定时清理 + 装配 HTTP/WS
│   ├── api.ts           8 个 HTTP handler（头像/个人中心/他人主页/排行榜/好友/P2P/人机上报/商城）
│   ├── static.ts        dist 静态托管（gzip 缓存 / immutable / avatars）
│   ├── gateway.ts / room.ts / sim.ts / matchmaking.ts   WS 网关、房间、权威模拟、匹配
│   ├── db.ts            账号、资产、战绩、评分、赛季（迁移 v14）
│   ├── season.ts        赛季周期、段位重置、奖励、结算计划
│   ├── seasonSettle.ts  赛季惰性结算（单事务：重置+清星+记录+发奖）
│   ├── auth.ts / p2pRelay.ts
│   └── admin/           管理后台（独立端口 5566）
├── public/              静态资源：立绘、地图、段位徽章、音效
├── android-shell/       Android APK 轻量 WebView 壳（源码 + build.ps1 一键打包脚本）
├── tools/               构建版本号、素材处理、schema 只读审计与确定性冒烟脚本
└── docs/                交付工单与文档
```

## 本地跑起来

```bash
# 客户端（Vite，默认 5173）
npm install
npm run dev

# 服务端（另一个终端）
cd server
npm install
npm run dev          # tsx watch，游戏 5555 / 后台 5566
```

构建产物：

```bash
npm run build        # tsc + vite build + 写入 version.json
```

## 测试

仓库根目录（或用 `cd server && npm test`）一条命令跑全部单元/特征测试：

```bash
npm test          # 10 个套件：赛季结算 / 迁移 / Hero / 技能 / 地图 / TeamSim 2v2 / MatchSim↔TSMatch 对照 / HTTP 层 / WS 鉴权 / WS 房间匹配对局
npm run test:all  # 再加上 tools 里 4 个确定性冒烟脚本
```

CI：`.github/workflows/ci.yml` 在 push / PR 到 `main` 时用 Node 22 跑 `npm test` + `test:tools`（ubuntu-latest，依赖 `server/package-lock.json`）。

| 套件 | 位置 | 覆盖 |
|---|---|---|
| test-season | `server/test-season.ts` | 赛季结算 42 项（含事务中途失败整体回滚） |
| test-migrate | `server/test-migrate.ts` | 结构化迁移、失败即抛、零 DDL、schema 断言 |
| test-hero | `server/test-hero.ts` | Hero 属性/移动/普攻/护盾/受伤/治疗/复活/被动 |
| test-skills | `server/test-skills.ts` | 五英雄技能数值、冷却、充能、召唤物 |
| test-maps | `server/test-maps.ts` | 四张图、环形边界、掩体推出/LOS、血包刷新 |
| test-teamsim | `server/test-teamsim.ts` | 2v2 槽位、入场冻结、切换、超时判胜、快照 |
| test-parity | `server/test-parity.ts` | 1v1 编排对照：MatchSim(联机)/TSMatch(单机) 共用 `src/core/Match1v1`，逐帧对照 + 6 条策略差异清单 `DIFFS` + 统一回归 |
| test-http | `server/test-http.ts` | 真实 http.Server+临时库：8 个 API handler 全链路 + 鉴权错误码 + 静态/gzip/穿越/503 |
| test-ws-auth | `server/test-ws-auth.ts` | 进程内真实 WS 网关+临时库：注册校验/重名/token 重连/登录统一报错/踢旧会话(1001)/昵称截断与持久/join 改名/畸形消息/限流/密码零明文/重启后 token 有效 |
| test-ws-room | `server/test-ws-room.ts` | 进程内真实 WS 网关+临时库（matchmaking/room，此前零覆盖）：1v1 建房→开局→state 快照视角、掉线判负→match_end→战绩/ELO/金币落库、2v2 等待/离开/空槽回填、快速匹配 1v1 与 2v2（取消队列/自动配对/me 视角/红队掉线）、错误码 |

约定：

- `knownGap` 标记的用例是**已知缺陷**（断言按“正确行为”写，当前故意红并计入已知），修好后会变成 XPASS 提示转正。
- `test-parity.ts` 里的 `DIFFS` 是 1v1 两端**全部允许的策略差异**（入场冻结、顿帧、血包事件风格、红方 AI、木桩复位、训练营语义共 6 条）。编排本身只有一份（`src/core/Match1v1.ts`）：`MatchSim` 与 `TSMatch` 只是注入策略的薄适配层；清单外任何一帧不一致都会红；若要新增差异必须同步写进 `DIFFS`。
- `tools/verify-*.ts`（respawn / win / summon-hitstop / lzz-s2）是早期端到端冒烟，已挂到 `npm run test:tools`。
- `tools/audit-schema.mjs`（线上库只读审计）、素材处理脚本、CDP 对齐脚本（`verify-finisher-fly-align.mjs`）与旧 `verify-liuzezhong.ts` 属手动工具，不在 CI 入口内。
- v1.0/v1.1 遗留的 `tools/verify-auth.mjs`、`verify-admin.mjs`、`verify-profile-tab.mjs` 已移除（断言基于已取消的游客自动建号语义，且强依赖本机 Chrome）；WS 鉴权链路由 `server/test-ws-auth.ts` 接替。

## 部署

线上为 Windows + 单守护进程 + schtasks 的 Node 进程，客户端走静态目录：

1. `npm run build` 产出 `dist/`（含 `version.json`，客户端据此比对版本）
2. 上传 `dist` → 游戏根目录，`server/src` 与 `src/core` → 服务端对应目录（服务端直接 import 共享 core）
3. 重启 `schtasks /run /tn g60restart`（重启脚本 v2：只杀 5555 监听进程、由唯一守护循环 3s 重拉；`g60check` 每 5 分钟只查不杀），管理后台由 `admin5566` 拉起；运维脚本副本见 `ops/`
4. 启动时自动执行 DB 迁移（当前 `schema_version=39`）

`tools/ssh-upload/` 提供带完整性校验的上传脚本，scp 失败即中止。

## Android APK

仓库自带轻量 WebView 壳，不依赖 Capacitor CLI / Gradle。工具链与打包细节见 [`android-shell/README.md`](android-shell/README.md)。

```powershell
# 用现有 dist/ 打包 → apk/luefeng-v{版本}-{日期}.apk (+ .sha256)
pwsh -File android-shell/build.ps1

# 先重新构建 Web 再打包；同版本重打包需增大 versionCode 才能覆盖安装
pwsh -File android-shell/build.ps1 -BuildWeb -VersionCode 10344 -OutFile apk/luefeng-v1.3.43-20261229-r2.apk
```

脚本自动完成 `aapt2 → javac → d8 → 打包 assets/classes.dex → zipalign → apksigner 签名 → 校验 → SHA-256`；APK 内页面通过 JS bridge 代理 `/api/*` 到正式服 `http://124.221.0.97:5555`。

## 版本

当前 **1.4.0-beta**。完整玩家向更新记录见 [`src/config/changelog.ts`](src/config/changelog.ts)（230+ 条，从 v0.1.0 起）。

最近几次：

| 版本 | 内容 |
|---|---|
| 1.4.0-beta | 混搭版界面：大厅 / 选人 / 加载与竖屏引导换新，HUD、结算、暂停设置沿用 1.3 原版 |
| 1.3.43 | 个人中心手机横屏适配：修复内容错位与底部卡片被压扁重叠，短高横屏下紧凑化一屏显示 |
| 1.3.42 | 对局流畅度修复：去掉 Pixi `maxFPS=60` 硬锁（90/120/144Hz 高刷屏不再 11/22ms 交替掉帧），渲染层动画改按真实帧间隔推进，血条/护盾/粒子/比分文字加脏检查 |
| 1.3.41 | 界面统一（`src/ui/unify.css`）：个人中心/商城/好友/设置同款外壳、侧栏、卡片、货币图标；商城重构为左分类 + 余额 + 英雄卡网格 |
| 1.3.40 | 单机/联机 1v1 编排统一到 `Match1v1`；被动/技能/掩体/断崖峡谷 6 条缺陷修复（1.3.39 一并生效） |
| 1.3.39 | 英雄被动与战场判定修复（不屈/噬血/破军斩斩杀/敌方幻心/2v2 掩体/联机断崖峡谷） |
| 1.3.38 | 赛季结算正式生效：段位重置、钻石奖励、个人中心上季结果 |
| 1.3.37 | 登录令牌兼容修复 |
| 1.3.36 | 商城界面风格统一 |
| 1.3.10 | 音乐风格二档、五英雄阵列开场动画 |

## 说明

- 本项目为个人独立开发，英雄命名取自现实同侪，与商业产品无关
- 仓库不含构建产物、依赖目录与线上数据库（`dist/`、`node_modules/`、`server/data/` 已忽略）
- 历史开发线（v0.73.1 → v1.3.10，156 次提交）保留在 `legacy-1.3.10` 分支

