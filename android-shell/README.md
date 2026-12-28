# android-shell — 掠锋 Android APK 外壳

轻量 WebView 壳（不依赖 Capacitor CLI / Gradle），把 `dist/` 静态资源和正式服 `http://124.221.0.97:5555` 打包成可安装的 Android APK。

## 结构

```
android-shell/
├── AndroidManifest.xml        包名 com.junhaopk.game / 横屏 sensorLandscape / minSdk 24 / targetSdk 34
├── res/                       图标、应用名、主题（values/styles.xml）
├── src/com/junhaopk/game/
│   ├── MainActivity.java      WebView 容器：本地资源拦截、/avatars/ 与 /api/ GET 转发、文件选择、沉浸式贴边全屏
│   └── AndroidApi.java        JS bridge：/api/* 的 GET/POST 代理到正式服（绕过服务端无 CORS 的限制）
└── build.ps1                  一键构建脚本
```

## 一键构建

环境要求：Node（`npm run build` 可用）、JDK 17、Android build-tools（`aapt2 / d8 / zipalign / apksigner`）、`android.jar`、debug keystore。

默认路径（与当前开发机一致）：

- JDK：`F:\AI\apk\jdk-17.0.21.1+2`
- build-tools：`F:\AI\apk\android-14`
- android.jar：`F:\AI\apk\android-34\android.jar`
- keystore：`%USERPROFILE%\.android\debug.keystore`（alias `androiddebugkey`，store/key 密码 `android`）

可用环境变量覆盖：`LUEFENG_JDK`、`LUEFENG_BUILD_TOOLS`、`LUEFENG_ANDROID_JAR`、`LUEFENG_KEYSTORE`、`LUEFENG_KEY_ALIAS`、`LUEFENG_KS_PASS`、`LUEFENG_KEY_PASS`。

```powershell
# 用现有 dist/ 直接打包
pwsh -File android-shell/build.ps1

# 先重新构建 Web（npm run build），再打包
pwsh -File android-shell/build.ps1 -BuildWeb

# 指定 versionCode / 输出文件名（覆盖升级时必须增大 versionCode）
pwsh -File android-shell/build.ps1 -VersionCode 10344 -OutFile apk/luefeng-v1.3.43-20261229-r2.apk
```

参数：

| 参数 | 说明 |
|---|---|
| `-BuildWeb` | 先执行根目录 `npm run build` 生成最新 `dist/`；不传时要求 `dist/index.html` 和 `dist/version.json` 已存在 |
| `-VersionName` | 默认取 `dist/version.json` 的 `version` |
| `-VersionCode` | 默认按 `x*10000 + y*100 + z` 从版本号计算（如 `1.3.43 → 10343`）；同版本重打包需手动加 1 |
| `-OutFile` | 输出路径，默认 `apk/luefeng-v{version}-{yyyyMMdd}.apk`；同目录会同时写出 `.sha256` 校验文件 |
| `-Keystore` | 覆盖 keystore 路径 |
| `-KeepWork` | 保留 `%TEMP%\luefeng-apk-build/` 中间产物用于排查（默认构建成功后清理） |

脚本流程：`（可选）npm run build → 复制 dist 到 assets/public 并注入 shim → aapt2 compile/link → javac → d8 → 手动写入正斜杠 assets + classes.dex → zipalign → apksigner 签名 → zipalign/apksigner/badging 校验 → 输出 SHA-256`。

> 注意：`aapt2` 在 Windows 上无法打开含中文的目录，因此编译中间产物统一放在 `%TEMP%\luefeng-apk-build`（ASCII 路径），最终 APK 再复制回仓库 `apk/`。

## 关键实现说明

- **shim 注入**：`build.ps1` 在 `assets/public/index.html` 的 `<head>` 后注入脚本：
  - 把 `window.Capacitor.isNativePlatform()` 置为 `true`，让 `heroes.ts` 切到 PNG 头像、`protocol.ts` 的 `serverUrl()` 走 `ws://124.221.0.97:5555/ws`；
  - 重写 `window.fetch`：同源 `/api/*` 请求交给 `AndroidApi.request(method, path, body, contentType)`，返回标准 `Response`。
- **为什么用 JS bridge 代理 `/api/*`**：服务端未返回 CORS 头，APK 页面源为 `http://localhost`，直接 `fetch` 会被 WebView 拦截；因此 POST 也统一走 `AndroidApi` 的 `HttpURLConnection`。
- **为什么手动写 zip entry**：Windows 上 `aapt2 link -A assets` 会把路径写成反斜杠，`AssetManager` 读不到 `assets/public/...`；脚本用 `ZipArchive` 按正斜杠逐条写入。
- **全面屏贴边**：`MainActivity` 设置 `LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS`（API 30+）、`setDecorFitsSystemWindows(false)`、透明系统栏并隐藏状态栏/导航栏，避免横屏时挖孔一侧出现黑边；WebView 设置 `fitsSystemWindows=false`。
- **本机/服务端地址**：`MainActivity.REMOTE_BASE` 与 `AndroidApi.REMOTE_BASE` 均硬编码 `http://124.221.0.97:5555`，换服时两处一起改。

## 发布前检查（维护模式）

1. `npm test`（或 `npm run test:all`）通过
2. 需要改前端时 `npm run build` 后确认 `dist/version.json` 版本号
3. `pwsh -File android-shell/build.ps1 -BuildWeb` 输出 `完成` 且脚本内校验全部通过
4. 真机安装：覆盖安装需 `versionCode` 大于旧包；重点看横屏大厅/个人中心/商城/对局是否铺满、左侧挖孔区无黑边
5. 保留生成的 `.apk` 与 `.sha256`，同步更新 `src/config/changelog.ts`（仅玩家可感知改动）