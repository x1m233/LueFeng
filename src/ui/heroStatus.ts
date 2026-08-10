// AI-1 独占 (ADR-0006): 对局 HUD — 英雄状态栏 (血条/护盾/隐身) + 2v2 队伍 HUD
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { Container, Text, Graphics } from 'pixi.js';
import type { Hero } from '@core/Hero';
import { Theme } from '@ui/theme/Theme';
import type { GameApp } from '@engine/GameApp';

/** Pixi Text 字体栈 (随字体设置切换; 对局内 HUD 文字重进生效) */
export function uiFontFamily(): string {
  return (localStorage.getItem('yjh-font') ?? 'misans') === 'system'
    ? 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
    : 'MiSans, system-ui, sans-serif';
}

/** 顶部英雄状态栏: 头像 + 名字 + 血条 + 护盾条 */
export function createHeroStatus(hero: Hero, isSelf = false): { container: Container; update: () => void } {
  const container = new Container();
  const teamColor = hero.team === 'blue' ? Theme.color.ally.pixi : Theme.color.enemy.pixi;

  // 头像圆
  const avatar = new Graphics();
  avatar.circle(0, 0, 13).fill({ color: teamColor, alpha: 0.95 });
  avatar.circle(0, 0, 13).stroke({ width: 2, color: 0xffffff, alpha: 0.35 });

  // 名字
  const name = new Text({
    text: hero.def.name,
    style: { fontFamily: uiFontFamily(), fontSize: 12, fill: 0xffffff, fontWeight: 'bold' },
  });
  name.x = 19;
  name.y = -6;
  name.anchor.set(0, 0.5);

  // 血条
  const hpBg = new Graphics();
  hpBg.roundRect(19, 4, 110, 8, 4).fill({ color: Theme.color.hpBg.pixi, alpha: 0.8 });
  const hp = new Graphics();
  // v0.63 打击特效: 血条延迟白条 (扣血残留, 画在血条下方)
  const ghost = new Graphics();
  // v0.51.0: 护盾条 (血条下方, 同步损耗可视化)
  const shield = new Graphics();

  container.addChild(avatar, name, hpBg, ghost, hp, shield);

  // v0.61.0-beta17: 血条/护盾脏检查 (值未变化不重绘, 消除每帧 4 个 roundRect 的恒定开销)
  // v0.61.0-beta19: 量化到 2% 才重绘 — 每帧重建 Graphics 上传 GPU buffer 是 Pixi render 帧时间大头
  let lastDrawn = -1;
  let lastColor = -1;
  let lastShieldRatio = -1;
  // v0.63: 血条延迟白条状态 — 扣血时白条从旧值延迟 300ms 回填到新值 (数值仍即时)
  let prevRatio = -1;   // 上一帧真实比例 (扣血检测, 与重绘阈值解耦)
  let ghostRatio = -1;  // 白条残留比例 (-1 = 无残留)
  let ghostTimer = 0;   // 回填剩余时间 (秒)
  let lastGhostDrawn = -1;
  const update = (): void => {
    const ratio = hero.hpRatio;
    const color = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
    // 扣血/加血检测 (基于上一帧真实值)
    if (prevRatio >= 0) {
      if (ratio < prevRatio - 0.001) {
        if (ghostRatio < 0) ghostRatio = prevRatio; // 白条残留 = 扣血前显示值
        ghostTimer = 0.4; // 延迟回填窗口
      } else if (ratio > prevRatio + 0.001) {
        ghostRatio = -1; // 加血: 无残留
        ghostTimer = 0;
      }
    }
    prevRatio = ratio;
    if (Math.abs(ratio - lastDrawn) >= 0.02 || color !== lastColor) {
      lastDrawn = ratio;
      lastColor = color;
      hp.clear();
      if (ratio > 0) {
        hp.roundRect(19, 4, 110 * ratio, 8, 4).fill(color);
      }
    }
    // v0.63: 白条延迟回填 (脏检查量化 2%)
    if (ghostRatio >= 0) {
      if (ghostTimer > 0) {
        ghostTimer -= 1 / 60;
        const k = Math.max(0, ghostTimer / 0.4);
        ghostRatio = ratio + (ghostRatio - ratio) * k;
        if (ghostRatio <= ratio + 0.001) ghostRatio = -1; // 回填完成, 残留消失
      }
      if (ghostRatio >= 0 && Math.abs(ghostRatio - lastGhostDrawn) >= 0.02) {
        lastGhostDrawn = ghostRatio;
        ghost.clear();
        ghost.roundRect(19, 4, 110 * ghostRatio, 8, 4).fill({ color: 0xffffff, alpha: 0.7 });
      }
    } else if (lastGhostDrawn >= 0) {
      lastGhostDrawn = -1;
      ghost.clear();
    }
    // v0.51.0: 护盾条绘制
    const sr = hero.shield > 0 && hero.isAlive ? Math.min(1, hero.shield / hero.shieldMax) : 0;
    if (Math.abs(sr - lastShieldRatio) >= 0.02) {
      lastShieldRatio = sr;
      shield.clear();
      if (sr > 0) {
        shield.roundRect(19, 13, 110, 3, 1).fill({ color: 0x1a3a1a, alpha: 0.8 });
        shield.roundRect(19, 13, 110 * sr, 3, 1).fill({ color: 0x60e060, alpha: 0.95 });
      }
    }
    // v0.65.1: 敌方隐身时顶部状态也完全隐藏 (真隐身, 不给任何提示)
    container.alpha = hero.isAlive ? (hero.invisible && !isSelf ? 0 : 1) : 0.4;
  };

  return { container, update };
}

/** 2v2 对局 HUD (工单 2V2 前端 UI): 4 血条 (snap2v2 契约) + 队伍比分
 *  数据源: heroes[4] 固定槽位序 (0,1=蓝 2,3=红), meIndex=自己, teamScores=[蓝,红]
 *  布局: 蓝队左上并排 / 红队右上并排 / 队伍比分顶部中间 (设计文档 §2.2)
 *  实施工单在 mode==='2v2' 时调用渲染; 本函数只做 UI, 不改判定
 *  (export: 作为实施工单接入点, 避免 noUnusedLocals) */
export function build2v2Hud(
  app: GameApp,
  heroes: Hero[],
  meIndex: number,
  teamScores: [number, number],
): { statuses: ReturnType<typeof createHeroStatus>[]; updateScores: (s: [number, number]) => void } {
  const statuses = heroes.map((h, i) => createHeroStatus(h, i === meIndex));
  statuses.forEach((st) => app.hud.addChild(st.container));
  const w = app.screen.width;
  // 蓝队 (槽 0,1) 左上; 红队 (槽 2,3) 右上
  statuses[0]?.container.position.set(8, 6);
  statuses[1]?.container.position.set(160, 6);
  statuses[2]?.container.position.set(w - 168, 6);
  statuses[3]?.container.position.set(w - 320, 6);
  // 队伍比分 (顶部中间, 10 分制)
  const scoreText = new Text({
    text: `蓝 ${teamScores[0]} : ${teamScores[1]} 红`,
    style: { fontFamily: uiFontFamily(), fontSize: 18, fill: 0xffffff, fontWeight: 'bold' },
  });
  scoreText.anchor.set(0.5);
  scoreText.x = w / 2;
  scoreText.y = 14;
  app.hud.addChild(scoreText);
  const updateScores = (s: [number, number]): void => {
    scoreText.text = `蓝 ${s[0]} : ${s[1]} 红`;
  };
  return { statuses, updateScores };
}
