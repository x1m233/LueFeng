// 手机版操作按钮 — 模仿王者荣耀右下角布局
// 普攻大键 + 三个技能键 (弧形斜排) + 冷却扇形遮罩 + 倒计时数字
// 扁平极简: 深色半透明底 + 细边框，无发光渐变

import { Container, Graphics, Text, Circle, Rectangle } from 'pixi.js';
import type { Hero } from '@core/Hero';
import type { InputManager, InputState } from './Input';
import type { GameApp } from './GameApp';
import type { SkillDef } from '@core/types';
import { sound } from './SoundManager';
import { Theme } from '@ui/theme/Theme';

type SkillKey = keyof Pick<InputState, 'skill1' | 'skill2' | 'skillUlt'>;

/** 自定义按键布局: 各按钮相对默认位置的偏移 */
export interface ButtonLayout {
  atk: { x: number; y: number };
  skills: { x: number; y: number }[];
}

interface SkillBtn {
  container: Container;
  bg: Graphics;
  icon: Graphics;
  cdMask: Graphics;
  cdText: Text;
  def: SkillDef;
  key: SkillKey;
  radius: number;
}

export class HudButtons {
  readonly container: Container;
  private hero: Hero;
  private input: InputManager;
  private app: GameApp;

  // 布局配置 (localStorage)
  private safeOffset = 0;
  private customLayout: ButtonLayout | null = null;
  /** 编辑模式: 按钮可拖动 (自定义按键) */
  private editMode = false;
  private dragTarget: Container | null = null;
  private dragOffset = { x: 0, y: 0 };

  // 普攻按钮
  private attackBg!: Graphics;
  private attackIcon!: Graphics;
  private attackPressed = false;

  private skills: SkillBtn[] = [];

  // 右上角功能按钮: 设置 / 退出 (回调由 main.ts 注入)
  onSettings?: () => void;
  onExit?: () => void;
  private funcBtns: Container[] = [];

  constructor(hero: Hero, input: InputManager, app: GameApp) {
    this.hero = hero;
    this.input = input;
    this.app = app;
    this.container = new Container();
    this.container.zIndex = 1000;

    // 读取安全区偏移 + 自定义按键布局
    this.safeOffset = Number(localStorage.getItem('yjh-safe-offset')) || 0;
    try {
      const raw = localStorage.getItem('yjh-button-layout');
      if (raw) this.customLayout = JSON.parse(raw) as ButtonLayout;
    } catch {
      this.customLayout = null;
    }

    this.buildAttackButton();
    this.buildSkillButtons();
    this.buildFuncButtons();
    this.layout();

    window.addEventListener('resize', this.layout);
  }

  // --- 普攻键 ---

  private buildAttackButton(): void {
    const c = new Container();
    this.attackBg = new Graphics();
    this.attackIcon = new Graphics();
    c.addChild(this.attackBg, this.attackIcon);
    this.container.addChild(c);

    this.redrawAttack();
    this.bindPress(this.attackBg, this.attackRadius, () => {
      this.attackPressed = true;
      this.redrawAttack();
      this.input.setSkill('attack', true);
    }, () => {
      this.attackPressed = false;
      this.redrawAttack();
      this.input.setSkill('attack', false);
    });
  }

  private get attackRadius(): number { return 40 * this.scale; }

  private redrawAttack(): void {
    const r = this.attackRadius;
    const g = this.attackBg;
    g.clear();
    // 底: 深色半透明圆 + 边框 (按下时亮起)
    g.circle(0, 0, r).fill({ color: this.attackPressed ? Theme.color.bgElevated.pixi : Theme.color.bgSurface.pixi, alpha: 0.85 });
    g.circle(0, 0, r).stroke({ width: 3, color: 0xffffff, alpha: this.attackPressed ? 0.95 : 0.55 });

    // 图标: 攻击箭头
    const ic = this.attackIcon;
    ic.clear();
    ic.poly([-10 * this.scale, -9 * this.scale, 10 * this.scale, 0, -10 * this.scale, 9 * this.scale])
      .fill({ color: 0xffffff, alpha: this.attackPressed ? 1 : 0.85 });
  }

