// 简单 AI 对手 — 纯逻辑层，无 DOM 依赖
// 决策树: 撤退 / 追击 / 普攻 / 放技能
// 削弱设计: 决策节流 (模拟人反应) + 保持距离风筝 + 防御技能延后
// ADR-0001: 可被 Node.js 服务器复用

import type { Hero } from './Hero';
import type { InputState } from '@engine/Input';

export class SimpleAI {
  /** 决策间隔 (秒) — 模拟人反应速度，避免 AI 完美操作 */
  private static readonly DECISION_INTERVAL = 0.28;

  private decisionTimer = 0;
  private cached: InputState | null = null;

  constructor(
    private hero: Hero,
    private enemy: Hero,
  ) {}

  /** 计算本帧 AI 输入 */
  getInput(dt: number): InputState {
    this.decisionTimer -= dt;
    const shouldDecide = this.decisionTimer <= 0;

    if (shouldDecide) {
      this.decisionTimer = SimpleAI.DECISION_INTERVAL;
      this.cached = this.decide();
    }

    if (!this.cached) return SimpleAI.empty();

    // 非决策帧只保留移动/普攻，技能触发位清空 (避免持续触发)
    const out = { ...this.cached };
    if (!shouldDecide) {
      out.skill1 = out.skill2 = out.skillUlt = false;
    }
    return out;
  }

  private static empty(): InputState {
    return { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
  }

  private decide(): InputState {
    const input = SimpleAI.empty();

    // 任意一方死亡: 不操作
    if (!this.hero.isAlive || !this.enemy.isAlive) return input;

    const dx = this.enemy.pos.x - this.hero.pos.x;
    const dy = this.enemy.pos.y - this.hero.pos.y;
    const dist = Math.hypot(dx, dy) || 1;
    const hpRatio = this.hero.hpRatio;
    const cds = this.hero.skillCooldowns;

    // 撤退: 血量 < 50% 且敌方在 260 内 → 拉开距离 (更早认怂)
    if (hpRatio < 0.5 && dist < 260) {
      input.moveX = -dx / dist;
      input.moveY = -dy / dist;
      // 残血才开盾自保
      if (this.hero.id === 'zhangxuanhao' && cds[1] <= 0 && hpRatio < 0.35) input.skill2 = true;
      return input;
    }

    // 追击: 离开攻击距离才移动 (保持距离风筝，不贴脸换血)
    if (dist > this.hero.stats.attackRange + 30) {
      input.moveX = dx / dist;
      input.moveY = dy / dist;
    }

    // 普攻: 射程内
    if (dist <= this.hero.stats.attackRange + 15) {
      input.attack = true;
    }

    // 技能1: 近身释放
    if (dist < 180 && cds[0] <= 0) input.skill1 = true;

    // 技能2: 武小钧=近身强化普攻; 张轩浩=残血套盾 (延迟到 45% 才开)
    if (cds[1] <= 0) {
      if (this.hero.id === 'zhangxuanhao' && hpRatio < 0.45) input.skill2 = true;
      else if (this.hero.id === 'wuxiaojun' && dist < 150) input.skill2 = true;
    }

    // 大招: 残血才放 (35% 以下，或 60% 以下贴身)
    if (cds[2] <= 0 && (hpRatio < 0.35 || (dist < 180 && hpRatio < 0.6))) {
      input.skillUlt = true;
    }

    return input;
  }
}
