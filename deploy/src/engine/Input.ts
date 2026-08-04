// 输入系统 — 收集玩家操作，生成 InputState
// 支持触屏虚拟摇杆 + 键盘 (WASD)
// 手感大于天: 输入零延迟，每帧轮询而非事件驱动

import { Container, Graphics } from 'pixi.js';

/** 玩家输入状态 — 每帧由输入系统填充，供模拟层读取 */
export interface InputState {
  /** 移动方向 x (-1~1) */
  moveX: number;
  /** 移动方向 y (-1~1) */
  moveY: number;
  /** 技能 1 (小技能) */
  skill1: boolean;
  /** 技能 2 (小技能) */
  skill2: boolean;
  /** 大招 */
  skillUlt: boolean;
  /** 普攻 */
  attack: boolean;
}

export function createEmptyInput(): InputState {
  return { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
}

/**
 * 输入管理器
 * - 左半屏触控 = 虚拟摇杆 (移动)
 * - 键盘 WASD = 移动 (PC 兼容)
 * - 技能按钮由 HUD 层管理，通过 setSkill() 传入
 */
export class InputManager {
  private state: InputState = createEmptyInput();

  // 虚拟摇杆
  private joyActive = false;
  private joyStartX = 0;
  private joyStartY = 0;
  private joyRadius = 60; // 摇杆死区半径 (px)

  // 键盘
  private keys = new Set<string>();

  // 摇杆视觉
  private joyBase?: Graphics;
  private joyStick?: Graphics;
  private readonly hudLayer: Container;

  constructor(hudLayer: Container) {
    this.hudLayer = hudLayer;
    this.setupKeyboard();
  }

  /** 绑定触屏区域 (整个 canvas) */
  bindTouch(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('touchstart', this.onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', this.onTouchMove, { passive: false });
    canvas.addEventListener('touchend', this.onTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', this.onTouchEnd, { passive: false });

    // 鼠标兼容 (PC 测试)
    canvas.addEventListener('mousedown', this.onMouseDown);
    canvas.addEventListener('mousemove', this.onMouseMove);
    canvas.addEventListener('mouseup', this.onMouseUp);
  }

  /** 读取当前输入状态 (每帧调用) */
  poll(): InputState {
    // 键盘优先: 有键盘输入时覆盖摇杆
    let kx = 0, ky = 0;
    if (this.keys.has('a') || this.keys.has('arrowleft')) kx -= 1;
    if (this.keys.has('d') || this.keys.has('arrowright')) kx += 1;
    if (this.keys.has('w') || this.keys.has('arrowup')) ky -= 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) ky += 1;

    if (kx !== 0 || ky !== 0) {
      // 归一化对角线
      const len = Math.hypot(kx, ky);
      this.state.moveX = kx / len;
      this.state.moveY = ky / len;
    } else if (!this.joyActive) {
      // 无键盘输入且摇杆未激活: 清零移动 (防止键盘松开后残留导致自动走路)
      this.state.moveX = 0;
      this.state.moveY = 0;
    }
    // 否则 (摇杆激活时) moveX/moveY 已由摇杆事件设置

    return this.state;
  }

  /** HUD 技能按钮调用 */
  setSkill(key: keyof Pick<InputState, 'skill1' | 'skill2' | 'skillUlt' | 'attack'>, val: boolean): void {
    this.state[key] = val;
  }

  /**
   * 大招方向 (长按大招拖拽方向摇杆时设置)
   * null = 自动锁定最近目标释放
   */
  ultDirection: { x: number; y: number } | null = null;

  /** 每帧末清空一次性输入 (技能1/2 触发型按一帧即清；普攻/大招是按住持续的，由 keyup/touchend 清除) */
  clearTriggers(): void {
    this.state.skill1 = false;
    this.state.skill2 = false;
    // 注意: skillUlt 是持续型 (按住瞄准/松开释放)，不清除
  }

  // --- 键盘 ---

  /** 游戏相关按键 (用于阻止输入法/页面默认行为) */
  private isGameKey(k: string): boolean {
    return ['w', 'a', 's', 'd', 'j', 'k', 'r', ' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k);
  }

  private setupKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      // 输入法组合中忽略 (防止中文输入法干扰)
      if (e.isComposing) return;
      const k = e.key.toLowerCase();
      // 阻止游戏键的默认行为: 防止输入法捕获按键导致 keyup 丢失
      if (this.isGameKey(k)) e.preventDefault();
      this.keys.add(k);
      if (k === 'j') this.state.skill1 = true;
      if (k === 'k') this.state.skill2 = true;
      if (k === 'r') this.state.skillUlt = true; // 大招持续按住 (瞄准)
      if (k === ' ') { this.state.attack = true; }
    });
    window.addEventListener('keyup', (e) => {
      if (e.isComposing) return;
      const k = e.key.toLowerCase();
      this.keys.delete(k);
      // 攻击是按住持续的 (手动普攻)，松开即停
      if (k === ' ') this.state.attack = false;
      // 大招按住瞄准，松开释放
      if (k === 'r') this.state.skillUlt = false;
    });

    // 窗口失焦时清空按键，防止幽灵按键导致自动走路
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.state.moveX = 0;
      this.state.moveY = 0;
      this.state.attack = false;
      this.state.skillUlt = false;
      this.joyActive = false;
      this.hideJoystick();
    });
  }

  // --- 触屏摇杆 ---
  // 用触摸点 ID 跟踪摇杆，避免右手技能/普攻与左手摇杆互相干扰 (多指操作)

  /** 摇杆对应的触摸点 ID (null = 摇杆未激活) */
  private joyTouchId: number | null = null;

  private onTouchStart = (e: TouchEvent) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      // 左半屏新触摸且摇杆未激活: 作为摇杆
      if (t.clientX < window.innerWidth / 2 && this.joyTouchId === null) {
        this.joyTouchId = t.identifier;
        this.joyActive = true;
        this.joyStartX = t.clientX;
        this.joyStartY = t.clientY;
        this.showJoystick(this.joyStartX, this.joyStartY);
      }
    }
  };

  private onTouchMove = (e: TouchEvent) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === this.joyTouchId) {
        this.updateJoystick(t.clientX, t.clientY);
      }
    }
  };

  private onTouchEnd = (e: TouchEvent) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === this.joyTouchId) {
        this.joyTouchId = null;
        this.joyActive = false;
        this.state.moveX = 0;
        this.state.moveY = 0;
        this.hideJoystick();
      }
    }
  };

  // --- 鼠标兼容 ---

  private mouseActive = false;

  private onMouseDown = (e: MouseEvent) => {
    if (e.clientX < window.innerWidth / 2) {
      this.mouseActive = true;
      this.joyActive = true;
      this.joyStartX = e.clientX;
      this.joyStartY = e.clientY;
      this.showJoystick(e.clientX, e.clientY);
    }
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.mouseActive) return;
    this.updateJoystick(e.clientX, e.clientY);
  };

  private onMouseUp = () => {
    if (!this.mouseActive) return;
    this.mouseActive = false;
    this.joyActive = false;
    this.state.moveX = 0;
    this.state.moveY = 0;
    this.hideJoystick();
  };

  // --- 摇杆视觉 ---

  private showJoystick(x: number, y: number): void {
    if (!this.joyBase) {
      this.joyBase = new Graphics();
      this.joyStick = new Graphics();
      this.hudLayer.addChild(this.joyBase);
      this.hudLayer.addChild(this.joyStick);
    }
    this.joyBase.clear();
    this.joyBase.circle(0, 0, this.joyRadius).stroke({ width: 2, color: 0xffffff, alpha: 0.3 });
    this.joyBase.x = x;
    this.joyBase.y = y;
    this.joyBase.visible = true;

    this.joyStick!.clear();
    this.joyStick!.circle(0, 0, 20).fill({ color: 0xffffff, alpha: 0.5 });
    // Note: already using object form above
    this.joyStick!.x = x;
    this.joyStick!.y = y;
    this.joyStick!.visible = true;
  }

  private updateJoystick(x: number, y: number): void {
    let dx = x - this.joyStartX;
    let dy = y - this.joyStartY;
    const dist = Math.hypot(dx, dy);

    // 限制在摇杆半径内
    if (dist > this.joyRadius) {
      dx = (dx / dist) * this.joyRadius;
      dy = (dy / dist) * this.joyRadius;
    }

    // 归一化
    this.state.moveX = dx / this.joyRadius;
    this.state.moveY = dy / this.joyRadius;

    // 更新摇杆头位置
    if (this.joyStick) {
      this.joyStick.x = this.joyStartX + dx;
      this.joyStick.y = this.joyStartY + dy;
    }
  }

  private hideJoystick(): void {
    if (this.joyBase) this.joyBase.visible = false;
    if (this.joyStick) this.joyStick.visible = false;
  }
}