  // --- 技能键 ---

  private buildSkillButtons(): void {
    for (let i = 0; i < 3; i++) {
      const def = this.hero.def.skills[i];
      if (!def || def.type === 'passive') continue;

      const isUlt = i === 2;
      const radius = (isUlt ? 34 : 29) * this.scale;
      const key: SkillKey = i === 0 ? 'skill1' : i === 1 ? 'skill2' : 'skillUlt';

      const container = new Container();
      const bg = new Graphics();
      const icon = new Graphics();
      const cdMask = new Graphics();
      cdMask.visible = false;
      const cdText = new Text({
        text: '',
        style: { fontFamily: 'monospace', fontSize: 15 * this.scale, fill: 0xffffff, fontWeight: 'bold' },
      });
      cdText.anchor.set(0.5);

      container.addChild(bg, icon, cdMask, cdText);
      this.container.addChild(container);

      const btn: SkillBtn = { container, bg, icon, cdMask, cdText, def, key, radius };
      this.skills.push(btn);

      this.redrawSkillBg(btn);
      this.drawSkillIcon(btn);

      if (isUlt && def.directional) {
        // 方向型大招: 点按=自动锁定, 长按拖拽=方向摇杆
        this.ultBtnContainer = container;
        this.bindUltButton(bg, radius);
      } else {
        // 普通技能 (含非方向大招如治疗): 按下即释放
        this.bindPress(bg, radius, () => {
          this.input.setSkill(key, true);
        }, () => {
          this.input.setSkill(key, false);
        });
      }
    }
  }

  private redrawSkillBg(btn: SkillBtn): void {
    const isUlt = btn.def.type === 'active-ultimate';
    const g = btn.bg;
    g.clear();
    g.circle(0, 0, btn.radius).fill({ color: Theme.color.bgSurface.pixi, alpha: 0.85 });
    // 大招金色边框，普通技能白色边框
    g.circle(0, 0, btn.radius).stroke({
      width: isUlt ? 3 : 2,
      color: isUlt ? Theme.color.score.pixi : 0xffffff,
      alpha: 0.6,
    });
  }

  private drawSkillIcon(btn: SkillBtn): void {
    const g = btn.icon;
    const s = this.scale;
    g.clear();
    const color = this.hero.id === 'wuxiaojun' ? 0xff6a00 : 0x60a060;
    const idx = this.hero.def.skills.indexOf(btn.def);

    switch (this.hero.id) {
      case 'wuxiaojun':
        if (idx === 0) { // 烈焰冲锋: 右向箭头
          g.poly([-8 * s, -7 * s, 9 * s, 0, -8 * s, 7 * s]).fill({ color, alpha: 0.9 });
        } else if (idx === 1) { // 灼烧之击: 火焰斜斩
          g.moveTo(-8 * s, 7 * s).lineTo(8 * s, -7 * s).stroke({ width: 3 * s, color, alpha: 0.9 });
          g.moveTo(-5 * s, 3 * s).lineTo(5 * s, -3 * s).stroke({ width: 2 * s, color: 0xffffff, alpha: 0.4 });
        } else { // 焚天烈焰: 圆环爆发
          g.circle(0, 0, 9 * s).stroke({ width: 3 * s, color, alpha: 0.9 });
          g.circle(0, 0, 4 * s).fill({ color, alpha: 0.9 });
        }
        break;
      case 'zhangxuanhao':
        if (idx === 0) { // 磐石重击: 圆点 + 裂纹
          g.circle(0, 0, 7 * s).fill({ color, alpha: 0.9 });
          g.moveTo(0, 0).lineTo(6 * s, -6 * s).stroke({ width: 2 * s, color: 0xffffff, alpha: 0.6 });
          g.moveTo(0, 0).lineTo(-7 * s, -3 * s).stroke({ width: 2 * s, color: 0xffffff, alpha: 0.6 });
        } else if (idx === 1) { // 坚韧护盾: 盾形
          g.poly([0, -9 * s, 8 * s, -5 * s, 8 * s, 2 * s, 0, 9 * s, -8 * s, 2 * s, -8 * s, -5 * s])
            .fill({ color, alpha: 0.9 });
        } else { // 大地回春: 十字
          const bar = 7 * s;
          g.rect(-2 * s, -bar, 4 * s, bar * 2).fill({ color, alpha: 0.9 });
          g.rect(-bar, -2 * s, bar * 2, 4 * s).fill({ color, alpha: 0.9 });
        }
        break;
    }
  }

