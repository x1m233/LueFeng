// 手机版操作按钮 — 原创右下角布局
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
  /** 2v2 切目标按钮偏移 (可选: 旧布局无此字段) */
  switch?: { x: number; y: number };
  /** 右上功能按钮(设置/退出) 偏移 (可选: v1.3.23 自定义位置) */
  funcs?: { x: number; y: number }[];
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
  /** 上一帧冷却值 (脏检查: 冷却变化才重绘遮罩) */
  lastCd: number;
  /** 刘泽中二技能充能环 (3 格弧, 可选) */
  chargeRing?: Graphics;
  /** 充能环脏检查 key (charges+回充进度) */
  lastCharge?: string;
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

  // 2v2 切目标按钮 (工单 2V2 前端 UI): 仅 2v2 显示, 按下下发 switchTarget 信号
  onSwitchTarget?: () => void;
  showSwitchTarget = false;
  private switchBtn: Container | null = null;
  private switchPressed = false;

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
    this.buildSwitchTargetButton();
    this.buildFuncButtons();
    this.layout();

    window.addEventListener('resize', this.layout);
    // 切后台/失焦时 Pixi 可能收不到 pointerup/pointercancel, 内部指针状态残留
    // 导致切回后攻击/技能按钮点击失效 — 强制重置全部按钮按下状态
    window.addEventListener('blur', this.resetPressStates);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** 切后台 (visibilitychange hidden) 时重置按钮状态 */
  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.resetPressStates();
    } else {
      // 切回: 全屏退出/尺寸变化可能让按钮错位, 强制重排
      this.layout();
    }
  };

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

      // 刘泽中二技能: 按钮外圈充能环 (3 格弧, 显示剩余充能次数 + 回充进度) — v0.97.5
      let chargeRing: Graphics | undefined;
      if (this.hero.id === 'liuzezhong' && i === 1) {
        chargeRing = new Graphics();
        container.addChild(chargeRing);
      }

      this.container.addChild(container);

      const btn: SkillBtn = { container, bg, icon, cdMask, cdText, def, key, radius, lastCd: -1, chargeRing, lastCharge: '' };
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
    // 第三套 · 双色意象风: 实物剪影 + 双色体积 + 高光点 (主色 m / 暗部 d / 高光 l)
    const pal = this.hero.id === 'wuxiaojun' ? { m: 0xff6a00, d: 0xc75a00, l: 0xffd9a0 }
      : this.hero.id === 'huyufan' ? { m: 0xffc84a, d: 0xc78a1a, l: 0xffd166 }
      : this.hero.id === 'wanghaozhe' ? { m: 0x9a4dff, d: 0x6f2fbf, l: 0xc9a3ff }
      : this.hero.id === 'liuzezhong' ? { m: 0x55b8ff, d: 0x2f7fb0, l: 0xa8ddff }
      : { m: 0x60a060, d: 0x3f7a3f, l: 0xb0d8b0 };
    const m2 = this.hero.id === 'zhangxuanhao' ? 0x4a8f4a : pal.m; // 张轩浩中层色
    const idx = this.hero.def.skills.indexOf(btn.def);
    // 设计稿 viewBox 0-48 (中心 24) → 以按钮中心为原点的坐标
    const T = (pts: number[][]): number[] => pts.flatMap(([x, y]) => [(x - 24) * s, (y - 24) * s]);
    const poly = (pts: number[][], fill: number, alpha = 1): void => {
      g.poly(T(pts));
      g.fill({ color: fill, alpha });
    };
    const line = (x1: number, y1: number, x2: number, y2: number, color: number, w: number): void => {
      g.moveTo((x1 - 24) * s, (y1 - 24) * s).lineTo((x2 - 24) * s, (y2 - 24) * s).stroke({ width: w * s, color });
    };
    // 大招八角金框 (大招强化框)
    const ultFrame = (): void => {
      g.poly(T([[24, 4], [33, 9], [41, 16], [44, 26], [40, 36], [32, 42], [24, 44], [16, 42], [8, 36], [4, 26], [7, 16], [15, 9]]));
      g.stroke({ width: 1.5 * s, color: Theme.color.score.pixi });
    };

    switch (this.hero.id) {
      case 'wuxiaojun':
        if (idx === 0) { // 掠影疾冲: 燃烧冲刺箭头
          poly([[13, 25], [29, 13], [22, 24], [29, 35], [13, 25]], pal.m);
          poly([[13, 25], [22, 24], [29, 35], [18, 32], [13, 25]], pal.d);
          poly([[6, 15], [10, 15], [8, 19]], pal.m);
          poly([[4, 24], [8, 24], [6, 28]], pal.m);
          poly([[6, 33], [10, 33], [8, 37]], pal.m);
        } else if (idx === 1) { // 瞬锋淬势: 燃烧之剑
          poly([[11, 40], [25, 26], [31, 32], [17, 46]], pal.m);
          poly([[17, 46], [31, 32], [27, 36], [23, 46]], pal.d);
          poly([[25, 16], [28, 9], [31, 19]], pal.m);
          poly([[29, 20], [34, 15], [34, 23]], pal.m);
          poly([[32, 25], [38, 22], [36, 29]], pal.m);
        } else { // 蚀骨羁敌: 大招 火球爆发
          ultFrame();
          g.circle(0, -1 * s, 8 * s).fill({ color: pal.m });
          g.circle(-3 * s, -4 * s, 3.5 * s).fill({ color: pal.l });
          poly([[24, 13], [27, 19], [21, 19]], pal.d);
          poly([[24, 33], [27, 27], [21, 27]], pal.d);
          poly([[14, 23], [20, 20], [20, 26]], pal.d);
          poly([[34, 23], [28, 20], [28, 26]], pal.d);
        }
        break;
      case 'zhangxuanhao':
        if (idx === 0) { // 磐石重击: 岩块 + 裂缝
          poly([[24, 7], [37, 19], [24, 32], [11, 19]], pal.m);
          poly([[24, 7], [37, 19], [24, 32], [24, 19]], pal.d);
          poly([[20, 13], [26, 13], [23, 17]], pal.l);
          line(24, 32, 24, 39, pal.d, 2.5);
          line(16, 34, 11, 40, pal.d, 2.5);
          line(32, 34, 37, 40, pal.d, 2.5);
        } else if (idx === 1) { // 坚韧护盾: 明暗双面盾
          poly([[24, 5], [38, 11], [38, 25], [24, 43], [10, 25], [10, 11]], pal.m);
          poly([[24, 5], [38, 11], [38, 25], [24, 43], [24, 11]], pal.d);
          poly([[24, 13], [33, 17], [33, 25], [24, 35]], m2);
          poly([[21, 26], [28, 21], [26, 24], [31, 24], [24, 31], [27, 26]], pal.l);
        } else { // 大地回春: 大招 生命十字 + 叶片
          ultFrame();
          g.rect(-2 * s, -10 * s, 4 * s, 20 * s).fill({ color: pal.m });
          g.rect(-10 * s, -2 * s, 20 * s, 4 * s).fill({ color: pal.m });
          poly([[32, 8], [35, 12], [32, 16], [29, 12]], m2);
          poly([[16, 32], [19, 36], [16, 40], [13, 36]], m2);
          poly([[16, 8], [19, 12], [16, 16], [13, 12]], m2);
          poly([[32, 32], [35, 36], [32, 40], [29, 36]], m2);
        }
        break;
      case 'huyufan':
        if (idx === 0) { // 击退弹: 梭形弹头 + 冲击波
          poly([[10, 24], [22, 14], [22, 34]], pal.m);
          poly([[10, 24], [22, 34], [22, 29], [14, 24]], pal.d);
          line(24, 16, 36, 11, pal.m, 2.5);
          line(24, 24, 38, 24, pal.m, 2.5);
          line(24, 32, 36, 37, pal.m, 2.5);
        } else if (idx === 1) { // 疾风骤雨: 三支飞箭 (纵深)
          line(9, 16, 34, 28, pal.m, 2.5);
          poly([[36, 25], [42, 32], [34, 31]], pal.m);
          line(13, 20, 38, 32, pal.d, 2.5);
          poly([[40, 29], [46, 36], [38, 35]], pal.d);
          line(17, 24, 40, 35, pal.l, 2.5);
          poly([[42, 32], [47, 39], [40, 38]], pal.l);
        } else { // 致命狙击: 大招 狙击镜 + 弹道
          ultFrame();
          g.circle(-2 * s, -2 * s, 9 * s).fill({ color: pal.d });
          g.circle(-2 * s, -2 * s, 7 * s).fill({ color: pal.m });
          line(13, 22, 17, 22, pal.d, 2);
          line(27, 22, 31, 22, pal.d, 2);
          line(22, 13, 22, 17, pal.d, 2);
          line(22, 27, 22, 31, pal.d, 2);
          g.circle(-2 * s, -2 * s, 2.2 * s).fill({ color: pal.d });
          line(33, 36, 40, 42, pal.m, 2.5);
          poly([[38, 37], [43, 44], [36, 43]], pal.m);
        }
        break;
      case 'wanghaozhe':
        if (idx === 0) { // 影袭: 前冲箭头 + 撕裂线 (刺客突进)
          poly([[13, 25], [29, 13], [22, 24], [29, 35], [13, 25]], pal.m);
          poly([[13, 25], [22, 24], [29, 35], [18, 32], [13, 25]], pal.d);
          line(6, 15, 11, 15, pal.l, 2);
          line(4, 24, 9, 24, pal.l, 2);
          line(6, 33, 11, 33, pal.l, 2);
        } else if (idx === 1) { // 破军斩: 斜劈刀刃 + 右上劈裂线 (残血必斩)
          poly([[12, 40], [26, 26], [32, 32], [18, 46]], pal.m);
          poly([[18, 46], [32, 32], [28, 36], [24, 46]], pal.d);
          line(30, 20, 38, 12, pal.l, 2);
          line(34, 24, 42, 18, pal.l, 2);
          line(38, 30, 44, 24, pal.l, 2);
        } else { // 绝影: 大招 八角金框 + 残影瞬移背刺
          ultFrame();
          poly([[14, 14], [22, 10], [22, 26], [14, 30]], pal.d); // 左上残影 (错位暗影)
          poly([[26, 18], [34, 14], [34, 30], [26, 34]], pal.m); // 右下主体
          line(22, 20, 26, 22, pal.l, 2);
          line(22, 25, 26, 27, pal.l, 2);
          g.circle(10 * s, -10 * s, 1.8 * s).fill({ color: pal.l }); // 背刺高光点
        }
        break;
      case 'liuzezhong':
        if (idx === 0) { // 幻影分身: 双影错位 (后影实体 + 前影暗部) + 高光
          poly([[12, 38], [12, 18], [20, 10], [20, 38]], pal.m);
          poly([[24, 38], [24, 16], [32, 8], [32, 38]], pal.d);
          line(16, 21, 19, 23, pal.l, 2);
          g.circle(6 * s, -12 * s, 2 * s).fill({ color: pal.l }); // 前影高光点
        } else if (idx === 1) { // 诱饵幻象: 假身 + 烟雾飘散 + 向后闪现轨迹
          poly([[8, 38], [8, 22], [16, 14], [16, 38]], pal.d);
          g.circle(-2 * s, -4 * s, 3.5 * s).fill({ color: pal.m }); // 烟雾团
          g.circle(3 * s, 4 * s, 2.5 * s).fill({ color: pal.d });
          line(31, 16, 40, 8, pal.l, 2.5);
          poly([[38, 6], [43, 12], [35, 12]], pal.l); // 闪现箭头
        } else { // 魅影乱舞: 大招 八角金框 + 魅惑之心 + 乱舞残影线
          ultFrame();
          g.circle(-4 * s, 0, 5.5 * s).fill({ color: pal.m }); // 心左叶
          g.circle(4 * s, 0, 5.5 * s).fill({ color: pal.m });  // 心右叶
          poly([[15, 27], [33, 27], [24, 39]], pal.m);         // 心尖
          g.circle(-2 * s, -3 * s, 2 * s).fill({ color: pal.l });
          g.circle(3 * s, 4 * s, 1.6 * s).fill({ color: pal.l });
          line(8, 11, 14, 15, pal.l, 2); // 乱舞残影线
          line(40, 11, 34, 15, pal.l, 2);
        }
        break;
    }
  }

  // --- 右上角功能按钮 (设置/退出) ---

  /** 2v2 切目标按钮: 右下普攻上方小圆钮, 交换箭头图标, 按下触发 onSwitchTarget (工单 2V2 前端 UI) */
  private switchBtnGfx: Graphics | null = null;
  private buildSwitchTargetButton(): void {
    if (!this.showSwitchTarget) return;
    const c = new Container();
    const g = new Graphics();
    c.addChild(g);
    this.switchBtnGfx = g;
    c.eventMode = 'static';
    c.hitArea = new Circle(0, 0, 34 * this.scale);
    c.on('pointerdown', () => {
      if (this.editMode) return;
      sound.play('click');
      this.switchPressed = true;
      this.redrawSwitchTarget();
      this.onSwitchTarget?.();
    });
    c.on('pointerup', () => { this.switchPressed = false; this.redrawSwitchTarget(); });
    c.on('pointerupoutside', () => { this.switchPressed = false; this.redrawSwitchTarget(); });
    this.container.addChild(c);
    this.switchBtn = c;
    this.redrawSwitchTarget();
  }
  /** 重绘切目标按钮 (按下态: 高亮边框 + 图标色变) */
  private redrawSwitchTarget(): void {
    const g = this.switchBtnGfx;
    if (!g) return;
    const r = 28 * this.scale;
    const s = this.scale;
    const pressed = this.switchPressed;
    g.clear();
    g.circle(0, 0, r).fill({ color: pressed ? Theme.color.bgElevated.pixi : Theme.color.bgSurface.pixi, alpha: 0.85 });
    g.circle(0, 0, r).stroke({ width: pressed ? 3 : 2, color: pressed ? Theme.color.score.pixi : 0xffffff, alpha: pressed ? 0.9 : 0.55 });
    // 交换目标图标: 上下两条对向箭头 (⇄)
    const a = r * 0.5;
    const ic = pressed ? Theme.color.score.pixi : 0xffffff;
    g.moveTo(-a, -a * 0.35).lineTo(a, -a * 0.35).stroke({ width: 2.5 * s, color: ic, alpha: 0.9 });
    g.poly([a + 6 * s, -a * 0.35, a, -a * 0.35 - 6 * s, a, -a * 0.35 + 6 * s]).fill({ color: ic, alpha: 0.9 });
    g.moveTo(a, a * 0.35).lineTo(-a, a * 0.35).stroke({ width: 2.5 * s, color: ic, alpha: 0.9 });
    g.poly([-a - 6 * s, a * 0.35, -a, a * 0.35 - 6 * s, -a, a * 0.35 + 6 * s]).fill({ color: ic, alpha: 0.9 });
  }
  /** 2v2: 运行时开启切目标按钮 (对局创建后调用, 幂等; 实施工单接线入口) */
  enableSwitchTarget(): void {
    if (this.showSwitchTarget || this.switchBtn) return;
    this.showSwitchTarget = true;
    this.buildSwitchTargetButton();
    this.layout();
  }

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
        style: {
          fontFamily: localStorage.getItem('yjh-font') === 'system'
            ? 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
            : 'MiSans, system-ui, sans-serif',
          fontSize: 13, fill: 0xffffff, fontWeight: 'bold',
        },
      });
      t.anchor.set(0.5);
      t.x = w / 2;
      t.y = h / 2;
      c.addChild(g, t);
      c.eventMode = 'static';
      // v1.3.22 触区曾扩到44高导致点击失效 — v1.3.23 回退为视觉尺寸 hitArea; 位置改由自定义按键编辑器拖放决定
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
    window.removeEventListener('blur', this.resetPressStates);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('pointermove', this.onUltMove);
    window.removeEventListener('pointerup', this.onUltUp);
  }

  /**
   * 重置全部按钮按下状态 (切后台/失焦时 Pixi 收不到 pointerup/pointercancel,
   * 内部指针状态残留导致切回后点击失效; 此方法强制复位, 不影响数据)
   */
  resetPressStates = (): void => {
    this.attackPressed = false;
    this.input.setSkill('attack', false);
    for (const btn of this.skills) {
      this.input.setSkill(btn.key, false);
    }
    // 大招拖拽状态复位 + 移除 window 级监听 (防止收不到 pointerup 永久泄漏)
    this.ultDragActive = false;
    this.ultDragPointerId = -1;
    this.input.setSkill('skillUlt', false);
    this.input.ultDirection = null;
    this.hideUltJoystick();
    window.removeEventListener('pointermove', this.onUltMove);
    window.removeEventListener('pointerup', this.onUltUp);
    // 2v2 切目标按钮复位
    this.switchPressed = false;
    this.redrawSwitchTarget();
    this.redrawAttack();
  };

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
  /** v0.52.2: 跟踪大招拖拽指针 ID, 防止左摇杆移动 pointer 污染 ultDirection */
  private ultDragPointerId = -1;
  private ultJoystickGfx: Graphics | null = null;

  private bindUltButton(gfx: Graphics, radius: number): void {
    gfx.eventMode = 'static';
    gfx.hitArea = new Circle(0, 0, radius + 6);
    gfx.on('pointerdown', (e) => {
      if (this.editMode) return; // 编辑模式: 仅拖动，不触发瞄准
      sound.play('click');
      this.ultDragActive = true;
      this.ultDragStart = { x: e.clientX, y: e.clientY };
      this.ultDragPointerId = e.pointerId; // v0.52.2: 记录大招指针
      this.input.ultDirection = null; // 默认自动锁定
      this.input.setSkill('skillUlt', true); // 进入瞄准
      this.drawUltJoystick(null);
      window.addEventListener('pointermove', this.onUltMove);
      window.addEventListener('pointerup', this.onUltUp);
    });
  }

  private onUltMove = (e: PointerEvent): void => {
    if (!this.ultDragActive) return;
    // v0.52.2: 只响应按下大招按钮的指针, 忽略左摇杆移动 pointer, 防止移动时 ultDirection 被污染
    if (e.pointerId !== this.ultDragPointerId) return;
    const dx = e.clientX - this.ultDragStart.x;
    const dy = e.clientY - this.ultDragStart.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 18) {
      // 拖拽超过阈值: 方向模式
      this.input.ultDirection = { x: dx / dist, y: dy / dist };
      this.drawUltJoystick(this.input.ultDirection);
    }
  };

  private onUltUp = (e: PointerEvent): void => {
    if (!this.ultDragActive) return;
    // v0.52.2: 只响应大招指针的抬起, 忽略其他指针 (如左摇杆抬起)
    if (e.pointerId !== this.ultDragPointerId) return;
    this.ultDragActive = false;
    this.ultDragPointerId = -1;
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

  // --- 布局 (原创: 普攻右下，技能沿左上方弧形斜排，大招最大最上) ---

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

    // 2v2 切目标按钮: 普攻正上方 (技能 1 与普攻之间) + 独立自定义偏移
    if (this.switchBtn) {
      this.switchBtn.x = defAtkX - 8 * s + (this.customLayout?.switch?.x ?? 0);
      this.switchBtn.y = defAtkY - 80 * s + (this.customLayout?.switch?.y ?? 0);
    }

    // 右上角功能按钮 (设置/退出): 敌血条下方垂直排列 + 自定义偏移 (v1.3.23)
    const fw = 58 * s;
    for (let i = 0; i < this.funcBtns.length; i++) {
      this.funcBtns[i].x = w - fw - 8 - safe + (this.customLayout?.funcs?.[i]?.x ?? 0);
      this.funcBtns[i].y = 34 + safe + i * 32 * s + (this.customLayout?.funcs?.[i]?.y ?? 0);
    }
  };

  // --- 自定义按键编辑模式: 拖动按钮调整位置 ---

  /** 开启/关闭编辑模式 (开启后按钮可拖动) */
  setEditMode(on: boolean): void {
    this.editMode = on;
    // v1.3.23 功能按钮(设置/退出)也纳入自定义位置: 编辑时不隐藏, 可拖放
    for (const c of this.funcBtns) this.setupDrag(c);
    this.setupDrag(this.attackBg.parent as Container);
    for (const btn of this.skills) this.setupDrag(btn.container);
    // 2v2 切目标按钮也可拖动 (自定义布局)
    if (this.switchBtn) this.setupDrag(this.switchBtn);
    // 摇杆也可拖动 (自定义位置, 实时生效)
    const joy = this.input.getJoystickContainer();
    if (joy) {
      this.setupDrag(joy);
      const sync = (): void => this.input.syncJoystickFromGfx();
      joy.on('pointermove', sync);
      joy.on('pointerup', sync);
      joy.on('pointerupoutside', sync);
    }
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
    const layout: ButtonLayout = {
      atk: { x: atk.x - defAtkX, y: atk.y - defAtkY },
      skills: this.skills.map((btn, i) => ({
        x: btn.container.x - (defAtkX + offsets[i].x * 64 * s),
        y: btn.container.y - (defAtkY + offsets[i].y * 64 * s),
      })),
    };
    // 2v2 切目标按钮偏移 (与普攻解耦, 独立记录)
    if (this.switchBtn) {
      layout.switch = {
        x: this.switchBtn.x - (defAtkX - 8 * s),
        y: this.switchBtn.y - (defAtkY - 80 * s),
      };
    }
    // 右上功能按钮(设置/退出)偏移 (v1.3.23 自定义位置)
    const defFx = w - 58 * s - 8 - safe;
    const defFy = 34 + safe;
    layout.funcs = this.funcBtns.map((c, i) => ({ x: c.x - defFx, y: c.y - (defFy + i * 32 * s) }));
    return layout;
  }

  // --- 每帧更新: 冷却遮罩 + 倒计时 ---

  update(): void {
    const cds = this.hero.skillCooldowns;
    for (let i = 0; i < this.skills.length; i++) {
      const btn = this.skills[i];
      const cd = cds[i];
      const ratio = btn.def.cooldown > 0 ? cd / btn.def.cooldown : 0;

      // 冷却扇形遮罩 (从 12 点方向顺时针覆盖; 量化: 冷却变化 ≥0.06 才重绘, 避免每帧重建 Graphics 上传 buffer)
      if (Math.abs(cd - btn.lastCd) >= 0.06) {
        btn.lastCd = cd;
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
          const sec = Math.ceil(cd);
          if (btn.cdText.text !== `${sec}`) btn.cdText.text = `${sec}`;
        } else {
          mask.visible = false;
          mask.clear();
          if (btn.cdText.text !== '') btn.cdText.text = '';
        }
      }

      // 刘泽中二技能充能环: 3 格弧 — 亮格=剩余充能; 0 次且回充中时第 1 格按回充进度填充
      if (btn.chargeRing && this.hero.id === 'liuzezhong' && i === 1) {
        const charges = this.hero._lzzCharges;
        const sec = this.hero.def.skills[1]?.cooldown || 4;
        const prog = charges < 3 ? Math.min(1, this.hero._lzzChargeTimer / sec) : 1;
        const key = `${charges}:${Math.round(prog * 24)}`;
        if (key !== btn.lastCharge) {
          btn.lastCharge = key;
          const ring = btn.chargeRing;
          ring.clear();
          // v0.97.7: 3 个小圆点 (circle fill, 无 arc 隐式连线 bug) — 亮=已充能, 回充格按进度变亮
          const r = btn.radius + 11;
          const step = (Math.PI * 2) / 3;
          for (let k = 0; k < 3; k++) {
            const a = -Math.PI / 2 + k * step;
            const dx = Math.cos(a) * r;
            const dy = Math.sin(a) * r;
            let alpha = k < charges ? 1 : 0.15;
            if (k === charges && charges < 3) alpha = 0.25 + 0.75 * prog; // 回充格按进度变亮
            ring.circle(dx, dy, 4).fill({ color: k < charges ? 0x55b8ff : 0xa8ddff, alpha });
          }
        }
      }
    }
  }
}
