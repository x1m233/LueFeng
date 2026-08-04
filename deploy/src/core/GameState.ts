// 游戏状态容器 — 纯逻辑层
// 当前: 简单测试实体 (圆形)，后续工单替换为完整的英雄/小兵/塔系统
// 证明固定步长循环 + 输入 + 渲染插值链路打通

import type { Simulatable } from './GameLoop';
import type { InputState } from '@engine/Input';
import type { Vec2 } from './types';

export interface TestEntity {
  pos: Vec2;       // 当前位置
  prevPos: Vec2;   // 上一帧位置 (供渲染插值)
}

export class GameState implements Simulatable {
  entity: TestEntity = {
    pos: { x: 0, y: 0 },
    prevPos: { x: 0, y: 0 },
  };

  private input: InputState;
  private speed = 300; // px/s

  constructor(input: InputState) {
    this.input = input;
  }

  tick(dt: number): void {
    // 保存上一帧位置 (渲染插值用)
    this.entity.prevPos.x = this.entity.pos.x;
    this.entity.prevPos.y = this.entity.pos.y;

    // 按输入移动
    this.entity.pos.x += this.input.moveX * this.speed * dt;
    this.entity.pos.y += this.input.moveY * this.speed * dt;
  }
}
