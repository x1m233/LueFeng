// 战役 HUD (Pixi) — 长按轮盘切换操控 + Boss 血条(狂暴红闪) + 波次横幅 + 队友血条
// v0.95 (AI-1): 横屏沉浸; 全部挂 gameApp.hud; 触控/鼠标统一 pointer 事件
// 轮盘: 4 方向 (上=英雄0 右=英雄1 下=英雄2 左=英雄3), 第 1 章亮前 N 方向 (N=队伍人数), 其余灰显预留

import { Container, Graphics, Text, Sprite } from 'pixi.js';
import type { GameApp } from '@engine/GameApp';
import type { CampaignSim } from '@core/CampaignSim';
import { CAMPAIGN_BOSS_ID } from '@core/CampaignSim';
import type { Hero } from '@core/Hero';
import { createHeroStatus, uiFontFamily } from './heroStatus';
import { sound } from '@engine/SoundManager';

const AVATARS: Record<string, string> = {
  wuxiaojun: '/assets/heroes/wuxiaojun-avatar.webp',
  zhangxuanhao: '/assets/heroes/zhangxuanhao-avatar.webp',
  huyufan: '/assets/heroes/huyufan-avatar.webp',
  wanghaozhe: '/assets/heroes/wanghaozhe-avatar.webp',
};

/** 英雄专属色 (轮盘灰显/未登场方向) */

export interface CampaignHud {
  readonly container: Container;
  /** 取轮盘选中的切换方向 (每帧一次; null = 本轮无切换) */
  consumeSwitchDirection(): number | null;
  update(dt: number, sim: CampaignSim): void;
  onWaveStart(wave: number, total: number): void;
  onBossRage(): void;
  teardown(): void;
}

