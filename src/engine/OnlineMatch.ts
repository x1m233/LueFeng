// 在线对局渲染 — 客户端只渲染: 服务器快照驱动 + 本地输入上报
// 快照 60Hz → 代理英雄 + 插值渲染; 本地不做模拟 (权威服务器, ADR-0001)
import { Text, Container, Graphics } from 'pixi.js';
import type { GameApp } from './GameApp';
import type { InputManager } from './Input';
import { HudButtons } from './HudButtons';
import { MapRenderer } from './MapRenderer';
import { Camera } from './Camera';
import { HeroRenderer } from './HeroRenderer';
import { EffectRenderer } from './EffectRenderer';
import { Hero } from '@core/Hero';
import { createStandardMap } from '@core/MapDef';
import { HEROES } from '@config/heroes';
import { sound } from './SoundManager';
import type { HeroId, Team } from '@core/types';
import type { SkillEffectData } from '@core/Skills';
import type { HeroSnapshot, NetInput } from '@net/protocol';
import { Theme } from '@ui/theme/Theme';

/** 入场动画时长 — 与服务器 sim 的冻结时长对齐 */
const INTRO_END = 3.1;

export interface OnlineCallbacks {
  /** 上报一帧本地输入 */
  onInput: (input: NetInput) => void;
  /** 点击设置 (暂停输入上报, 打开设置面板) */
  onSettings: () => void;
  /** 点击退出 (结束对局回大厅) */
  onExit: () => void;
  /** 对局结束 */
  onEnd: (won: boolean) => void;
}

interface Toast { text: Text; timer: number }
interface Popup { text: Text; vy: number; timer: number }
interface HeroStatus { container: Container; update: () => void }

export class OnlineMatch {
  readonly hudButtons: HudButtons;

  private app: GameApp;
  private input: InputManager;
  private cb: OnlineCallbacks;
  private readonly mySide: Team;
  private readonly hero: Hero;
  private readonly enemy: Hero;
  private readonly renderMine: HeroRenderer;
  private readonly renderEnemy: HeroRenderer;
  private readonly effectRenderer: EffectRenderer;
  private readonly mineStatus: HeroStatus;
  private readonly enemyStatus: HeroStatus;
  private readonly scoreText: Text;
  private readonly camera: Camera;
  private readonly safe: number;
  private readonly mapDef = createStandardMap();

  private rafId = 0;
  private running = false;
  private paused = false;   // 设置打开: 暂停输入上报
  private introTimer = 0;
  private introPhase = true;
  /** 渲染坐标 (独立于逻辑 pos: 每帧 lerp 向 pos, 消除快照抖动造成的瞬移) */
  private renderMinePos = { x: 0, y: 0 };
  private renderEnemyPos = { x: 0, y: 0 };
  /** 插值速率: 越大越跟手但越抖, 越小越平滑. 0.3 ≈ 100ms 追上目标 */
  private static readonly LERP_RATE = 0.3;
  /** 服务器模拟 dt (对齐 room.ts TICK_MS=1000/64), 预测必须用同一 dt 避免累积漂移 */
  private static readonly SERVER_DT = 1 / 64;
  private lastCd = 0;
  private toasts: Toast[] = [];
  private popups: Popup[] = [];
  private score: [number, number] = [0, 0];
  private vsText!: Text;
  private countText!: Text;
  private countTextElapsed = false;
  private hint: Container | null = null;
  private hintTimer = 0;
  private hintElapsed = false;

