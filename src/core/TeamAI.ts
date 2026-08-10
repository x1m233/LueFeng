// AI 包装层 — 可变目标 (SimpleAI 内核, 战役切换操控/波次敌人/目标集火时目标会变)
// 战役模式: 队友 AI / 敌人 AI 共用本包装 — setTarget 目标变化时重建 SimpleAI (丢弃旧状态, 避免突跳)
// 复用 SimpleAI 三层决策 (意图/状态/技能), ADR-0001 纯逻辑

import { SimpleAI, type PickupInfo } from './AI';
import type { Hero } from './Hero';
import type { AIDifficulty } from './AIState';
import { emptyInput } from './TeamSim';
import type { NetInput } from './TeamSim';

/** AI 控制的英雄 (队友或敌人): 目标可变, 每帧喂血包快照 */
export class TeamAI {
  private ai: SimpleAI | null = null;
  private currentTarget: Hero | null = null;

  constructor(
    private hero: Hero,
    private difficulty: AIDifficulty = 'normal',
  ) {}

  /** 更新目标 (目标变化时重建 SimpleAI; null = 无目标停手) */
  setTarget(target: Hero | null): void {
    if (target === this.currentTarget) return;
    this.currentTarget = target;
    this.ai = target ? new SimpleAI(this.hero, target, this.difficulty) : null;
  }

  get target(): Hero | null {
    return this.currentTarget;
  }

  /** 血包只读快照 (让包过滤由调用方在喂入前处理) */
  setPickups(list: PickupInfo[]): void {
    this.ai?.setPickups(list);
  }

  /** 计算本帧输入 (无目标 = 空输入) */
  getInput(dt: number): NetInput {
    if (!this.ai) return emptyInput();
    const s = this.ai.getInput(dt);
    return {
      moveX: s.moveX,
      moveY: s.moveY,
      skill1: s.skill1,
      skill2: s.skill2,
      skillUlt: s.skillUlt,
      attack: s.attack,
    };
  }
}
