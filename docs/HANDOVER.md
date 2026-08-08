# 一决钧浩 — 项目交接文档（HANDOVER）

> 交接时间：2026-08-06 ｜ 当前版本：**v0.57.6** ｜ 交接人：原主会话
> 本文档**自包含**，接手 AI 无需依赖原对话历史。可分域拆开使用（见 §9）。
> 开工前必读：[developer-conventions.md](developer-conventions.md)（作者偏好+硬性约定）、[ADR-0006](adr/0006-parallel-domain-architecture.md)（分域架构）。

---

## 1. 项目是什么

Web H5 2D MOBA 双人竞技游戏「一决钧浩」：以两名朋友（**武小钧**、**张轩浩**）的真人照片为英雄形象，2 名英雄互相对决，先击杀对方 3 次获胜。支持**单机人机（AI 对决）**与**真人在线对战**（快速匹配 / 房间对战 / 挑战邀请）。手机横屏全屏运行，可打包 Android APK。

游戏第一铁律：**手感大于天**（输入响应 < 1 帧、帧率稳定优先于画质、打击反馈要爽）。

## 2. 当前功能清单（v0.57.6）

- 片头动画：入口全屏 → BGM（17 段流式）→ 电影感黑场 → 双英雄浮现 → 点击开始（已拆独立模块）
- 大厅：AI 对决 / 真人在线双模式卡 + PLAY；主题切换（电竞蓝/无畏红）；改名；版本/地图展示
- 选人界面：左侧英雄列表 + 中立绘 + **4 技能按钮**（点击弹详情弹窗，小屏横屏适配方案）+ 属性条 + 确认出战
- 选地图：标准竞技场 / 环形竞技场（环形跑道+中央岛+超级血包），选择持久化
- 在线大厅工作台：左侧常驻玩家列表 + 右侧模式卡（快速匹配/房间对战）+ PLAY（v0.57.3 重构，内嵌无跳转）
- 对局：双摇杆操作、2 小技能+1 大招+被动、打击反馈（飘字/白闪/震动/顿帧/音效）、血包拾取、HUD（环形+数字双显）
- 设置：画质分档（低/中/高）、音量、按键布局编辑（自绘工具条）、主题、开场标题位置
- 结算：胜负判定、再来一局/返回大厅

## 3. 技术栈

| 层 | 选型 |
|----|------|
| 构建 | Vite 6（build.target es2020，`base: './'`，emptyOutDir，pixi 独立 chunk）+ TypeScript 5.7 |
| 渲染 | PixiJS 8.6.6（2D 游戏画布）+ DOM（所有界面/大厅/弹窗） |
| 网络 | 自研 Node ws 服务器（端口 5555，tsx 运行），协议见 `src/net/protocol.ts` |
| 打包 | Capacitor 8（Android WebView 必须 `http://localhost` 加载才能用 ws） |
| 图片 | sharp + 自研 tools/ 处理链（裁剪/抠图/亮度分析） |

路径别名（vite.config.ts + tsconfig.json 同步）：`@core` `@engine` `@config` `@net` `@ui`。

## 4. 目录结构与文件所有权（分域并行）

```
d:\game
├─ index.html             # 全部 DOM + CSS（含大厅/选人/选地图/在线工作台/设置/弹窗） — 集成者
├─ src/
│  ├─ main.ts             # 集成装配层：游戏启动/网络/在线 UI/回调接线         — 集成者
│  ├─ ui/                 # ★ AI-1 美术/UI 域（独占）
│  │  ├─ heroSelect.ts    #   选人界面（技能按钮+弹窗）
│  │  ├─ mapSelect.ts     #   选地图界面（getSelectedMapId() 状态）
│  │  ├─ intro.ts/.css    #   片头动画 — 注意：intro 属 AI-4 域
│  │  ├─ theme/  components/
│  ├─ core/               # ★ AI-3 玩法/平衡域（独占，客户端+服务器共享模拟核心，唯一写权）
│  │  ├─ Hero.ts Skills.ts Match.ts AI.ts GameState.ts Pickups.ts types.ts
│  │  └─ MapDef.ts        # 注：地图定义文件，AI-2 与 AI-3 交界，改动需协商
│  ├─ engine/             # 渲染器：HeroRenderer/MapRenderer/EffectRenderer/Camera/HudButtons
│  │  └─ MapRenderer.ts   #   → AI-2 地图域；其余 → AI-1 UI 域
│  ├─ config/
│  │  ├─ heroes.ts        # ★ AI-3 英雄数值（独占）
│  │  └─ changelog.ts     # 版本号+更新日志 — 集成者
│  ├─ net/  server/       # 网络客户端 + Node 服务器 — 集成者（sim.ts → AI-3）
│  └─ engine/OnlineMatch.ts QualityTier.ts Input.ts GameApp.ts SoundManager.ts — 集成者/共享
├─ assets/                # 英雄源素材（AI-1）
├─ public/assets/         # 产物资源：intro/bgm 17段+立绘、heroes（AI-1/AI-4）
├─ tools/                 # 图片处理链（AI-1）
├─ docs/                  # 文档（ADR-0006 分域）
├─ android/               # Capacitor Android 工程（打包用，勿手改）
├─ apk/                   # APK 归档目录
├─ deploy/                # 部署暂存目录（deploy-server.bat 自动同步，勿手改）
```

