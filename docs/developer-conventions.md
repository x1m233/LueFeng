# 作者偏好与开发约定（Developer & Author Conventions）

> 本文档沉淀作者的**特殊细节习惯**与项目的**硬性开发约定**，是所有改动（含分域并行各 AI 产出）的共同参照。
> 并行开发时，每个域开工前先读本文档；与本文件冲突的产出视为不合规。
> 相关文档：[ADR-0006 分域架构](../docs/adr/0006-parallel-domain-architecture.md)、[ui-design-system.md](ui-design-system.md)、[ui-glossary.md](ui-glossary.md)。

---

## 1. 沟通与协作

- 始终使用**简体中文**交流、写注释、写玩家向文案。
- 回答/产出**简洁直接**，不做过度解释、不堆砌客套。
- 不要为了"像样"而加不必要的功能、参数、抽象；最小改动完成需求。
- 代码注释只在逻辑不自明时写，中文注释。

## 2. 设计审美（红线，违反即返工）

作者偏好**干净、简洁、克制**的观感，反对一切装饰过载：

- ❌ **禁止**：金属质感渐变、发光/辉光（glow）、故障/毛刺效果（glitch）、粒子背景、暗纹底纹、光晕
- ❌ **禁止**：模板感、通用库皮肤；要求原创、有个人辨识度的设计
- ✅ 偏好：纯色硬边、几何切割、克制的排版与语义色；"专业感来自几何与排版本身，不来自装饰"
- 游戏内容风格偏好**直白、明确**，不搞含蓄暗示

## 3. 手感与性能（游戏第一铁律：手感大于天）

- 手感 > 画质：**输入响应 < 1 帧**，**HUD 渲染 ≤ 2ms/帧**，帧率稳定优先
- 动效只使用 `transform` / `opacity`，**禁止引起 layout reflow**（如 animating width/height/top）
- 渲染管线必须支持**画质分档**（低/中/高），保证低端机可用；低画质档允许降特效、降分辨率
- 按钮**点击确认感**必须强：按下 `scale(0.92)` + 位移 4px + `vibrate(10)` + `touch-action: manipulation`
- 对局数值展示用**真实数据**（如玩家战绩），禁止编造

## 4. 美术素材规范

- 英雄立绘/头像：必须用**真人朋友的照片**、**圆脸**风格；**严禁动漫/AI 生成风格**
- 图片裁剪：用**头部-肩部特写**，避免背景杂物入画
- **任何素材绝对禁止水印**（含右下角角标、平台 logo）
- 素材处理优先程序化裁剪/抠图（见 `process-heroes.cjs` 流程）；AI 生图（GenerateImage/Seedream）**不可用**，会产出动漫风或含水印

## 5. UI 设计语言（硬边竞技）

- 面板：8px **45° 右上斜切角**（`clip-path: polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 0 100%)`）
- 数据/血量/冷却：**环形 + 数字双显**（DualGauge），精确读数
- 字体：数据用 `Fira Code`（等宽），界面用 `system-ui`；**不引入外部游戏字体**（v0.57.4 已回退）
- 语义色唯一含义：蓝=我方、红=敌方、金=比分/胜利、绿=血量、灰=中性 UI；禁止一色多用
- 主题两套配色（电竞蓝/无畏红，作者确认维持现状），运行时切换，持久化 `localStorage['yjh-palette']`；主题色集中在 `src/ui/theme/palette.ts`
- 界面统一使用**同一个设计语言**（以大厅为基准，ADR-0005），不允许各界面各搞一套

## 6. 平台与适配

- 游戏**只为手机横屏全屏优化**（竖屏不是目标场景）
- 横屏适配块必须写在样式表**最后**（`@media (orientation: landscape) and (pointer: coarse)`）
- 小屏横屏必须**分档压缩**（`max-height: 400/340px`）：逐步隐藏次要文字、压缩间距字号（v0.57.5 模式）
- 关键机制：技能详情等长内容用**按钮 + 弹窗**承载，弹窗定位自动钳制在视口内；**任何分辨率（手机/平板/PC）下所有元素必须完整可见，不允许溢出**
- AI 对决流程：选英雄 → 选地图 → 开局；选择持久化 `localStorage['yjh-selected-map']`

## 7. 架构与并行开发（ADR-0006）

- 分域文件所有权表见 ADR-0006：AI-1 美术/UI、AI-2 地图、AI-3 玩法/平衡、AI-4 开场动画、集成者（主会话）
- **只改自己域的独占文件**，其它域文件只读；越界改动一律交给对应域或集成者
- `src/core/**` 是客户端与服务器**共享模拟核心**，唯一写权归 AI-3；改动必须保证两端一致
- 各域并行产出后由**集成者合并 + 统一回归 + 统一发布**，域内不直接发布
- 模拟核心必须客户端（离线 AI）与服务器（在线）一致，避免行为分叉

## 8. 发布铁律（每次代码改动三件套）

1. **更新版本号**：`src/config/changelog.ts` 的 `CURRENT_VERSION` + 顶部新增条目（版本号含构建日期以便追溯）
2. **归档 APK**：命名 `junhao-v{version}-{date}-debug.apk`（如 `junhao-v0.57.6-20260806-debug.apk`）
3. **更新部署包**：`deploy-server.bat`（同步 dist+src → 远程安装依赖 → 重启 Node，确认 5555 LISTENING）

其它发布细节：APK 构建走 `build-apk.bat`（内含 vite build + robocopy dist→android assets + gradle + 归档）；部署用 `schtasks` 后台启动（SSH 下 `Start-Process -WindowStyle Hidden` 不可靠）。

## 9. 细节行为约定（踩坑沉淀）

- 地图定义必含 `name/description/pickupSpawns/superPickupIndex/ring` 等字段，用 `MapId` 区分类型
- 血包：`pickupSpawns.length > 0` 用固定点位（普通 8s 冷却 / 超级 20s），否则沿用随机生成
- 在线对局暂停时发**零输入包**，让服务器端英雄停止移动
- 发送 `rematch` 前必须先确认 WebSocket 已重连，避免消息丢失
- 断线处理必须清空全部在线界面并回大厅 + 提示；挑战取消需通知发起方
- 服务器自动清理过期资源：挑战 60s / 房间 120s / 队列 120s，每 30s 扫描一次
- 服务器代码必须做英雄状态空安全（如英雄死亡后不访问 `_burn.remaining`）
- 胜利判定：先达到击杀数的玩家立即返回结果，防止平局覆盖
- `die()`/`respawn()` 必须重置英雄 `aimingUlt/attackIntent/attackPower` 状态
- 构建产物：vite `emptyOutDir: true`；部署目录同步用 `robocopy /MIR`
- Android 多包共存：Gradle `-PpaletteSuffix=a/b/c` + `applicationIdSuffix`；WebView 必须走 `http://localhost` 才能用 `ws://`
