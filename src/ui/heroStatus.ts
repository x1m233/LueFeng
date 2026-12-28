// AI-1 独占 (ADR-0006): 对局 HUD — 英雄状态栏 (血条/护盾/隐身) + 2v2 队伍 HUD
// 拆分瘦身工单 v0.90.0 起自 src/main.ts 搬移; v1.3.12 HUD 重构改「双显数据仪表」(方向一):
//   血条矩形 → 环形血量 + 等宽数值 ‖ 247 (签名: 环形/扇形仪表叠大号数字); 护盾作外圈细环; 幽灵延迟回填保留
// 铁律保障: 输入通道与摇杆不碰 (第一批只改信息层); 数值走量化重绘/文本脏检查, 不增帧压力
import { Container, Text, Graphics } from 'pixi.js';
import type { Hero } from '@core/Hero';
import { Theme } from '@ui/theme/Theme';
import { FONT, FS } from '@ui/theme/typography';
import type { GameApp } from '@engine/GameApp';

/** Pixi Text 字体栈 (随字体设置切换; 对局内 HUD 文字重进生效) */
export function uiFontFamily(): string {
  return (localStorage.getItem('yjh-font') ?? 'misans') === 'system'
    ? 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
    : 'MiSans, system-ui, sans-serif';
}

/** 血量语义色 (高/中/低) — 与 ui-design 方案 A 一致 */
function hpColor(ratio: number): number {
  return ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
}

/** 环形血量布局常量 (圆心左上, 头像居中, 环围绕头像, 右侧数值) */
const CX = 24;
const CY = 20;
const AVATAR_R = 13;
const RING_R = 17;   // 血环半径
const RING_W = 4.5;  // 血环描边宽
const SHIELD_R = 21; // 护盾外圈半径
const SHIELD_W = 2;

/** 顶部英雄状态栏: 头像 + 名字 + 环形血量 + ‖数值 + 护盾 */
export function createHeroStatus(hero: Hero, isSelf = false): { container: Container; update: (dt?: number) => void } {
  const container = new Container();
  // v1.3.13 英雄专属色替代阵营蓝红 (用户拍板)
  const heroColor = hero.def.color;

  // 头像圆 (环中心)
  const avatar = new Graphics();
  avatar.circle(CX, CY, AVATAR_R).fill({ color: heroColor, alpha: 0.95 });
  avatar.circle(CX, CY, AVATAR_R).stroke({ width: 2, color: 0xffffff, alpha: 0.35 });

  // 血环底 (未填充部分: 暗色全环)
  const ringBg = new Graphics();
  ringBg.circle(CX, CY, RING_R).stroke({ width: RING_W, color: 0x000000, alpha: 0.35 });
  // 护盾环底
  const shieldBg = new Graphics();
  shieldBg.circle(CX, CY, SHIELD_R).stroke({ width: SHIELD_W, color: 0x000000, alpha: 0.35 });

  // 扣血延迟白环 (ghost) — 画在血环之下, 回填窗口内显示旧血量残影
  const ghost = new Graphics();
  // 血环前景 (按 hpRatio 顺时针弧)
  const hp = new Graphics();
  // 护盾前景 (按 shieldRatio 顺时针弧)
  const shield = new Graphics();

  // 名字
  const name = new Text({
    text: hero.def.name,
    style: { fontFamily: FONT.label, fontSize: 12, fill: 0xffffff, fontWeight: 'bold' },
  });
  name.x = 48;
  name.y = 12;
  name.anchor.set(0, 0.5);

  // 血量数值 ‖ 247 (等宽, 数据优先)
  const hpNum = new Text({
    text: `‖ ${Math.max(0, Math.round(hero.hp))}`,
    style: { fontFamily: FONT.data, fontSize: FS.dataMd, fill: 0xffffff, fontWeight: 'bold' },
  });
  hpNum.x = 48;
  hpNum.y = 26;
  hpNum.anchor.set(0, 0.5);

  container.addChild(avatar, ringBg, shieldBg, ghost, hp, shield, name, hpNum);

  // v0.61.0-beta17/19: 脏检查 + 2% 量化 — 每帧重建 Graphics 上传 GPU buffer 是 Pixi render 帧时间大头
  let lastDrawn = -1;        // 血环比例
  let lastColor = -1;        // 血环颜色
  let lastHpVal = -1;        // 血量数值 (文本脏检查)
  let lastShield = -1;       // 护盾比例
  // v0.63: 血环延迟白环状态 — 扣血时白环从旧值延迟 300ms 回填到新值
  let prevRatio = -1;
  let ghostRatio = -1;
  let ghostTimer = 0;
  let lastGhostDrawn = -1;
  /** 画一条从顶部 -90° 顺时针到 ratio 的弧 (满血画整环) */
  const drawArc = (g: Graphics, r: number, ratio: number, w: number, color: number, alpha: number): void => {
    g.clear();
    if (ratio <= 0) { g.circle(CX, CY, r).stroke({ width: w, color: 0x000000, alpha: 0 }); return; }
    if (ratio >= 0.999) { g.circle(CX, CY, r).stroke({ width: w, color, alpha }); return; }
    const a0 = -Math.PI / 2;
    g.arc(CX, CY, r, a0, a0 + Math.PI * 2 * ratio).stroke({ width: w, color, alpha });
  };

  const update = (dt: number = 1 / 60): void => {
    const ratio = hero.hpRatio;
    const color = hpColor(ratio);
    // 扣血/加血检测 (基于上一帧真实值)
    if (prevRatio >= 0) {
      if (ratio < prevRatio - 0.001) {
        if (ghostRatio < 0) ghostRatio = prevRatio;
        ghostTimer = 0.4;
      } else if (ratio > prevRatio + 0.001) {
        ghostRatio = -1;
        ghostTimer = 0;
      }
    }
    prevRatio = ratio;
    if (Math.abs(ratio - lastDrawn) >= 0.02 || color !== lastColor) {
      lastDrawn = ratio;
      lastColor = color;
      drawArc(hp, RING_R, ratio, RING_W, color, 0.95);
    }
    // 白环延迟回填 (脏检查量化 2%)
    if (ghostRatio >= 0) {
      if (ghostTimer > 0) {
        ghostTimer -= dt;
        const k = Math.max(0, ghostTimer / 0.4);
        ghostRatio = ratio + (ghostRatio - ratio) * k;
        if (ghostRatio <= ratio + 0.001) ghostRatio = -1;
      }
      if (ghostRatio >= 0 && Math.abs(ghostRatio - lastGhostDrawn) >= 0.02) {
        lastGhostDrawn = ghostRatio;
        drawArc(ghost, RING_R, ghostRatio, RING_W, 0xffffff, 0.6);
      }
    } else if (lastGhostDrawn >= 0) {
      lastGhostDrawn = -1;
      ghost.clear();
    }
    // 护盾外圈 (亮绿, 与血量同步递减)
    const sr = hero.shield > 0 && hero.isAlive ? Math.min(1, hero.shield / hero.shieldMax) : 0;
    if (Math.abs(sr - lastShield) >= 0.02) {
      lastShield = sr;
      drawArc(shield, SHIELD_R, sr, SHIELD_W, 0x60e060, 0.9);
    }
    // 血量数值 (文本脏检查: 取整值变化才重设, 避免每帧重建 Text 纹理)
    const hpVal = Math.max(0, Math.round(hero.hp));
    if (hpVal !== lastHpVal) {
      lastHpVal = hpVal;
      hpNum.text = `‖ ${hpVal}`;
      hpNum.style.fill = color;
    }
    // v0.65.1: 敌方隐身时顶部状态也完全隐藏 (真隐身, 不给任何提示)
    container.alpha = hero.isAlive ? (hero.invisible && !isSelf ? 0 : 1) : 0.4;
  };

  return { container, update };
}

