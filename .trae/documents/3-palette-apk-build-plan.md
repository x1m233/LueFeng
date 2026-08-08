# 三套配色 APK 对比构建 — 实施计划

## Context（为什么做这件事）

用户要在真机上眼见为实地对比 [docs/ui-design-system.md](file:///d:/game/docs/ui-design-system.md) 里的三套配色方案（A 蓝红 / B 青橙 / C 青品红），从而拍板最终配色。要求：构建 **3 个不同包名的 APK**，可同设备共存，连同一台 WebSocket 服务器。

这同时是 ADR-0004 Phase 1 的第一步 —— 把散落在 6+ 文件的硬编码颜色集中到 `src/ui/theme/` 模块，消灭 `0x4a9eff`/`0xff5a5a`/`0xffd24a`/`0x4ade80`/`0x2e86de` 等魔法数字。**这部分代码不是一次性 demo，是真正的 Theme 地基**，用户选定配色后直接成为正式 Theme 层。

## 架构决策

| 维度 | 决策 | 理由 |
|------|------|------|
| 多包名实现 | Gradle `-PpaletteSuffix` 项目属性 + `applicationId` 后缀 | 比 productFlavors 简单，无需 flavor 专属 source set；FileProvider authority 用 `${applicationId}.fileprovider` 自动适配 |
| 配色注入 | Vite 构建期 `VITE_PALETTE` 环境变量 → `import.meta.env.VITE_PALETTE` 静态替换 | 每个 APK 烘焙一套配色，运行时零开销 |
| Canvas 取色 | `import { Theme } from '@ui/theme/Theme'` → `Theme.color.ally`（number） | 直接用 PixiJS hex number |
| DOM 取色 | `applyThemeToDOM()` 启动时注入 CSS 变量；index.html `:root` 预填 Palette A 默认值 | JS 加载前加载页也正确显示 A |
| rgba() 处理 | `--ally-rgb: '59, 130, 246'` + `rgba(var(--ally-rgb), 0.12)` | Chromium 111+ 才支持 color-mix，`--*-rgb` 兼容性最好 |
| appName 区分 | Gradle `resValue "string", "app_name"` 按 paletteSuffix 变化 | 避免桌面 3 个同名图标混淆 |

## 关键验证结论（已探查）

- `namespace`（com.junhaopk.game）与 `applicationId` 已解耦，只动 applicationId 不影响 Java 包路径 ✓
- `strings.xml` 的 `package_name`/`custom_url_scheme` **全项目零引用**，孤儿资源，安全忽略 ✓
- `capacitor.config.json` 里 appId 与实际 applicationId 不一致无害（`androidScheme:'http'` 加载 `http://localhost`，不依赖 appId）✓
- **不需要 `npx cap sync`** —— 手动 `dist → assets/public` 复制即可 ✓
- **项目当前无任何 .d.ts 文件**，tsconfig strict 模式下 `import.meta.env.VITE_PALETTE` 会让 tsc 报错 → 必须先建 `src/vite-env.d.ts`（阻塞项）

## 实施步骤（按依赖顺序）

### Step 1: 新建 `src/vite-env.d.ts`（阻塞 tsc，必须最先）
```ts
/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_PALETTE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
```

### Step 2: 新建 `src/ui/theme/palette.ts`
- 定义 `PaletteKey = 'A' | 'B' | 'C'`
- 定义 `PaletteColor` 接口，每字段含 `pixi: number` + `css: string` + `rgb: string` 三态
- 字段清单（在 ui-design-system.md 基础上补 `hpBg`、`allyTint`、`enemyTint`、`primary`）：
  - 语义：`ally` `enemy` `score` `danger` `success`
  - HP：`hpHigh` `hpMid` `hpLow` `hpBg`
  - 背景：`bgBase` `bgSurface` `bgElevated`
  - 文字：`textPrimary` `textSecondary` `textMuted`
  - 边框/按钮：`border` `borderHi` `neutral` `neutralHi` `primary`（中性操作色，Palette A = slate 0x334155）
  - 阵营暗调：`allyTint`（徽记/背景用低饱和蓝）`enemyTint`
- `PALETTES: Record<PaletteKey, PaletteColor>`，A/B/C 三套
  - **A**: ally `0x3b82f6`, enemy `0xef4444`, primary `0x334155`, 其余按 ui-design-system.md
  - **B**: ally `0x06b6d4`, enemy `0xf97316`, 其余同 A
  - **C**: ally `0x06b6d4`, enemy `0xd946ef`, 其余同 A
- `PALETTE_KEY = (import.meta.env.VITE_PALETTE ?? 'A')`，运行时校验非 A/B/C 则 fallback 'A' + console.warn
- `export const PALETTE = PALETTES[PALETTE_KEY]`

### Step 3: 新建 `src/ui/theme/Theme.ts`
```ts
import { PALETTE, PALETTE_KEY } from './palette';
export const Theme = { color: PALETTE, paletteKey: PALETTE_KEY };
export function applyThemeToDOM(): void {
  const r = document.documentElement.style;
  r.setProperty('--ally', PALETTE.ally.css);
  r.setProperty('--ally-rgb', PALETTE.ally.rgb);
  // ... 遍历所有字段
  document.documentElement.setAttribute('data-palette', PALETTE_KEY);
}
```

### Step 4: `vite.config.ts` 加 `@ui` 别名
```ts
'@ui': resolve(__dirname, 'src/ui'),
```

### Step 5: 替换 Canvas 硬编码颜色（5 个文件）

**模式**：`0x4a9eff` → `Theme.color.ally`，`0xff5a5a` → `Theme.color.enemy`，`0xffd24a`/`0xffd060` → `Theme.color.score`，`0xff6b6b` → `Theme.color.danger`，HP 三档 → `hpHigh`/`hpMid`/`hpLow`，`0x4ade80` → `hpHigh`，`0x2e86de` → `Theme.color.primary`，`0xd64545` → `Theme.color.enemy`，`0xffffff`（文字 fill）→ `Theme.color.textPrimary`，背景类 → `bgBase`/`bgSurface`/`bgElevated`。

**保留不替换**（功能性/主题色）：
- `src/core/Skills.ts` 全部颜色（火焰橙 `0xff6a00`/大地棕 `0x8a5a30`/治疗绿 `0x40ff60` 等是技能属性，与配色无关）
- `src/engine/EffectRenderer.ts` `0xffffff`（裂纹高光）
- `src/engine/Input.ts` `0xffffff`（摇杆）
- 纯黑 `0x000000`（描边/遮罩）
- 攻击范围圈 `0xffffff`（功能性指示器）
- `0xff6a00` 强化普攻火环（火焰主题）

**文件清单**：
- [src/main.ts](file:///d:/game/src/main.ts): L94/99/104/112/121（英雄状态栏）、L222（`#3a2020` 静音按钮内联样式 → `var(--danger-bg)` 或 `Theme.color.danger.css`）、L962/998/1008/1019/1056/1189/1191（飘字/比分/倒计时/Toast）
- [src/engine/HeroRenderer.ts](file:///d:/game/src/engine/HeroRenderer.ts): L33/37/46/138（阵营色/身体底/HP bg/HP 三档）、L189/190/204/206（`0xffd060` 大招金 → score）
- [src/engine/HudButtons.ts](file:///d:/game/src/engine/HudButtons.ts): L109（按钮 bg）、L173（大招金边）、L242（`0x2e86de` 设置按钮 → primary）、L243（`0xd64545` 退出 → enemy）、L320/321/325/332/338（大招摇杆金 → score）
- [src/engine/MapRenderer.ts](file:///d:/game/src/engine/MapRenderer.ts): L30/32（地图底）、L60/65（徽记蓝/红半圆 → allyTint/enemyTint）、L77/78（出生光圈 → ally/enemy）
- [src/engine/OnlineMatch.ts](file:///d:/game/src/engine/OnlineMatch.ts): L130/225/239/262/266/270/277/286/299/351/360（与 main.ts 镜像的 HUD 代码）

每个文件顶部加 `import { Theme } from '@ui/theme/Theme';`。

### Step 6: `src/main.ts` 入口调用 `applyThemeToDOM()`
在 `main()` 函数最开头、任何 UI 渲染之前调用。PixiJS Graphics 构造时读 `Theme.color`，Theme 模块 import 期即求值（早于 main 执行），所以调用顺序安全。

### Step 7: `index.html` CSS 变量化（~70 处替换）
- `<style>` 顶部加 `:root { --ally: #3b82f6; --ally-rgb: 59,130,246; --enemy: #ef4444; ... }` 预填 Palette A 默认值（保证 JS 注入前加载页正确）
- 替换映射（按语义分组）：
  - `#4a9eff` → `var(--ally)`，`#ff5a5a` → `var(--enemy)`，`#4ade80` → `var(--hp-high)`
  - `#2e86de` → `var(--primary)`（注意：Palette A 下 `--primary` = `#334155` slate，不是蓝。中性按钮改灰是设计系统的关键修复）
  - `#ffd24a` → `var(--score)`
  - `#0a0f14` → `var(--bg-base)`，`#101820`/`#1c2530`/`#1d2833` → `var(--bg-surface)`/`var(--bg-elevated)`/`var(--btn-neutral)`
  - `#24303c`/`#334455` → `var(--border)`
  - `#8899aa`/`#7a8a9a` → `var(--text-secondary)`，`#e0e0e0`/`#ccd6e0` 等 → `var(--text-primary)`，`#4a5560` → `var(--text-muted)`
  - `rgba(74,222,128,0.12)` → `rgba(var(--hp-high-rgb),0.12)`，`rgba(46,134,222,0.12)` → `rgba(var(--primary-rgb),0.12)` 等
- 保留硬编码：结构性 `rgba(255,255,255,0.04)` 卡片底、`rgba(0,0,0,0.7)` 遮罩、纯白文字 `#ffffff`（光照/阴影，与配色无关）

### Step 8: `android/app/build.gradle` 改造
```gradle
android {
    namespace = "com.junhaopk.game"
    compileSdk = rootProject.ext.compileSdkVersion
    def paletteSuffix = project.findProperty('paletteSuffix') ?: ''
    def paletteLabel = project.findProperty('paletteLabel') ?: ''
    defaultConfig {
        applicationId "com.junhaopk.game" + (paletteSuffix ? ".${paletteSuffix}" : '')
        minSdkVersion rootProject.ext.minSdkVersion
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "1.0"
        resValue "string", "app_name", paletteLabel ? "一决钧浩 ${paletteLabel}" : "一决钧浩"
        // ... 其余不变
    }
}
```

### Step 9: `android/app/src/main/res/values/strings.xml` 移除 `app_name`
删除 `<string name="app_name">一决钧浩</string>`（改由 Gradle `resValue` 提供，避免重复资源冲突）。保留 `title_activity_main`。

### Step 10: `src/config/changelog.ts` 版本号 + 条目
- `CURRENT_VERSION = '0.45.1'` → `'0.46.0'`
- 新增条目（玩家向措辞）：
```ts
{
  version: '0.46.0',
  title: 'UI 配色系统化',
  items: [
    '所有界面颜色统一收口到 Theme 模块管理，为后续视觉升级打基础',
    '配色 Token 化：阵营色、血量色、比分色、按钮色集中配置，可整体切换',
  ],
},
```

### Step 11: 新建 `build-palettes.bat`
```bat
@echo off
setlocal enabledelayedexpansion
set JAVA_HOME=D:\jdk-21.0.2
set ANDROID_HOME=D:\androidsdk
set PATH=%JAVA_HOME%\bin;%PATH%
cd /d "%~dp0"

for /f %%i in ('powershell -NoProfile -Command "(Select-String -Path 'src\config\changelog.ts' -Pattern \"CURRENT_VERSION = '([0-9.]+)'\").Matches[0].Groups[1].Value"') do set VER=%%i
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set D=%%i
if not exist "%~dp0apk" mkdir "%~dp0apk"

for %%P in (A B C) do (
  echo ============================================
  echo  Building palette %%P...
  echo ============================================
  set VITE_PALETTE=%%P
  call npm run build
  if errorlevel 1 ( echo BUILD FAILED at palette %%P & exit /b 1 )
  if exist "android\app\src\main\assets\public" rmdir /s /q "android\app\src\main\assets\public"
  xcopy /y /s /e "dist\*" "android\app\src\main\assets\public\" >nul
  cd android
  call gradlew.bat assembleDebug -PpaletteSuffix=palette%%P -PpaletteLabel=%%P --no-daemon
  if errorlevel 1 ( cd .. & echo GRADLE FAILED at palette %%P & exit /b 1 )
  cd ..
  set SRC=android\app\build\outputs\apk\debug\app-debug.apk
  set DEST=%~dp0apk\junhao-v!VER!-!D!-palette%%P-debug.apk
  copy /y "!SRC!" "!DEST!" >nul
  echo Archived: !DEST!
)
echo.
echo ============================================
echo  ALL 3 PALETTES BUILT
echo ============================================
pause
```

关键点：
- `set VITE_PALETTE=%%P` 后 `call npm run build`，npm 子进程继承环境变量 ✓
- `rmdir /s /q` 清旧 assets/public（Vite emptyOutDir 只清 dist/，不清 assets/public）避免旧 hash JS 堆积
- `app-debug.apk` 文件名固定，每轮立即 copy 走
- 行尾 CRLF + GBK 编码（项目约定）

## Critical Files

新增：
- `src/vite-env.d.ts` — tsc 阻塞项
- `src/ui/theme/palette.ts` — 配色 Token 单一数据源
- `src/ui/theme/Theme.ts` — Canvas + DOM 共用出口
- `build-palettes.bat` — 三 APK 构建脚本

修改：
- `vite.config.ts` — 加 `@ui` 别名
- `src/main.ts` — applyThemeToDOM 调用 + 颜色替换 + L222 内联样式
- `src/engine/HeroRenderer.ts` / `HudButtons.ts` / `MapRenderer.ts` / `OnlineMatch.ts` — 颜色替换
- `index.html` — `:root` 变量定义 + ~70 处 CSS 替换
- `android/app/build.gradle` — paletteSuffix + resValue app_name
- `android/app/src/main/res/values/strings.xml` — 移除 app_name
- `src/config/changelog.ts` — 版本 0.46.0 + 条目

**不改**：`src/core/Skills.ts`（技能主题色）、`src/engine/EffectRenderer.ts`/`Input.ts`（结构性白）、`capacitor.config.ts`、`AndroidManifest.xml`、`strings.xml` 的 `package_name`/`custom_url_scheme`（孤儿）。

## 验证（端到端）

1. **TypeScript 编译**：`npx tsc --noEmit` 无错误（验证 vite-env.d.ts + Theme 导入 + PaletteColor 类型）
2. **三 APK 包名互异**：`aapt dump badging apk\junhao-v0.46.0-*-paletteA-debug.apk | findstr package` → 确认 `com.junhaopk.game.paletteA` / `.paletteB` / `.paletteC`
3. **三 APK 同设备共存**：三个 APK 都能装到同一台手机，桌面显示「一决钧浩 A」「一决钧浩 B」「一决钧浩 C」三个图标
4. **FileProvider authority 互异**：`aapt dump xmltree ... AndroidManifest.xml | findstr fileprovider` 确认 authority 各不同（避免安装冲突）
5. **WebSocket 连同一服务器**：三个 APK 都能连上 `http://124.221.0.97:5555` 对局（applicationId 不影响网络层）
6. **配色视觉对比**：
   - Palette A：蓝 vs 红，背景 slate
   - Palette B：青 vs 橙
   - Palette C：青 vs 品红
   - 检查 Canvas（英雄头像/血条/比分/出生圈/徽记）+ DOM（按钮/边框/文字/在线状态色）都随配色变化
7. **加载页配色**：APK 启动加载页（JS 注入前）显示 Palette A 默认色，JS 加载后 `applyThemeToDOM()` 覆盖为实际配色
8. **无回归**：技能特效（火焰橙/治疗绿/大地棕）三套配色下保持不变
9. **水印**：左下角显示 `v0.46.0`

## 风险与缓解

| 风险 | 缓解 |
|------|------|
| tsc 报 `import.meta.env` 类型错误 | Step 1 先建 vite-env.d.ts |
| `0xffffff` 误替换为 textPrimary 导致白色图标变 slate | 每次替换审查：文字 fill 才替换，功能性白（图标/描边/摇杆）保留 |
| `0xff6b6b`（受击红）vs `0xff5a5a`（敌方红）混淆 | `0xff6b6b` → `danger`，`0xff5a5a` → `enemy`，分别映射 |
| assets/public 旧 hash 堆积 | 每轮 `rmdir /s /q` 后 xcopy |
| .bat 循环内 env 传递 | `set` 后 `call npm`，子进程继承环境 ✓ |
| resValue 与 strings.xml app_name 冲突 | Step 9 移除 strings.xml 的 app_name |