export function buildCampaignHud(app: GameApp, sim: CampaignSim): CampaignHud {
  const root = new Container();
  const safe = Number(localStorage.getItem('yjh-safe-offset')) || 0;

  // —— 队友血条 (顶部左侧, 每队友一条) ——
  const statuses = sim.allies.map((h, i) => {
    const st = createHeroStatus(h, true);
    st.container.x = 110 + i * 160 + safe;
    st.container.y = 20;
    root.addChild(st.container);
    return st;
  });

  // —— 波次横幅 (中心) ——
  const waveText = new Text({
    text: '',
    style: { fontFamily: uiFontFamily(), fontSize: 34, fill: 0xffd75e, fontWeight: 'bold' },
  });
  waveText.anchor.set(0.5);
  waveText.x = app.screen.width / 2;
  waveText.y = app.screen.height * 0.22;
  waveText.alpha = 0;
  root.addChild(waveText);
  let waveFlash = 0;
  const showWave = (wave: number, total: number): void => {
    waveText.text = `波 ${wave + 1} / ${total}`;
    waveFlash = 1.5;
  };

  // —— Boss 血条 (顶部中央宽条, 有 Boss 时显示; 狂暴红闪) ——
  const bossRoot = new Container();
  bossRoot.visible = false;
  const bossName = new Text({
    text: '',
    style: { fontFamily: uiFontFamily(), fontSize: 15, fill: 0xff4655, fontWeight: 'bold' },
  });
  bossName.anchor.set(0.5);
  const bossBarBg = new Graphics();
  const bossBar = new Graphics();
  bossRoot.addChild(bossName, bossBarBg, bossBar);
  root.addChild(bossRoot);
  const BW = 360;
  const BH = 16;
  let rageFlash = 0;

  // —— 切换按钮 + 长按轮盘 (v0.96.2-fix: 基准=普攻上方(与2v2切目标同位), 读自定义布局 switch 偏移 — 设置→自定义按钮所见即所得) ——
  let btnX = app.screen.width - 72 - safe;
  let btnY = app.screen.height - 140 - safe;
  try {
    const raw = localStorage.getItem('yjh-button-layout');
    if (raw) {
      const L = JSON.parse(raw) as { switch?: { x: number; y: number } };
      if (L.switch) { btnX += L.switch.x; btnY += L.switch.y; }
    }
  } catch { /* 忽略 */ }
  const btn = new Graphics();
  btn.circle(0, 0, 28).fill({ color: 0x1a2430, alpha: 0.95 });
  btn.circle(0, 0, 28).stroke({ width: 3, color: 0xff4655, alpha: 0.9 });
  btn.x = btnX;
  btn.y = btnY;
  btn.eventMode = 'static';
  btn.cursor = 'pointer';
  const btnLabel = new Text({
    text: '切',
    style: { fontFamily: uiFontFamily(), fontSize: 18, fill: 0xffffff, fontWeight: 'bold' },
  });
  btnLabel.anchor.set(0.5);
  btnLabel.x = btnX;
  btnLabel.y = btnY;
  root.addChild(btn, btnLabel);

  // 轮盘层
  const wheelRoot = new Container();
  wheelRoot.visible = false;
  wheelRoot.x = btnX;
  wheelRoot.y = btnY;
  const R = 118;
  const wheelBg = new Graphics();
  wheelBg.circle(0, 0, R + 14).fill({ color: 0x0a0e14, alpha: 0.92 });
  wheelBg.circle(0, 0, R + 14).stroke({ width: 3, color: 0xff4655, alpha: 0.6 });
  wheelRoot.addChild(wheelBg);
  const wheelSectors: Graphics[] = [];
  const wheelHeroIcons: (Sprite | Text)[] = [];
  for (let i = 0; i < 4; i++) {
    const g = new Graphics();
    wheelRoot.addChild(g);
    wheelSectors.push(g);
    const a0 = (Math.PI / 4) + (Math.PI / 2) * i;
    const cx = Math.cos(a0 + Math.PI / 4) * R * 0.52;
    const cy = Math.sin(a0 + Math.PI / 4) * R * 0.52;
    const hero: Hero | undefined = sim.allies[i];
    if (hero) {
      const img = Sprite.from(AVATARS[hero.id] ?? AVATARS.wuxiaojun);
      img.anchor.set(0.5);
      img.x = cx;
      img.y = cy;
      img.width = 56;
      img.height = 56;
      img.roundPixels = true;
      wheelRoot.addChild(img);
      wheelHeroIcons.push(img);
      const nm = new Text({
        text: hero.def.name,
        style: { fontFamily: uiFontFamily(), fontSize: 13, fill: 0xffffff, fontWeight: 'bold' },
      });
      nm.anchor.set(0.5);
      nm.x = cx;
      nm.y = cy + 46;
      wheelRoot.addChild(nm);
      wheelHeroIcons.push(nm);
    } else {
      const ph = new Text({
        text: '·',
        style: { fontFamily: uiFontFamily(), fontSize: 26, fill: 0x556070, fontWeight: 'bold' },
      });
      ph.anchor.set(0.5);
      ph.x = cx;
      ph.y = cy;
      wheelRoot.addChild(ph);
      wheelHeroIcons.push(ph);
    }
  }
  root.addChild(wheelRoot);

  const paintWheel = (): void => {
    for (let i = 0; i < 4; i++) {
      const g = wheelSectors[i];
      g.clear();
      const a0 = (Math.PI / 4) + (Math.PI / 2) * i;
      const a1 = a0 + Math.PI / 2;
      const enabled = i < sim.allies.length;
      const hl = i === highlightDir;
      const fill = enabled ? (hl ? 0xff4655 : 0x1f2b38) : 0x141a22;
      g.moveTo(0, 0);
      g.arc(0, 0, R, a0, a1);
      g.closePath();
      g.fill({ color: fill, alpha: hl ? 0.55 : 0.4 });
      g.arc(0, 0, R, a0, a1);
      g.stroke({ width: 2, color: enabled ? (hl ? 0xffd75e : 0x3a4a5c) : 0x222c38, alpha: 0.8 });
    }
  };
  let highlightDir = -1;

  let pressTimer: number | null = null;
  let wheelOpen = false;
  let pendingDir: number | null = null;
  const openWheel = (): void => {
    wheelOpen = true;
    wheelRoot.visible = true;
    highlightDir = -1;
    paintWheel();
    sound.play('click');
    trackWheel(); // v0.96.2-fix: 弹轮盘同时挂全局监听 (拖到任意方向都能检测)
  };
  const closeWheel = (): void => {
    wheelOpen = false;
    wheelRoot.visible = false;
  };

  btn.on('pointerdown', () => {
    if (pressTimer !== null) window.clearTimeout(pressTimer);
    pressTimer = window.setTimeout(openWheel, 180); // 长按 180ms 弹轮盘
  });
  // v0.96.2-fix: 轮盘交互改全局舞台监听 — 此前绑在按钮上, 拖到轮盘方向区域就脱离监听 → 切不到
  let moveH: ((e: { global: { x: number; y: number } }) => void) | null = null;
  let upH: (() => void) | null = null;
  const trackWheel = (): void => {
    if (moveH || upH) return;
    moveH = (e: { global: { x: number; y: number } }) => {
      if (!wheelOpen) return;
      const gx = e.global.x - btnX;
      const gy = e.global.y - btnY;
      if (gx * gx + gy * gy < 30 * 30) {
        highlightDir = -1;
      } else {
        let a = Math.atan2(gy, gx);
        if (a < 0) a += Math.PI * 2;
        const q = Math.round(a / (Math.PI / 2)) % 4;
        const dirMap = [1, 2, 3, 0];
        const dir = dirMap[q];
        highlightDir = dir < sim.allies.length ? dir : -1;
      }
      paintWheel();
    };
    upH = () => {
      if (pressTimer !== null) { window.clearTimeout(pressTimer); pressTimer = null; }
      if (wheelOpen) {
        pendingDir = highlightDir >= 0 ? highlightDir : null;
        closeWheel();
        if (pendingDir !== null) sound.play('click');
      }
    };
    app.app.stage.on('pointermove', moveH);
    app.app.stage.on('pointerup', upH);
    app.app.stage.on('pointerupoutside', upH);
  };

  const hud: CampaignHud = {
    container: root,
    consumeSwitchDirection(): number | null {
      const d = pendingDir;
      pendingDir = null;
      return d;
    },
    onWaveStart(wave: number, total: number): void {
      showWave(wave, total);
    },
    onBossRage(): void {
      rageFlash = 1.2;
    },
    update(dt: number, simNow: CampaignSim): void {
      for (const st of statuses) st.update();
      // 波次横幅淡入淡出
      if (waveFlash > 0) {
        waveFlash -= dt;
        waveText.alpha = Math.min(1, Math.max(0, waveFlash / 1.5)) * (waveFlash > 1.2 ? 1 : waveFlash / 1.2) * 1.4;
        if (waveText.alpha > 1) waveText.alpha = 1;
        if (waveFlash <= 0) waveText.alpha = 0;
      }
      // Boss 血条
      const boss = simNow.enemies.find((h) => h.id === CAMPAIGN_BOSS_ID && h.state !== 'dead');
      bossRoot.visible = !!boss;
      if (boss) {
        if (rageFlash > 0) rageFlash -= dt;
        const raging = rageFlash > 0;
        bossName.text = boss.def.name;
        bossName.x = app.screen.width / 2;
        bossName.y = 38 + safe;
        const bx = app.screen.width / 2 - BW / 2;
        const by = 52 + safe;
        bossBarBg.clear();
        bossBarBg.rect(bx, by, BW, BH).fill({ color: 0x141a22, alpha: 0.9 });
        bossBarBg.rect(bx, by, BW, BH).stroke({ width: 2, color: raging ? 0xff4655 : 0x8a3038, alpha: 1 });
        const ratio = Math.max(0, boss.hp / boss.maxHp);
        bossBar.clear();
        if (ratio > 0) bossBar.rect(bx, by, BW * ratio, BH).fill({ color: raging ? 0xff5a5a : 0xff4655, alpha: 1 });
        if (raging) {
          bossBar.rect(bx, by, BW, BH).stroke({ width: 3, color: 0xffd75e, alpha: 0.8 });
        }
      }
    },
    teardown(): void {
      if (pressTimer !== null) window.clearTimeout(pressTimer);
    },
  };
  return hud;
}