  // --- 右上角功能按钮 (设置/退出) ---

  private buildFuncButtons(): void {
    const make = (label: string, color: number, onClick: () => void): Container => {
      const c = new Container();
      const g = new Graphics();
      const w = 58 * this.scale;
      const h = 26 * this.scale;
      // 竞技斜切矩形 (与 DOM 按钮同风格)
      g.poly([6 * this.scale, 0, w - 6 * this.scale, 0, w, h, 0, h]).fill({ color, alpha: 0.85 });
      const t = new Text({
        text: label,
        style: { fontFamily: 'system-ui, sans-serif', fontSize: 13, fill: 0xffffff, fontWeight: 'bold' },
      });
      t.anchor.set(0.5);
      t.x = w / 2;
      t.y = h / 2;
      c.addChild(g, t);
      c.eventMode = 'static';
      c.hitArea = new Rectangle(0, 0, w, h);
      c.on('pointerdown', () => {
        if (this.editMode) return; // 编辑模式: 仅拖动，不触发功能
        sound.play('click');
        onClick();
      });
      this.container.addChild(c);
      return c;
    };
    const settings = make('设置', Theme.color.primary.pixi, () => this.onSettings?.());
    const quit = make('退出', Theme.color.enemy.pixi, () => this.onExit?.());
    this.funcBtns = [settings, quit];
  }

  /** 释放全局监听 (对局结束/布局编辑器退出时调用，避免重复监听) */
  destroy(): void {
    window.removeEventListener('resize', this.layout);
  }

  // --- 交互 ---

  private bindPress(gfx: Graphics, radius: number, onDown: () => void, onUp: () => void): void {
    gfx.eventMode = 'static';
    gfx.hitArea = new Circle(0, 0, radius + 6);
    gfx.on('pointerdown', () => { if (!this.editMode) { onDown(); sound.play('click'); } });
    gfx.on('pointerup', () => { if (!this.editMode) onUp(); });
    gfx.on('pointerupoutside', () => { if (!this.editMode) onUp(); });
    gfx.on('pointercancel', () => { if (!this.editMode) onUp(); });
  }

  // --- 大招: 点按自动锁定 / 长按拖拽方向摇杆 ---

  private ultBtnContainer!: Container;
  private ultDragActive = false;
  private ultDragStart: { x: number; y: number } = { x: 0, y: 0 };
  private ultJoystickGfx: Graphics | null = null;

  private bindUltButton(gfx: Graphics, radius: number): void {
    gfx.eventMode = 'static';
    gfx.hitArea = new Circle(0, 0, radius + 6);
    gfx.on('pointerdown', (e) => {
      if (this.editMode) return; // 编辑模式: 仅拖动，不触发瞄准
      sound.play('click');
      this.ultDragActive = true;
      this.ultDragStart = { x: e.clientX, y: e.clientY };
      this.input.ultDirection = null; // 默认自动锁定
      this.input.setSkill('skillUlt', true); // 进入瞄准
      this.drawUltJoystick(null);
      window.addEventListener('pointermove', this.onUltMove);
      window.addEventListener('pointerup', this.onUltUp);
    });
  }