/** 2v2 对局 HUD (工单 2V2 前端 UI): 4 血条 (snap2v2 契约) + 队伍比分
 *  数据源: heroes[4] 固定槽位序 (0,1=蓝 2,3=红); target 为得分上限 (10 分制)
 *  布局: 蓝队左上并排 / 红队右上并排 / 队伍比分顶部中间 (设计文档 §2.2)
 *  实施工单在 mode==='2v2' 时调用渲染; 本函数只做 UI, 不改判定
 *  (export: 作为实施工单接入点, 避免 noUnusedLocals) */
export function build2v2Hud(
  app: GameApp,
  heroes: Hero[],
  meIndex: number,
  teamScores: [number, number],
  target = 10,
): { statuses: ReturnType<typeof createHeroStatus>[]; updateScores: (s: [number, number]) => void } {
  const statuses = heroes.map((h, i) => createHeroStatus(h, i === meIndex));
  statuses.forEach((st) => app.hud.addChild(st.container));
  const w = app.screen.width;
  // 蓝队 (槽 0,1) 左上; 红队 (槽 2,3) 右上
  statuses[0]?.container.position.set(8, 6);
  statuses[1]?.container.position.set(160, 6);
  statuses[2]?.container.position.set(w - 168, 6);
  statuses[3]?.container.position.set(w - 320, 6);
  // 队伍比分 (顶部中间, 10 分制) — 巨号等宽 + 目标标记
  const scoreText = new Text({
    text: `蓝 ${teamScores[0]} : ${teamScores[1]} 红`,
    style: { fontFamily: FONT.data, fontSize: FS.h2, fill: 0xffffff, fontWeight: 'bold' },
  });
  scoreText.anchor.set(0.5);
  scoreText.x = w / 2;
  scoreText.y = 16;
  app.hud.addChild(scoreText);
  // 得分上限小标 (金色小字)
  const goalText = new Text({
    text: `先得 ${target}`,
    style: { fontFamily: FONT.label, fontSize: 12, fill: Theme.color.score.pixi, fontWeight: 'bold' },
  });
  goalText.anchor.set(0.5);
  goalText.x = w / 2;
  goalText.y = 38;
  app.hud.addChild(goalText);
  const updateScores = (s: [number, number]): void => {
    scoreText.text = `蓝 ${s[0]} : ${s[1]} 红`;
  };
  return { statuses, updateScores };
}