  constructor(app: GameApp, input: InputManager, myHeroId: HeroId, enemyHeroId: HeroId, mySide: Team, cb: OnlineCallbacks) {
    this.app = app;
    this.input = input;
    this.cb = cb;
    this.mySide = mySide;
    this.safe = Number(localStorage.getItem('yjh-safe-offset')) || 0;
    const enemySide: Team = mySide === 'blue' ? 'red' : 'blue';

    const spawn = mySide === 'blue' ? this.mapDef.blueSpawn : this.mapDef.redSpawn;
    const enemySpawn = enemySide === 'blue' ? this.mapDef.blueSpawn : this.mapDef.redSpawn;
    this.hero = new Hero(HEROES[myHeroId], mySide, spawn);
    this.enemy = new Hero(HEROES[enemyHeroId], enemySide, enemySpawn);

    // 普攻目标互指 (对齐服务器 sim.ts, 让 HeroRenderer 能显示攻击范围圈)
    this.hero.attackTarget = { pos: this.enemy.pos, takeDamage: () => {} };
    this.enemy.attackTarget = { pos: this.hero.pos, takeDamage: () => {} };

    // 地图
    const mapRenderer = new MapRenderer(this.mapDef, app.quality);
    app.world.addChild(mapRenderer.container);

    // 摄像机
    this.camera = new Camera(app.screen, this.mapDef.width, this.mapDef.height);
    this.camera.zoom = Math.min(1, app.screen.width / 1150);

    // 英雄渲染
    this.renderMine = new HeroRenderer(this.hero);
    this.renderMine.container.zIndex = 100;
    app.world.addChild(this.renderMine.container);
    this.renderEnemy = new HeroRenderer(this.enemy);
    this.renderEnemy.container.zIndex = 99;
    app.world.addChild(this.renderEnemy.container);

    this.camera.snapTo(spawn);

    // 技能特效层
    this.effectRenderer = new EffectRenderer(app.quality);
    app.world.addChild(this.effectRenderer.container);

    // 顶部双方状态栏 + 比分 (与本地 AI 对局一致, 受安全区影响)
    this.mineStatus = this.buildStatus(this.hero);
    this.mineStatus.container.x = 10 + this.safe;
    this.mineStatus.container.y = 10 + this.safe;
    app.hud.addChild(this.mineStatus.container);
    this.enemyStatus = this.buildStatus(this.enemy);
    this.enemyStatus.container.x = app.screen.width - 152 - this.safe;
    this.enemyStatus.container.y = 10 + this.safe;
    app.hud.addChild(this.enemyStatus.container);

    this.scoreText = new Text({
      text: '0 : 0',
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 20, fill: 0xffffff, fontWeight: 'bold' },
    });
    this.scoreText.anchor.set(0.5);
    this.scoreText.x = app.screen.width / 2;
    this.scoreText.y = 16 + this.safe;
    app.hud.addChild(this.scoreText);

    // 操作提示 (5 秒后淡出)
    this.buildHint();

    // 入场动画 UI
    this.buildIntroUi();