  private onUltMove = (e: PointerEvent): void => {
    if (!this.ultDragActive) return;
    const dx = e.clientX - this.ultDragStart.x;
    const dy = e.clientY - this.ultDragStart.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 18) {
      // 拖拽超过阈值: 方向模式
      this.input.ultDirection = { x: dx / dist, y: dy / dist };
      this.drawUltJoystick(this.input.ultDirection);
    }
  };

  private onUltUp = (): void => {
    if (!this.ultDragActive) return;
    this.ultDragActive = false;
    this.input.setSkill('skillUlt', false); // 松开释放 (main.ts 读取 ultDirection)
    this.hideUltJoystick();
    window.removeEventListener('pointermove', this.onUltMove);
    window.removeEventListener('pointerup', this.onUltUp);
  };

  /** 大招方向摇杆视觉 (在大招按钮周围画方向盘 + 方向线) */
  private drawUltJoystick(dir: { x: number; y: number } | null): void {
    if (!this.ultJoystickGfx) {
      this.ultJoystickGfx = new Graphics();
      this.container.addChild(this.ultJoystickGfx);
    }
    const g = this.ultJoystickGfx;
    g.clear();
    const cx = this.ultBtnContainer.x;
    const cy = this.ultBtnContainer.y;
    const r = 64 * this.scale;

    // 外环方向盘
    g.circle(cx, cy, r).stroke({ width: 2, color: Theme.color.score.pixi, alpha: 0.5 });
    g.circle(cx, cy, r).fill({ color: Theme.color.score.pixi, alpha: 0.06 });
    // 4 个方向标记点
    for (let i = 0; i < 4; i++) {
      const a = (Math.PI / 2) * i;
      g.circle(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3).fill({ color: Theme.color.score.pixi, alpha: 0.5 });
    }

    if (dir) {
      const len = (r - 10) * this.scale;
      const tx = cx + dir.x * len;
      const ty = cy + dir.y * len;
      g.moveTo(cx, cy).lineTo(tx, ty).stroke({ width: 3, color: Theme.color.score.pixi, alpha: 0.9 });
      // 箭头
      const ang = Math.atan2(dir.y, dir.x);
      const al = 11;
      g.moveTo(tx, ty).lineTo(tx + Math.cos(ang + 2.5) * al, ty + Math.sin(ang + 2.5) * al);
      g.moveTo(tx, ty).lineTo(tx + Math.cos(ang - 2.5) * al, ty + Math.sin(ang - 2.5) * al);
      g.stroke({ width: 3, color: Theme.color.score.pixi, alpha: 0.9 });
    }
  }

  private hideUltJoystick(): void {
    if (this.ultJoystickGfx) this.ultJoystickGfx.clear();
  }

  // --- 布局 (模仿王者荣耀: 普攻右下，技能沿左上方弧形斜排，大招最大最上) ---

  private get scale(): number {
    const w = this.app.screen.width;
    return Math.max(0.75, Math.min(1.15, w / 420));
  }

  private layout = (): void => {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const s = this.scale;
    const safe = this.safeOffset;

    // 强制显示: 访问网站即有按钮 (竖屏/横屏/PC 均显示，位置固定右下角)
    this.container.visible = true;

    // 普攻: 紧贴右下角 + 安全区内缩 + 自定义偏移
    const atk = this.attackBg.parent as Container;
    const defAtkX = w - 64 * s - safe;
    const defAtkY = h - 60 * s - safe;
    atk.x = defAtkX + (this.customLayout?.atk?.x ?? 0);
    atk.y = defAtkY + (this.customLayout?.atk?.y ?? 0);

    // 技能: 从右上到左下斜排 (大招最右上，技能1靠近普攻左下)，紧凑贴合普攻
    const offsets = [
      { x: -1.15, y: -0.62 },  // 技能1 (左下)
      { x: -0.85, y: -1.38 },  // 技能2 (中上)
      { x: -0.1, y: -1.95 },   // 大招 (最右上)
    ];
    for (let i = 0; i < this.skills.length; i++) {
      const btn = this.skills[i];
      const defX = defAtkX + offsets[i].x * 64 * s;
      const defY = defAtkY + offsets[i].y * 64 * s;
      btn.container.x = defX + (this.customLayout?.skills?.[i]?.x ?? 0);
      btn.container.y = defY + (this.customLayout?.skills?.[i]?.y ?? 0);
    }

    // 右上角功能按钮 (设置/退出): 敌血条下方垂直排列
    const fw = 58 * s;
    for (let i = 0; i < this.funcBtns.length; i++) {
      this.funcBtns[i].x = w - fw - 8 - safe;
      this.funcBtns[i].y = 34 + safe + i * 32 * s;
    }
  };

  // --- 自定义按键编辑模式: 拖动按钮调整位置 ---

  /** 开启/关闭编辑模式 (开启后按钮可拖动) */
  setEditMode(on: boolean): void {
    this.editMode = on;
    this.funcBtns.forEach((c) => (c.visible = !on)); // 编辑时隐藏设置/退出
    this.setupDrag(this.attackBg.parent as Container);
    for (const btn of this.skills) this.setupDrag(btn.container);
  }

  private setupDrag(c: Container): void {
    if ((c as unknown as { _dragBound?: boolean })._dragBound) return;
    (c as unknown as { _dragBound: boolean })._dragBound = true;
    c.eventMode = 'static';
    c.on('pointerdown', (e) => {
      if (!this.editMode) return;
      this.dragTarget = c;
      this.dragOffset = { x: e.global.x - c.x, y: e.global.y - c.y };
    });
    c.on('pointermove', (e) => {
      if (!this.editMode || this.dragTarget !== c) return;
      c.x = e.global.x - this.dragOffset.x;
      c.y = e.global.y - this.dragOffset.y;
    });
    const endDrag = (): void => {
      if (this.dragTarget === c) this.dragTarget = null;
    };
    c.on('pointerup', endDrag);
    c.on('pointerupoutside', endDrag);
  }

  /** 计算当前各按钮相对默认位置的偏移 (供保存自定义布局) */
  getLayout(): ButtonLayout {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const s = this.scale;
    const safe = this.safeOffset;
    const defAtkX = w - 64 * s - safe;
    const defAtkY = h - 60 * s - safe;
    const offsets = [
      { x: -1.15, y: -0.62 },
      { x: -0.85, y: -1.38 },
      { x: -0.1, y: -1.95 },
    ];
    const atk = this.attackBg.parent as Container;
    return {
      atk: { x: atk.x - defAtkX, y: atk.y - defAtkY },
      skills: this.skills.map((btn, i) => ({
        x: btn.container.x - (defAtkX + offsets[i].x * 64 * s),
        y: btn.container.y - (defAtkY + offsets[i].y * 64 * s),
      })),
    };
  }

  // --- 每帧更新: 冷却遮罩 + 倒计时 ---

  update(): void {
    const cds = this.hero.skillCooldowns;
    for (let i = 0; i < this.skills.length; i++) {
      const btn = this.skills[i];
      const cd = cds[i];
      const ratio = btn.def.cooldown > 0 ? cd / btn.def.cooldown : 0;

      // 冷却扇形遮罩 (从 12 点方向顺时针覆盖)
      const mask = btn.cdMask;
      if (ratio > 0.001) {
        mask.visible = true;
        mask.clear();
        const start = -Math.PI / 2;
        const end = start + ratio * Math.PI * 2;
        mask.moveTo(0, 0);
        mask.arc(0, 0, btn.radius, start, end);
        mask.closePath();
        mask.fill({ color: 0x000000, alpha: 0.62 });
        btn.cdText.text = `${Math.ceil(cd)}`;
      } else {
        mask.visible = false;
        mask.clear();
        btn.cdText.text = '';
      }
    }
  }
}
