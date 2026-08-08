# 掠锋（原「一决钧浩」）

Web H5 2D MOBA 双人竞技游戏：以真人照片为英雄形象，先击杀对方 3 次获胜。支持**单机人机（AI 对决）**与**真人在线对战**（快速匹配 / 房间对战 / 挑战邀请）。手机横屏全屏运行，可打包 Android APK。

> 当前版本：见 `src/config/changelog.ts` 的 `CURRENT_VERSION`；本文件是根目录「目录地图」，改结构前先读这里。

---

## 目录结构（一级目录）

| 目录 / 文件 | 用途 | 维护方（域） | 说明 |
|---|---|---|---|
| `src/` | 客户端源码（入口 `src/main.ts`） | 集成者 + 各域 | `core/` 共享模拟核心（AI-3），`engine/` 渲染（AI-1 系），`ui/` 界面（AI-1/AI-4 系），`net/` 网络协议，`config/` 英雄与版本 |
| `server/` | 在线对战服务器（权威模拟 + 匹配 + WebSocket 网关） | AI-3 | 独立 npm 包，入口 `server/src/index.ts`；共享 `src/core` 逻辑 |
| `public/` | 静态资源，游戏运行时实际加载 | — | `assets/heroes`（英雄立绘/头像）、`assets/intro`（开场素材）、`assets/map-preview` |
| `assets/` | 素材源（英雄照片处理产物等） | AI-1 | `heroes/` 由 `tools/process-heroes.cjs` 生成，处理后需同步复制到 `public/assets/heroes/` |
| `android/` | Android APK 工程（Capacitor） | 集成者 | 桌面应用名「掠锋」；webDir 指向 `dist` |
| `docs/` | 架构文档（ADR / 决策 / 交接 / 工单） | 全部 | 各域工单与决策记录放这里 |
| `tools/` | Node 工具脚本（英雄素材处理/分析） | AI-1 | `process-heroes.cjs` 处理真人照片抠图 |
| `脚本/` | 构建 / 部署 / APK 一键脚本 | 集成者 | 见下「常用脚本」 |
| `素材/` | 原始素材（英雄原图 / 工作室 Logo） | AI-1 | `英雄原图/` 是抠图输入（纯净版照片），`logo/` 工作室 Logo |
| `归档/` | 历史 / 参考 / 已实装功能的工作副本 | — | 只读存档，不再改动（技能图标设计稿、旧名图标、intro-copy 副本等） |
| `design-system/` | UI 设计系统文档 | AI-1 | 品牌 / 组件 / 设计决策 |
| `.trae/` | Trae 内部文档 | — | 不参与构建 |

## 根目录关键文件

| 文件 | 用途 |
|---|---|
| `index.html` | 游戏入口页（含全部 UI 的 DOM + 内联样式） |
| `src/main.ts` | 客户端入口：引擎初始化、大厅、对局流程、在线接线 |
| `capacitor.config.ts` | Capacitor/APK 配置（appId / appName / webDir） |
| `package.json` | 客户端依赖与构建脚本（`npm run build` = tsc + vite） |
| `vite.config.ts` | Vite 配置 + 路径别名（`@core`/`@engine`/`@config`/`@net`/`@ui`） |
| `tsconfig.json` | 客户端 TS 配置 |
| `CONTEXT.md` | 项目术语表与顶层约定（各域 AI 开工前必读） |
| `map-preview.html` | 地图预览开发工具页（vite dev 下打开，配合 `src/mapPreview.ts`） |

## 常用脚本（`脚本/` 目录）

| 脚本 | 作用 |
|---|---|
| `build-apk.bat` | 一键：构建 dist → 同步 android assets → Gradle → 归档 APK 到 `apk/` |
| `deploy-server.bat` / `deploy-server.ps1` | 部署到公网 `124.221.0.97:5555`（上传 + 重启 + 验证） |
| `restart-g60.ps1` | **测试服 5560 重启/守护**（schtasks 调用，独立于 SSH 会话；杀 5560 残留 → 直接 node 起 tsx → 验证监听） |
| `build-deploy.bat` | 生成本地 `deploy/` 部署包 |
| `build-palettes.bat` / `.ps1` | 构建 A/B/C 三套配色 APK（视觉对比用） |
| `setup-ssh.bat` | 一次性配置服务器免密 SSH |

> 发布流程（三件套）：`npm run build` → `deploy-server.bat` → `build-apk.bat` → 更新 changelog → git commit。

## 与旧结构对照（2026-08-06 整理）

| 旧位置 | 新位置 |
|---|---|
| 根目录 `skill-icons-design*.html`（3 个） | `归档/` |
| 根目录 `valorant-ui-demo.html` | `归档/` |
| 根目录 `yijue-junhao-game-icon/`（旧名图标设计） | `归档/` |
| 根目录 `intro-copy/`（开场副本，功能已实装 `src/ui/intro.ts`） | `归档/` |
| 根目录散落照片（张轩浩/武小钧/胡宇帆 原图与纯净版） | `素材/英雄原图/` |
| 根目录 `logo/`（工作室 Logo） | `素材/logo/` |
| 根目录 7 个 `.bat`/`.ps1` 脚本 | `脚本/` |
| 根目录 `_verify-anim.cjs`（临时验证脚本） | 已删除 |

> 注意：`deploy/`、`dist/`、`apk/`、`node_modules/`、`build/` 为构建/部署产物，已在 `.gitignore`，不出现在目录地图中。
