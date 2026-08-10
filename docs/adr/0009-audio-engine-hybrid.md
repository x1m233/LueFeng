# 音效引擎混合路线（真实素材 + Tone.js 效果链）

## 背景

手搓 WebAudio 合成音效（v0.91-0.92 迭代）被用户评为「太垃圾/太刺耳」——振荡器直连合成音有天花板，且 square/sawtooth 谐波刺耳（v0.92.1 加 8kHz 低通缓解但仍不满意）。用户 2026-08-10 决策：**放弃纯合成，改混合路线——主体真实音频素材 + Tone.js 做效果处理**，素材用免费 CC0 包（用户选定）。

## 决策

### 1. 架构：Tone.js + 素材播放 + 效果链

- 引入 **Tone.js**（npm 依赖，~40KB gzip）作为音频引擎核心
- **素材播放**：`Tone.Player`（Tone 内置播放器）播 `public/assets/sfx/*.ogg`（CC0 Kenney 素材，7 个精选共 ~50KB）
- **效果链**（Tone 节点，全链路防刺耳 + 质感）：
  `Player/合成器 → per-sound 增益 → Tone.Compressor(防爆音) → EQ(去刺) → Tone.Limiter(安全限幅) → destination`
- **音乐性音效**（countdown/go/victory/defeat）：Tone.js 合成器做（素材包无音乐性音源）

### 2. 双主题机制保留（classic 零改动）

- `classic` = 现有手搓合成 9 音**原样保留**（`playClassic` 不动，走原路径或也过 Tone master）
- `new` = 混合路线（素材 + Tone 效果链）
- 设置页「音效版本」切换逻辑不变（`yjh-sound-theme`）

### 3. 素材映射（`public/assets/sfx/`，CC0 已注明）

| 音效 | 素材 | Tone 处理 |
|---|---|---|
| click | click1.ogg | 无（直接播，短促） |
| attack | impactGeneric_light_000 | 略降音高 + 短包络 |
| hit | impactMetal_medium_000（主）/ Generic_medium（轻） | 低通 + 压缩 |
| skill | impactMetal_heavy_000 + impactBell_heavy_000 叠层 | 混响 + 音高偏移 |
| kill | impactMetal_heavy_000 + 合成亮尾 | 混响 + 压缩 |
| countdown/go/victory/defeat | 无（Tone 合成） | 合成器 + 效果链 |

### 4. 实现要点

- `sound.play(type)` 接口不变（调用点零改动）；`SoundTheme`/`setTheme`/localStorage 逻辑不变
- 素材预加载：`Tone.Player` 构造时加载（7 个文件共 50KB，一次性预载，无感知）
- Tone.js 初始化时机：需用户手势后（同现 AudioContext 解锁逻辑，`init()` 里建 Tone 上下文）
- **体积**：+Tone 40KB gzip + 素材 50KB ≈ 总增量 ~100KB，APK/加载影响可忽略

## 权衡

| 选项 | 选定 | 理由 |
|---|---|---|
| 纯合成 vs 素材+Tone | 混合 | 纯合成有天花板；纯素材缺音乐性音源；混合互补 |
| 素材来源 | CC0 Kenney | 免费商用零版权，体积小 |
| 双主题 | 保留 | 经典音效是老玩家熟悉听感，切换不破坏 |
| 经典是否过 Tone 链 | 过（可选） | 统一防刺耳；若影响听感可让 classic 走原路径 |

## 状态

已批准（用户 2026-08-10 选定混合路线 + CC0 素材）。素材已入库 `public/assets/sfx/`（7 个精选 + README）。实装工单：`docs/工单-音效混合引擎-AI1-20260810.md`。
