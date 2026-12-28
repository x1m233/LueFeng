// 输入系统 — 收集玩家操作，生成 InputState
// 支持触屏虚拟摇杆 + 键盘 (WASD)
// 手感大于天: 输入零延迟，每帧轮询而非事件驱动

import { Container, Graphics, Circle } from 'pixi.js';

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
  private joyRadius = 75; // 摇杆半径 (px) — v0.90.2 默认缩小 90→75; 可自定义 (yjh-joystick-size, 60~140)
  private joySensitivity = 1.2; // 摇杆灵敏度 (0.5~2, 归一化倍率 — v0.90.2 默认提高至 1.2x)
  /** 摇杆死区比例 (半径的 %): 内圈轻触不产生移动, 防漂移/误触 (同步正式版 0.73.2) */
  private readonly joyDeadzoneRatio = 0.12;
  /** 摇杆自定义偏移 (自定义按键编辑器, localStorage yjh-joystick-offset) */
  private joyOffset = { x: 0, y: 0 };

  // 键盘
  private keys = new Set<string>();

  // 摇杆视觉
  private joyBase?: Graphics;
  private joyStick?: Graphics;
  private readonly hudLayer: Container;

  /** 编辑模式 (自定义按键编辑器): 暂停对局摇杆输入, 摇杆只用于整体拖动定位 */
  private editing = false;

  constructor(hudLayer: Container) {
    this.hudLayer = hudLayer;
    // 读取摇杆大小/灵敏度偏好 (设置面板, v0.90.1)
    try {
      const sz = Number(localStorage.getItem('yjh-joystick-size'));
      if (sz >= 60 && sz <= 140) this.joyRadius = sz;
      const sn = Number(localStorage.getItem('yjh-joystick-sensitivity'));
      if (sn >= 50 && sn <= 200) this.joySensitivity = sn / 100;
    } catch {
      /* 默认值兜底 */
    }
    // 读取自定义摇杆偏移 (自定义按键编辑器保存)
    try {
      const raw = localStorage.getItem('yjh-joystick-offset');
      if (raw) this.joyOffset = JSON.parse(raw) as { x: number; y: number };
    } catch {
      this.joyOffset = { x: 0, y: 0 };
    }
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

    // 固定摇杆: 触屏设备左下角常驻显示 (避免动态摇杆找不到)
    if (matchMedia('(pointer: coarse)').matches) {
      this.ensureJoystick();
      this.joyStartX = this.joyCenterX();
      this.joyStartY = this.joyCenterY();
      this.joyBase!.x = this.joyStartX;
      this.joyBase!.y = this.joyStartY;
      this.joyStick!.x = this.joyStartX;
      this.joyStick!.y = this.joyStartY;
      this.joyBase!.visible = true;
      this.joyStick!.visible = true;
    }
  }

  /** 固定摇杆中心 (左下角常驻 + 自定义偏移) */
  private joyCenterX(): number {
    return 100 + this.joyOffset.x;
  }
  private joyCenterY(): number {
    return window.innerHeight - 110 + this.joyOffset.y;
  }

  /** 编辑器用: 设置摇杆偏移并实时应用 (自定义按键实时生效) */
  setJoystickOffset(dx: number, dy: number): void {
    this.joyOffset = { x: dx, y: dy };
    this.layoutJoystick();
  }

  /** 编辑器用: 读取当前偏移 (保存布局) */
  getJoystickOffset(): { x: number; y: number } {
    return { ...this.joyOffset };
  }

  /** 编辑器用: 暴露摇杆容器 (拖动调整位置)
   *  返回外环 (joyBase) 作为整体拖动手柄, 并设置整圆命中区 (半径=摇杆半径),
   *  保证点摇杆任意部位都能整体拖动, 而不是只能抓内圆 */
  getJoystickContainer(): Container | null {
    if (!this.joyBase || this.joyBase.destroyed) return null;
    this.joyBase.hitArea = new Circle(0, 0, this.joyRadius);
    return this.joyBase;
  }

  /** 设置用: 重读摇杆大小/灵敏度偏好并重绘摇杆 (实时生效) */
  applyJoystickPrefs(): void {
    try {
      const sz = Number(localStorage.getItem('yjh-joystick-size'));
      if (sz >= 60 && sz <= 140) this.joyRadius = sz;
      const sn = Number(localStorage.getItem('yjh-joystick-sensitivity'));
      if (sn >= 50 && sn <= 200) this.joySensitivity = sn / 100;
    } catch {
      /* 默认值兜底 */
    }
    this.ensureJoystick();
    this.drawStickVisual();
    this.layoutJoystick();
  }

  /** 编辑器用: 设置/退出编辑模式 (暂停对局摇杆输入, 避免拖动时两套逻辑互相干扰) */
  setEditing(on: boolean): void {
    this.editing = on;
    if (on) {
      // 进入编辑: 释放残留摇杆状态
      this.joyActive = false;
      this.mouseActive = false;
      this.joyTouchId = null;
    }
  }

  /** 确保摇杆图形创建并显示 (自定义按键编辑器用, PC 编辑也可拖动) */
  ensureJoystickVisible(): void {
    this.ensureJoystick();
    this.layoutJoystick();
    this.joyBase!.visible = true;
    this.joyStick!.visible = true;
  }

  /** v0.68.5: 隐藏摇杆图形 (大厅/设置等非对局界面)
   *  触屏固定摇杆在 init 构造时就常驻画在 canvas 左下角 — 平时被大厅 overlay 盖住,
   *  切换 游戏↔设置 的过渡帧 overlay 半透明会露出 canvas → 闪现摇杆; 非对局界面必须隐藏 */
  hideJoystick(): void {
    if (this.joyBase) this.joyBase.visible = false;
    if (this.joyStick) this.joyStick.visible = false;
  }

  /** 实时把摇杆容器坐标同步为偏移 (编辑器拖动中调用)
   *  以拖动的外环为基准, 内圆跟随 → 摇杆作为整体移动键移动 */
  syncJoystickFromGfx(): void {
    if (!this.joyBase || this.joyBase.destroyed) return;
    this.joyOffset = { x: this.joyBase.x - 100, y: this.joyBase.y - (window.innerHeight - 110) };
    if (this.joyStick && !this.joyStick.destroyed) {
      this.joyStick.x = this.joyBase.x;
      this.joyStick.y = this.joyBase.y;
    }
  }

  /** 按偏移重排摇杆容器位置 */
  private layoutJoystick(): void {
    this.ensureJoystick(); // 防止僵尸引用: 先保证图形存活再定位
    if (this.joyBase) {
      this.joyBase.x = this.joyCenterX();
      this.joyBase.y = this.joyCenterY();
    }
    if (this.joyStick) {
      this.joyStick.x = this.joyCenterX();
      this.joyStick.y = this.joyCenterY();
    }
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

    // 窗口失焦/切后台时清空按键与按下状态，防止幽灵按键导致自动走路 / 按键失效
    const resetForBackground = (): void => {
      this.keys.clear();
      this.state.moveX = 0;
      this.state.moveY = 0;
      this.state.attack = false;
      this.state.skill1 = false;
      this.state.skill2 = false;
      this.state.skillUlt = false;
      this.ultDirection = null;
      this.joyActive = false;
      this.mouseActive = false;
      this.joyTouchId = null;
      this.resetJoystickHead(); // 固定摇杆常驻: 失焦仅归位不隐藏
    };
    window.addEventListener('blur', resetForBackground);
    // 移动端切后台 (切平台/切微信) 不一定派发 blur，visibilitychange 兜底
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) resetForBackground();
    });
  }

  // --- 触屏摇杆 ---
  // 用触摸点 ID 跟踪摇杆，避免右手技能/普攻与左手摇杆互相干扰 (多指操作)

  /** 摇杆对应的触摸点 ID (null = 摇杆未激活) */
  private joyTouchId: number | null = null;

  private onTouchStart = (e: TouchEvent) => {
    e.preventDefault();
    if (this.editing) return; // 编辑模式: 摇杆只用于拖动定位, 暂停对局输入
    // 每次触摸先确保摇杆图形存活 (cleanupMatch 会销毁它, 此处按需重建并常驻显示)
    this.ensureJoystick();
    for (const t of e.changedTouches) {
      // 左半屏新触摸且摇杆未激活: 作为摇杆 (固定摇杆: 中心在左下角常驻, 方向由手指相对中心计算)
      if (t.clientX < window.innerWidth / 2 && this.joyTouchId === null) {
        this.joyTouchId = t.identifier;
        this.joyActive = true;
        this.joyStartX = this.joyCenterX();
        this.joyStartY = this.joyCenterY();
        if (this.joyBase) {
          this.joyBase.x = this.joyStartX;
          this.joyBase.y = this.joyStartY;
          this.joyBase.visible = true;
          this.joyStick!.visible = true;
        }
      }
    }
  };

  private onTouchMove = (e: TouchEvent) => {
    e.preventDefault();
    if (this.editing) return;
    for (const t of e.changedTouches) {
      if (t.identifier === this.joyTouchId) {
        this.updateJoystick(t.clientX, t.clientY);
      }
    }
  };

  private onTouchEnd = (e: TouchEvent) => {
    e.preventDefault();
    if (this.editing) return;
    for (const t of e.changedTouches) {
      if (t.identifier === this.joyTouchId) {
        this.joyTouchId = null;
        this.joyActive = false;
        this.state.moveX = 0;
        this.state.moveY = 0;
        this.resetJoystickHead();
      }
    }
  };

  // --- 鼠标兼容 ---

  private mouseActive = false;

  private onMouseDown = (e: MouseEvent) => {
    if (this.editing) return;
    if (e.clientX < window.innerWidth / 2) {
      this.mouseActive = true;
      this.joyActive = true;
      this.joyStartX = this.joyCenterX();
      this.joyStartY = this.joyCenterY();
      if (this.joyBase && !this.joyBase.destroyed) {
        this.joyBase.x = this.joyStartX;
        this.joyBase.y = this.joyStartY;
      }
    }
  };

  private onMouseMove = (e: MouseEvent) => {
    if (this.editing || !this.mouseActive) return;
    this.updateJoystick(e.clientX, e.clientY);
  };

  private onMouseUp = () => {
    if (this.editing) return;
    if (!this.mouseActive) return;
    this.mouseActive = false;
    this.joyActive = false;
    this.state.moveX = 0;
    this.state.moveY = 0;
    this.resetJoystickHead();
  };

  // --- 摇杆视觉 ---

  /** 创建/重建摇杆图形 (基座+头), 固定摇杆常驻显示
   *  注意: cleanupMatch 会 removeChildren+destroy 清空 HUD 层, 摇杆图形会被销毁;
   *  这里检测「已销毁 / 已被移出场景」的僵尸引用并重建, 避免 Pixi v8 在销毁对象上
   *  设置 x/y 抛 TypeError (Cannot set properties of null) */
  private ensureJoystick(): void {
    if (!this.joyBase || this.joyBase.destroyed) {
      this.joyBase = new Graphics();
      this.joyBase.visible = false;
    }
    if (!this.joyStick || this.joyStick.destroyed) {
      this.joyStick = new Graphics();
      this.joyStick.visible = false;
    }
    // 若被移出场景 (cleanupMatch 的 removeChildren), 重新挂回 HUD 层
    if (this.joyBase.parent !== this.hudLayer) this.hudLayer.addChild(this.joyBase);
    if (this.joyStick.parent !== this.hudLayer) this.hudLayer.addChild(this.joyStick);
    this.drawStickVisual();
  }

  /** 绘制摇杆视觉 (基座外环+内圈参考, 头杆体+白描边+亮心) — v1.3.16 纯视觉增强, 不改输入 */
  private drawStickVisual(): void {
    if (this.joyBase && !this.joyBase.destroyed) {
      this.joyBase.clear();
      this.joyBase.circle(0, 0, this.joyRadius).stroke({ width: 2, color: 0xffffff, alpha: 0.3 });
      this.joyBase.circle(0, 0, this.joyRadius * 0.62).stroke({ width: 1, color: 0xffffff, alpha: 0.14 });
    }
    if (this.joyStick && !this.joyStick.destroyed) {
      const r = Math.max(14, this.joyRadius / 4.5);
      this.joyStick.clear();
      this.joyStick.circle(0, 0, r).fill({ color: 0xffffff, alpha: 0.5 });
      this.joyStick.circle(0, 0, r).stroke({ width: 2, color: 0xffffff, alpha: 0.75 });
      this.joyStick.circle(0, 0, Math.max(3, r / 3.2)).fill({ color: 0xffffff, alpha: 0.9 });
    }
  }

  /** 摇杆头归位到中心 (固定摇杆: 常驻不隐藏) */
  private resetJoystickHead(): void {
    if (this.joyStick && !this.joyStick.destroyed) {
      this.joyStick.x = this.joyStartX;
      this.joyStick.y = this.joyStartY;
    }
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

    // 死区: 内圈 (半径 12%) 不产生移动, 防手指轻触/抖动导致漂移误触 (同步正式版 0.73.2)
    const dead = this.joyRadius * this.joyDeadzoneRatio;
    const active = Math.hypot(dx, dy);
    if (active < dead) {
      this.state.moveX = 0;
      this.state.moveY = 0;
    } else {
      // 死区外归一化 (0~1), 起点从死区边缘算起 → 越出死区立即响应; 乘灵敏度 (v0.90.1)
      const range = this.joyRadius - dead;
      const norm = Math.min(1, ((active - dead) / range) * this.joySensitivity);
      this.state.moveX = (dx / active) * norm;
      this.state.moveY = (dy / active) * norm;
    }

    // 更新摇杆头位置
    if (this.joyStick && !this.joyStick.destroyed) {
      this.joyStick.x = this.joyStartX + dx;
      this.joyStick.y = this.joyStartY + dy;
    }
  }
}