**文件所有权表**（完整版见 ADR-0006）：

| 域 | 独占 | 红线（只读） |
|----|------|-------------|
| AI-1 美术/UI | `src/ui/**`（intro 除外）、HudButtons、EffectRenderer、assets/heroes、tools/、docs/ui-* | core/**、heroes.ts、intro、网络/服务器 |
| AI-2 地图 | `src/core/MapDef.ts`、`src/core/Pickups.ts`、`src/engine/MapRenderer.ts`、`src/mapPreview.ts`、`map-preview.html`、docs/map-* | 英雄数值、UI、intro |
| AI-3 玩法/平衡 | `src/config/heroes.ts`、core/Hero\|Skills\|Match\|AI\|GameState\|types、docs/decisions/** | UI、地图渲染、intro、服务器实现 |
| AI-4 开场动画 | `src/ui/intro.ts`、`intro.css`、`public/assets/intro/**`、intro-copy/** | 其余全部 |
| AI-5 在线/服务器工程 | `server/src/**`（index/gateway/room/matchmaking/sim）、`src/net/**`（client/protocol） | UI、地图、英雄数值、intro |
| 集成者 | index.html、main.ts、changelog.ts、docs/adr/**、deploy-server.ps1、build-apk.bat、android/gradle.properties | 各域独占文件只读 |

## 5. 构建 / 运行 / 发布命令（Windows）

```powershell
# 本地构建（tsc + vite）
npm run build                          # 产物 dist/

# 本地开发
npm run dev                            # http://localhost:5173

# 服务器（本地联调用）
cd server && npm install && npx tsx src/index.ts     # ws://localhost:5555
# 或根目录有 start-server.bat（服务器目录内）

# 一键部署到线上服务器 124.221.0.97（SSH 已配置）
.\deploy-server.bat                    # 入口，内部调用 deploy-server.ps1（PowerShell 版，中文路径安全）
                                       # 流程：同步 dist+src → 远程装依赖 → 重启 → 确认 5555 LISTENING

# 构建并归档 APK
.\build-apk.bat                        # vite build + robocopy dist→android assets + gradle + 归档到 apk/

# 多主题三包 APK（Palette a/b/c）
.\build-palettes.bat                   # 见 .trae/documents/3-palette-apk-build-plan.md
```

**发布铁律（每次代码改动）**：① `src/config/changelog.ts` 升 CURRENT_VERSION + 写条目 → ② `deploy-server.bat` → ③ `build-apk.bat`（归档 `junhao-v{version}-{date}-debug.apk`）。

## 6. 验证方法（重要：诊断反馈循环）

历史 bug（在线大厅乱套、选人小屏溢出）都用 **CDP headless Chrome 脚本** 复现+回归，模式如下（脚本用完即删，可重建）：

- 双端：两个 Chrome 实例（端口 9231/9232）+ WebSocket CDP，走完整在线链路断言
- 布局量测：`Emulation.setDeviceMetricsOverride` 设多档视口（812×375 / 640×360 / 568×320 / 960×540 / 1280×800），`getBoundingClientRect` 断言所有元素在视口内
- **关键坑**：CDP `setEmulatedMedia` 无法触发 `pointer: coarse` → 必须**注入法**：遍历 `document.styleSheets` 抽取 `mediaText.includes('orientation: landscape')` 的媒体块动态注入 `<style>`（**只匹配 landscape，否则竖屏块污染布局**）
- 断言要素：片头注入显示 → 大厅 → 选人（4 技能按钮）→ 弹窗在视口内 → 选地图 → 开局画布 → 无 `Runtime.exceptionThrown`

## 7. 服务器要点（集成者/AI-3 注意）

- `server/src/`：`index.ts`（入口）、`gateway.ts`（WS 连接/消息路由）、`matchmaking.ts`（快速匹配）、`room.ts`（房间对战）、`sim.ts`（服务器端模拟，与客户端 core 共用同一套逻辑）
- 自动清理：挑战 60s / 房间 120s / 队列 120s，每 30s 扫描
- 暂停对局必须发**零输入包**让服务器端英雄停止
- 发 `rematch` 前必须先确认 WS 已重连
- 英雄状态空安全（死亡后不访问 `_burn.remaining` 等）
- 胜利判定先到先得，防平局覆盖
- 部署目标：Windows 服务器，路径 `C:\wwwroot\junhaoPK.com\server`，用户 Administrator；SSH 后台启动用 schtasks（`Start-Process -WindowStyle Hidden` 在 SSH 下不可靠）

## 8. 现状与遗留（诚实盘点）

**版本历史**：0.57.3 硬边竞技语言+在线工作台 → 0.57.4 字体回退 system-ui → 0.57.5 选人小屏适配（技能按钮+弹窗+矮屏分档）→ 0.57.6 架构拆分（intro/选人/选地图独立模块）→ 0.57.7 依赖清理（移除 @fontsource 三包）+ 发布链路修复。

**⚠ 接手第一步**：git 有约 66 行改动**未提交**（v0.57.x 全部工作），最近提交是 `7d9c6e9`。先 `git add` 相关文件建立新基线，再继续开发。

**遗留事项（按优先级）**：
1. ~~在线模式 UI（`setupOnlineUi` 及房间/匹配渲染）仍在 main.ts~~ —— 已在 v0.57.8 拆到 `src/ui/online.ts`（集成者域，`initOnlineUi(deps)` 回调式接入）
2. 小屏横屏分档（max-height 400/340 模式）只在选人界面体系化 —— v0.57.8 已将主大厅/在线大厅纳入横屏压扁档（index.html media 块），设置内容区 margin 已同步；其余界面若复现溢出需继续复用 v0.57.5 模式
3. 英雄池仅 2 名，克制设计（Counter）文档中要求 grilling 工单细化；新英雄素材须符合 ADR-0003（真人照片/圆脸/无水印）
4. ~~`package.json` 残留 `@fontsource/*` 三个依赖~~ —— 已在 v0.57.7 移除
5. 地图：环形竞技场已实施；`docs/map-plan-a-ring-arena.md`、`docs/wayfinder/phase1-map.md` 有后续规划；装备系统/排行榜属 Phase 2/3 未做
6. `design-system/junhao-pk/`（MASTER.md 等）为早期设计系统文档树，与 `docs/ui-design-system.md` 并存，改动 UI 前先对齐

**v0.57.7 发布链路修复（重要）**：
- `D:\game` 是停留在旧基线的**独立副本**，不可用于构建/部署；实际工作目录为 `E:\真正的项目\game`
- 部署入口 `deploy-server.bat` 改为调用 `deploy-server.ps1`（PowerShell 版）：旧 .bat 内嵌 GBK 中文路径在 cmd 下会解码成乱码导致 scp 上传失败（曾把远程 dist/src 清空），现脚本以 Unicode 原生处理中文路径，全流程已验证
- APK 构建：项目路径含中文，需在 `android/gradle.properties` 保留 `android.overridePathCheck=true`（AGP 默认拒绝非 ASCII 路径）
- 部署验证：`ssh Administrator@124.221.0.97 "C:\wwwroot\junhaoPK.com\server\remote-restart.bat"` 输出 `[OK] Server is running on port 5555!`

**根目录杂项**：`张轩浩.jpg`/`武小钧原版.jpg` 等源照片、`valorant-ui-demo.html`（早期视觉参考）、`_verify-anim.cjs`（临时脚本）、`yijue-junhao-game-icon/`（图标工程）——均可清理或归档，勿误删素材源文件。

## 9. 分域拆分使用方法

本文档 + `developer-conventions.md` + `ui-design-system.md`/`ui-glossary.md` 是各域共同参照。派工单时按域裁剪：

- **给 AI-1**：§4 UI 域文件 + §5 构建命令 + §6 验证 + developer-conventions §2/§4/§5/§6
- **给 AI-2**：MapDef/Pickups/MapRenderer + `docs/map-plan-a-ring-arena.md` + wayfinder 地图工单 + §6 布局量测
- **给 AI-3**：core/** + heroes.ts + server/sim.ts + ADR-0001（共享内核）+ developer-conventions §3/§9 对局细节
- **给 AI-4**：src/ui/intro.ts + intro.css + public/assets/intro/** + developer-conventions §6 片头流程
- **给集成者**：全文 + ADR-0006 + §5 发布流程 + §8 遗留事项

## 10. 文档索引

| 文档 | 内容 |
|------|------|
| [developer-conventions.md](developer-conventions.md) | 作者特殊习惯 + 硬性开发约定（必读） |
| [CONTEXT.md](../CONTEXT.md) | 领域语言术语表（英雄/对局/克制等，避免用词混乱） |
| docs/adr/0001-0006 | 架构决策（共享内核/画质分档/真人照片/Canvas 重做/硬边语言/分域并行） |
| [ui-design-system.md](ui-design-system.md) | 设计系统规范（Token/组件/动效） |
| [ui-glossary.md](ui-glossary.md) | UI 术语表（硬边竞技语言/模式卡/技能弹窗等） |
| [map-plan-a-ring-arena.md](map-plan-a-ring-arena.md) | 环形地图设计规划 |
| .trae/documents/3-palette-apk-build-plan.md | 三主题 APK 构建方案 |