    // HUD 操作按钮 (只采集输入, 不驱动本地英雄)
    this.hudButtons = new HudButtons(this.hero, input, app);
    app.hud.addChild(this.hudButtons.container);
    this.hudButtons.onSettings = () => {
      this.paused = true;
      this.cb.onSettings();
    };
    this.hudButtons.onExit = () => {
      this.stop();
      this.cb.onExit();
    };
  }

  /** 开始对局 (入场动画 + 渲染循环) */
  start(): void {
    // 入场起始位置: 从场外冲进
    const sb = { x: this.mapDef.blueSpawn.x - 300, y: this.mapDef.blueSpawn.y };
    const sr = { x: this.mapDef.redSpawn.x + 300, y: this.mapDef.redSpawn.y };
    const mineStart = this.mySide === 'blue' ? sb : sr;
    const enemyStart = this.mySide === 'blue' ? sr : sb;
    this.hero.pos.x = mineStart.x; this.hero.pos.y = mineStart.y;
    this.hero.prevPos.x = mineStart.x; this.hero.prevPos.y = mineStart.y;
    this.enemy.pos.x = enemyStart.x; this.enemy.pos.y = enemyStart.y;
    this.enemy.prevPos.x = enemyStart.x; this.enemy.prevPos.y = enemyStart.y;
    // 渲染坐标同步起点 (入场动画期间与 pos 同步, 入场后开始 lerp 平滑)
    this.renderMinePos.x = mineStart.x; this.renderMinePos.y = mineStart.y;
    this.renderEnemyPos.x = enemyStart.x; this.renderEnemyPos.y = enemyStart.y;

    this.running = true;
    this.rafId = requestAnimationFrame(this.frame);
  }

  /** 应用服务器快照 (60Hz) */
  applySnapshot(heroes: HeroSnapshot[], score?: [number, number]): void {
    if (!this.running) return;
    if (score) this.score = score;
    for (const s of heroes) {
      const mine = s.side === this.mySide;
      const h = mine ? this.hero : this.enemy;
      const prevHp = h.hp;

      // 入场期间只同步生命/冷却, 不覆盖位置 (入场动画由本地驱动)
      if (!this.introPhase) {
        // 死亡 → 复活: 服务器把 pos 重置到出生点, 渲染坐标直接 snap 避免滑尸
        const wasDead = !h.isAlive;
        if (mine) {
          // 本地英雄连续软纠偏: 每次快照都向服务器位置做比例收敛,
          // 而非阈值跳变(小偏差不纠→累积漂移→大偏差硬切=抽搐).
          // 大偏差(>900px²≈30px)提高收敛速率, 快速纠正击退/强制位移
          const dx = s.x - h.pos.x, dy = s.y - h.pos.y;
          const distSq = dx * dx + dy * dy;
          const rate = distSq > 900 ? 0.6 : 0.2;
          h.pos.x += dx * rate;
          h.pos.y += dy * rate;
          h.facing = s.facing;
        } else {
          // 敌方: 服务器权威硬切 pos (renderPos lerp 平滑显示)
          h.pos.x = s.x;
          h.pos.y = s.y;
          h.facing = s.facing;
        }
        if (wasDead && s.alive) {
          const rp = mine ? this.renderMinePos : this.renderEnemyPos;
          rp.x = s.x; rp.y = s.y;
        }
      }
      h.maxHp = s.maxHp;
      h.shield = s.shield;
      h.state = s.alive ? 'alive' : 'dead';
      h.skillCooldowns = [s.cds[0] ?? 0, s.cds[1] ?? 0, s.cds[2] ?? 0];
      h._empoweredAttack = s.empowered;
      h.hp = s.hp;

      // 受击反馈: 快照间血量下降 → 飘字 + 白闪 + 震动 + 音效
      if (s.alive && prevHp > s.hp) {
        const dmg = prevHp - s.hp;
        const renderer = mine ? this.renderMine : this.renderEnemy;
        renderer.flash();
        sound.play('hit');
        this.camera.shake(dmg >= 70 ? 5 : 2.5, 0.12);
        // 飘字生于渲染坐标, 与英雄视觉位置对齐
        const rp = mine ? this.renderMinePos : this.renderEnemyPos;
        this.spawnPopup(rp.x, rp.y, dmg, mine ? Theme.color.danger.pixi : Theme.color.score.pixi, dmg >= 70);
      }
    }
  }

  /** 应用服务器广播的技能特效 (事件型) */
  applyEffects(list: SkillEffectData[]): void {
    if (!this.running) return;
    for (const e of list) this.effectRenderer.emit(e);
  }

  /** 击杀提示 (服务器广播) */
  handleKill(killerSide: 'blue' | 'red', killerName: string, victimName: string): void {
    const mine = killerSide === this.mySide;
    this.spawnToast(mine ? `击杀了 ${victimName}！` : `你被 ${killerName} 击败了`, mine ? Theme.color.score.pixi : Theme.color.danger.pixi);
    sound.play('kill');
  }

  /** 对局结束 (服务器广播胜者) */
  handleEnd(winner: 'blue' | 'red'): void {
    this.stop();
    this.cb.onEnd(winner === this.mySide);
  }

  /** 设置返回后恢复输入上报 */
  resumeInput(): void {
    this.paused = false;
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  /** 顶部英雄状态栏 (头像 + 名字 + 血条) — 与本地 AI 对局一致 */
  private buildStatus(hero: Hero): HeroStatus {
    const container = new Container();
    const teamColor = hero.team === 'blue' ? Theme.color.ally.pixi : Theme.color.enemy.pixi;

    const avatar = new Graphics();
    avatar.circle(0, 0, 13).fill({ color: teamColor, alpha: 0.95 });
    avatar.circle(0, 0, 13).stroke({ width: 2, color: 0xffffff, alpha: 0.35 });

    const name = new Text({
      text: hero.def.name,
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 12, fill: 0xffffff, fontWeight: 'bold' },
    });
    name.x = 19;
    name.y = -6;
    name.anchor.set(0, 0.5);

    const hpBg = new Graphics();
    hpBg.roundRect(19, 4, 110, 8, 4).fill({ color: Theme.color.hpBg.pixi, alpha: 0.8 });
    const hp = new Graphics();

    container.addChild(avatar, name, hpBg, hp);

    const update = (): void => {
      const ratio = hero.hpRatio;
      hp.clear();
      if (ratio > 0) {
        const color = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
        hp.roundRect(19, 4, 110 * ratio, 8, 4).fill(color);
      }
      container.alpha = hero.isAlive ? 1 : 0.4;
    };

    return { container, update };
  }

  /** 底部操作提示 (5 秒后淡出) */
  private buildHint(): void {
    const tipText = new Text({
      text: '左手摇杆移动 · 右手按钮技能',
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 15, fill: 0xffffff },
    });
    tipText.anchor.set(0.5);
    const tipBg = new Graphics();
    tipBg.roundRect(0, 0, tipText.width + 32, 36, 18).fill({ color: 0x000000, alpha: 0.55 });
    tipText.x = tipBg.width / 2;
    tipText.y = 18;
    const hint = new Container();
    hint.addChild(tipBg, tipText);
    hint.pivot.set(tipBg.width / 2, 18);
    hint.x = this.app.screen.width / 2;
    hint.y = this.app.screen.height / 2 - 50;
    this.app.hud.addChild(hint);
    this.hint = hint;
  }

  /** 世界坐标 → 屏幕坐标的简化 HUD toast (居中顶部) */
  private spawnToast(msg: string, color: number): void {
    const t = new Text({
      text: msg,
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 18, fill: color, fontWeight: 'bold' },
    });
    t.anchor.set(0.5);
    t.x = this.app.screen.width / 2;
    t.y = 64;
    t.alpha = 0;
    this.app.hud.addChild(t);
    this.toasts.push({ text: t, timer: 0 });
  }

  private spawnPopup(x: number, y: number, dmg: number, color: number, big: boolean): void {
    const t = new Text({
      text: `-${dmg}`,
      style: {
        fontFamily: 'monospace',
        fontSize: big ? 22 : 16,
        fill: color,
        fontWeight: 'bold',
        stroke: { color: 0x000000, width: 3 },
      },
    });
    t.anchor.set(0.5, 1);
    t.x = x + (Math.random() * 30 - 15);
    t.y = y - 34;
    t.zIndex = 200;
    this.app.world.addChild(t);
    this.popups.push({ text: t, vy: 46 + Math.random() * 20, timer: 0 });
  }

  private buildIntroUi(): void {
    this.vsText = new Text({
      text: `${this.hero.def.name}  VS  ${this.enemy.def.name}`,
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 34, fill: 0xffffff, fontWeight: 'bold' },
    });
    this.vsText.anchor.set(0.5);
    this.vsText.zIndex = 500;
    this.vsText.alpha = 0;
    this.app.hud.addChild(this.vsText);

    this.countText = new Text({
      text: '',
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 96, fill: Theme.color.score.pixi, fontWeight: 'bold' },
    });
    this.countText.anchor.set(0.5);
    this.countText.zIndex = 500;
    this.countText.alpha = 0;
    this.app.hud.addChild(this.countText);
  }

  private frame = (): void => {
    if (!this.running) return;

    const dt = 1 / 60;

    // 入场动画: 本地驱动冲刺 + 倒计时 (服务器同时冻结)
    if (this.introPhase) {
      this.introTimer += dt;
      if (this.introTimer >= INTRO_END) {
        this.introPhase = false;
      } else {
        const p = Math.min(1, this.introTimer / 1.0);
        const e = 1 - (1 - p) * (1 - p);
        const sb = this.mapDef.blueSpawn, sr = this.mapDef.redSpawn;
        const mineStart = this.mySide === 'blue' ? { x: sb.x - 300, y: sb.y } : { x: sr.x + 300, y: sr.y };
        const enemyStart = this.mySide === 'blue' ? { x: sr.x + 300, y: sr.y } : { x: sb.x - 300, y: sb.y };
        const mineEnd = this.mySide === 'blue' ? sb : sr;
        const enemyEnd = this.mySide === 'blue' ? sr : sb;
        this.hero.pos.x = mineStart.x + (mineEnd.x - mineStart.x) * e;
        this.hero.pos.y = mineStart.y + (mineEnd.y - mineStart.y) * e;
        this.enemy.pos.x = enemyStart.x + (enemyEnd.x - enemyStart.x) * e;
        this.enemy.pos.y = enemyStart.y + (enemyEnd.y - enemyStart.y) * e;
      }
      // 入场动画 pos 由本地连续驱动, 渲染坐标直接同步 (不走插值)
      this.renderMinePos.x = this.hero.pos.x;
      this.renderMinePos.y = this.hero.pos.y;
      this.renderEnemyPos.x = this.enemy.pos.x;
      this.renderEnemyPos.y = this.enemy.pos.y;
      this.renderIntro();
      // 入场期间不上报输入
      this.renderAll();
      this.rafId = requestAnimationFrame(this.frame);
      return;
    }

    // 上报本地输入 (设置打开时发空输入, 让服务器端英雄也停下)
    if (!this.paused) {
      const s = this.input.poll();
      this.hero.aimingUlt = s.skillUlt; // 本地瞄准圈视觉
      this.hero.attackIntent = s.attack; // 普攻范围圈视觉 (HeroRenderer 依赖此字段)
      const netInput = {
        moveX: s.moveX, moveY: s.moveY,
        attack: s.attack, skill1: s.skill1, skill2: s.skill2, skillUlt: s.skillUlt,
        ultDir: this.input.ultDirection,
      };
      this.cb.onInput(netInput);
      // 客户端预测: 本地英雄当帧立即推进位移, 不等服务器往返 (手感大于天)
      // dt 必须对齐服务器(1/64), 否则预测与服务器累积漂移导致快照纠偏抽搐
      this.predictLocalMove(OnlineMatch.SERVER_DT, netInput);
    } else {
      this.cb.onInput({
        moveX: 0, moveY: 0, attack: false, skill1: false, skill2: false, skillUlt: false, ultDir: null,
      });
    }

    // 渲染坐标平滑插值向逻辑目标 pos (消除快照抖动/网络波动造成的瞬移)
    this.lerpRenderPos();

    this.renderAll();
    this.rafId = requestAnimationFrame(this.frame);
  };

  /** 渲染坐标每帧 lerp 向逻辑 pos: 平滑追上服务器快照目标, 避免硬切瞬移 */
  private lerpRenderPos(): void {
    const k = OnlineMatch.LERP_RATE;
    this.renderMinePos.x += (this.hero.pos.x - this.renderMinePos.x) * k;
    this.renderMinePos.y += (this.hero.pos.y - this.renderMinePos.y) * k;
    this.renderEnemyPos.x += (this.enemy.pos.x - this.renderEnemyPos.x) * k;
    this.renderEnemyPos.y += (this.enemy.pos.y - this.renderEnemyPos.y) * k;
  }

  /**
   * 客户端预测: 本地英雄当帧立即推进位移 (对齐服务器 Hero.tick 移动 + sim 边界).
   * 仅预测位移, 不预测伤害/技能 — 战斗由服务器权威, 快照纠偏 pos 后 renderPos lerp 平滑.
   */
  private predictLocalMove(dt: number, input: NetInput): void {
    if (this.hero.state === 'dead') return;
    const moveSpeed = this.hero.stats.moveSpeed * this.hero.slowFactor;
    if (input.moveX !== 0 || input.moveY !== 0) {
      this.hero.pos.x += input.moveX * moveSpeed * dt;
      this.hero.pos.y += input.moveY * moveSpeed * dt;
      this.hero.facing = Math.atan2(input.moveY, input.moveX);
    }
    // 边界限制 (对齐服务器 sim.ts, 避免预测越界后被快照回拉)
    this.hero.pos.x = Math.max(20, Math.min(this.mapDef.width - 20, this.hero.pos.x));
    this.hero.pos.y = Math.max(20, Math.min(this.mapDef.height - 20, this.hero.pos.y));
  }

  private renderIntro(): void {
    this.vsText.x = this.app.screen.width / 2;
    this.vsText.y = this.app.screen.height / 2 - 30;
    this.countText.x = this.app.screen.width / 2;
    this.countText.y = this.app.screen.height / 2 + 20;

    const t = this.introTimer;
    const INTRO_COUNT = 1.2;
    if (t < INTRO_COUNT) {
      const fadeIn = Math.min(1, t / 0.3);
      const fadeOut = t > INTRO_COUNT - 0.25 ? (INTRO_COUNT - t) / 0.25 : 1;
      this.vsText.alpha = Math.max(0, fadeIn * fadeOut);
      this.countText.alpha = 0;
    } else if (t < INTRO_END - 0.4) {
      this.vsText.alpha = 0;
      const n = 3 - Math.floor((t - INTRO_COUNT) / 0.5);
      if (n >= 1) {
        this.countText.text = String(n);
        const phase = (t - INTRO_COUNT) % 0.5;
        this.countText.scale.set(1.3 - 0.3 * (phase / 0.5));
        this.countText.alpha = 1;
        if (n !== this.lastCd) {
          this.lastCd = n;
          sound.play('countdown');
        }
      }
    } else {
      this.vsText.alpha = 0;
      this.countText.text = '开始！';
      const p = (t - (INTRO_END - 0.4)) / 0.4;
      this.countText.scale.set(1 + p * 0.4);
      this.countText.alpha = Math.max(0, 1 - p);
    }

    if (t >= INTRO_END && !this.countTextElapsed) {
      this.countTextElapsed = true;
      sound.play('go');
      this.vsText.destroy();
      this.countText.destroy();
    }
  }

  private renderAll(): void {
    // 英雄渲染 (用插值后的渲染坐标, 平滑无瞬移)
    this.renderMine.update(this.renderMinePos);
    this.renderEnemy.update(this.renderEnemyPos);
    this.hudButtons.update();

    // 技能特效
    this.effectRenderer.update(1 / 60);

    // 顶部状态栏 + 比分 (每帧定位, 支持安全区 + 屏幕自适应)
    this.mineStatus.container.x = 10 + this.safe;
    this.mineStatus.container.y = 10 + this.safe;
    this.mineStatus.update();
    this.enemyStatus.container.x = this.app.screen.width - 152 - this.safe;
    this.enemyStatus.container.y = 10 + this.safe;
    this.enemyStatus.update();
    this.scoreText.x = this.app.screen.width / 2;
    this.scoreText.y = 16 + this.safe;
    this.scoreText.text = `${this.score[0]} : ${this.score[1]}`;

    // 操作提示淡出
    if (this.hint && !this.hintElapsed) {
      this.hintTimer += 1 / 60;
      if (this.hintTimer > 5) {
        this.hint.alpha = Math.max(0, 1 - (this.hintTimer - 5));
        if (this.hintTimer >= 6) {
          this.hint.destroy();
          this.hintElapsed = true;
        }
      }
    }

    // 击杀提示
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      t.timer += 1 / 60;
      if (t.timer < 0.2) t.text.alpha = t.timer / 0.2;
      else if (t.timer > 2) t.text.alpha = Math.max(0, 1 - (t.timer - 2));
      if (t.timer >= 3) {
        t.text.destroy();
        this.toasts.splice(i, 1);
      }
    }

    // 伤害飘字
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.timer += 1 / 60;
      p.text.y -= p.vy / 60;
      if (p.timer < 0.12) p.text.alpha = p.timer / 0.12;
      else if (p.timer > 0.85) p.text.alpha = Math.max(0, 1 - (p.timer - 0.85) / 0.25);
      if (p.timer >= 1.1) {
        p.text.destroy();
        this.popups.splice(i, 1);
      }
    }

    // 摄像机跟随我方 (用渲染坐标, 镜头随插值平滑, 不受快照抖动影响)
    this.camera.follow(this.renderMinePos);
    this.camera.update(this.app.screen);
    this.camera.applyToWorld(this.app.world);
  }
}
