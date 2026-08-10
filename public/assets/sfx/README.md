# 音效素材（混合路线 v0.93 引入）

来源：**Kenney.nl** 免费音效包（CC0 1.0 公有领域，可自由商用，无需署名）

- `impact-sounds` 包：https://kenney.nl/assets/impact-sounds
- `ui-audio` 包：https://kenney.nl/assets/ui-audio

CC0 声明：https://kenney.nl/content/3-license/CC0 1.0.txt

## 精选文件（OGG，总 ~50KB）

| 文件 | 用途映射 |
|---|---|
| `click1.ogg` | UI 点击（新版 click） |
| `impactGeneric_light_000.ogg` | 普攻命中（attack） |
| `impactGeneric_medium_000.ogg` | 受击（hit）轻档 |
| `impactMetal_light_000.ogg` | 技能命中轻档 |
| `impactMetal_medium_000.ogg` | 受击（hit）主档 |
| `impactMetal_heavy_000.ogg` | 技能释放 / 击杀（skill/kill） |
| `impactBell_heavy_000.ogg` | 击杀亮尾 / 终结（kill/victory 叠层） |

## 设计原则

- 素材播放走 **Tone.js**（Tone.Player 进效果链：compressor → EQ → 限幅），素材 + Tone 效果（混响/滤波/音高偏移）混合
- 音乐性音效（countdown/go/victory/defeat）用 Tone.js 合成器做（素材包无音乐性音源）
- 原始完整素材包（105 impact + 56 ui）不入仓库，需要更多音源时重新下载（链接在上）
