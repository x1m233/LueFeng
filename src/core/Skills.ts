// 技能系统 — 纯逻辑层
// 框架: SkillExecutor 管理技能释放、冷却、效果应用
// 被动: 每帧 tick 处理持续效果

import type { Hero } from './Hero';
import type { Vec2 } from './types';

/** 技能效果类型 (供渲染层消费) */
export type SkillEffectType = 'dash' | 'slash' | 'aoe-burst' | 'ground-slam' | 'shield' | 'heal' | 'burn' | 'wave';

/** 技能视觉效果数据 */
export interface SkillEffectData {
  type: SkillEffectType;
  pos: Vec2;
  radius?: number;
  color: number;
  team: 'blue' | 'red';
  duration: number; // 秒
  /** 方向型特效 (如朝指定方向释放的火浪) */
  direction?: Vec2;
}

/** 技能执行上下文 — 提供技能所需的游戏操作接口 */
export interface SkillContext {
  caster: Hero;
  target: Hero | null;
  /** 产生视觉效果 (供渲染层处理) */
  emitEffect: (effect: SkillEffectData) => void;
}

/** 技能执行器 */
export class SkillExecutor {
  /** 释放技能 (direction 提供时按方向释放，否则自动锁定目标) */
  static cast(index: number, ctx: SkillContext, direction?: Vec2): boolean {
    const hero = ctx.caster;
    if (!hero.canCastSkill(index)) return false;

    const skill = hero.def.skills[index];
    if (!skill || skill.type === 'passive') return false;

    // 执行技能
    const success = this.execute(index, ctx, direction);
    if (success) {
      hero.startCooldown(index);
    }
    return success;
  }

  private static execute(index: number, ctx: SkillContext, direction?: Vec2): boolean {
    const hero = ctx.caster;
    const target = ctx.target;

    switch (hero.id) {
      case 'wuxiaojun':
        return this.executeWuxiaojun(index, hero, target, ctx, direction);
      case 'zhangxuanhao':
        return this.executeZhangxuanhao(index, hero, target, ctx);
      default:
        return false;
    }
  }

  // --- 武小钧 技能 ---

  private static executeWuxiaojun(index: number, hero: Hero, target: Hero | null, ctx: SkillContext, direction?: Vec2): boolean {
    switch (index) {
      case 0: { // 烈焰冲锋: 向前冲刺 200px，路径上造成 100 伤害
        const dashDist = 200;
        const dx = Math.cos(hero.facing) * dashDist;
        const dy = Math.sin(hero.facing) * dashDist;
        hero.pos.x += dx;
        hero.pos.y += dy;

        // 对路径上的敌人造成伤害
        if (target && target.isAlive) {
          const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
          if (dist < 80) {
            target.takeDamage(100);
            this.applyBurn(target, 15, 3);
          }
        }

        ctx.emitEffect({ type: 'dash', pos: { ...hero.pos }, color: 0xff6a00, team: hero.team, duration: 0.3 });
        return true;
      }
      case 1: { // 灼烧之击: 下次普攻 +50% 伤害 + 灼烧 (视觉反馈: 英雄身上出现火环)
        hero._empoweredAttack = true;
        return true;
      }
      case 2: { // 焚天烈焰: 点按=自动锁定目标; 拖拽方向=扇形命中
        const radius = 220;
        if (!target || !target.isAlive) return false;

        const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);

        if (direction) {
          // 方向模式: 目标在方向 ±60° 扇形内且射程内才命中
          const toAngle = Math.atan2(target.pos.y - hero.pos.y, target.pos.x - hero.pos.x);
          const dirAngle = Math.atan2(direction.y, direction.x);
          let delta = toAngle - dirAngle;
          while (delta > Math.PI) delta -= Math.PI * 2;
          while (delta < -Math.PI) delta += Math.PI * 2;

          if (dist > radius || Math.abs(delta) > Math.PI / 3) {
            // 方向打空: 不消耗冷却，灰圈提示
            ctx.emitEffect({ type: 'aoe-burst', pos: { ...hero.pos }, radius: 36, color: 0x888888, team: hero.team, duration: 0.3 });
            return false;
          }
          // 火浪特效沿方向展开
          ctx.emitEffect({ type: 'wave', pos: { ...hero.pos }, radius, color: 0xff4400, team: hero.team, duration: 0.5, direction: { ...direction } });
        } else {
          // 自动锁定模式
          if (dist > radius) {
            ctx.emitEffect({ type: 'aoe-burst', pos: { ...hero.pos }, radius: 36, color: 0x888888, team: hero.team, duration: 0.3 });
            return false;
          }
          // 从英雄脚下朝目标喷出火浪弧形 + 目标身上持续火苗
          const tl = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y) || 1;
          ctx.emitEffect({
            type: 'wave', pos: { ...hero.pos }, radius, color: 0xff4400, team: hero.team, duration: 0.5,
            direction: { x: (target.pos.x - hero.pos.x) / tl, y: (target.pos.y - hero.pos.y) / tl },
          });
          ctx.emitEffect({ type: 'burn', pos: { ...target.pos }, color: 0xff4400, team: hero.team, duration: 2 });
        }

        this.applyBurn(target, 120, 2); // 120/秒 × 2秒 = 240
        this.applySlow(target, 0.5, 2); // 减速 50% (仅目标)
        return true;
      }
      default:
        return false;
    }
  }

  // --- 张轩浩 技能 ---

  private static executeZhangxuanhao(index: number, hero: Hero, target: Hero | null, ctx: SkillContext): boolean {
    switch (index) {
      case 0: { // 磐石重击: 范围 60 伤害 + 减速
        const radius = 120;
        if (target && target.isAlive) {
          const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
          if (dist < radius) {
            target.takeDamage(60);
            this.applySlow(target, 0.7, 2); // 减速 30%
          }
        }
        ctx.emitEffect({ type: 'ground-slam', pos: { ...hero.pos }, radius, color: 0x8a5a30, team: hero.team, duration: 0.5 });
        return true;
      }
      case 1: { // 坚韧护盾: 获得 150 护盾
        hero.shield = 150;
        ctx.emitEffect({ type: 'shield', pos: { ...hero.pos }, color: 0x60a060, team: hero.team, duration: 0.5 });
        return true;
      }
      case 2: { // 大地回春: 持续治疗 30/s × 4s
        hero._healOverTime = { perSecond: 30, remaining: 4 };
        ctx.emitEffect({ type: 'heal', pos: { ...hero.pos }, color: 0x40ff60, team: hero.team, duration: 5 });
        return true;
      }
      default:
        return false;
    }
  }

  // --- 状态效果 ---

  static applyBurn(target: Hero, dps: number, duration: number): void {
    target._burn = { dps, remaining: duration };
  }

  static applySlow(target: Hero, factor: number, duration: number): void {
    target.slowFactor = factor;
    target.slowTimer = duration;
  }

  // --- 每帧被动/持续效果处理 ---

  static tickPassives(hero: Hero, dt: number): void {
    if (!hero.isAlive) return;

    // 灼烧
    if (hero._burn) {
      hero.takeDamage(hero._burn.dps * dt);
      if (!hero.isAlive) return; // 灼烧致死: die() 已清空 _burn, 结束本帧处理
      hero._burn.remaining -= dt;
      if (hero._burn.remaining <= 0) hero._burn = null;
    }

    // 持续治疗
    if (hero._healOverTime) {
      hero.heal(hero._healOverTime.perSecond * dt);
      hero._healOverTime.remaining -= dt;
      if (hero._healOverTime.remaining <= 0) hero._healOverTime = null;
    }

    // 被动: 燃血 (武小钧) — 血量越低攻击力越高
    if (hero.id === 'wuxiaojun' && hero._passiveDirty) {
      const hpRatio = hero.hpRatio;
      const bonus = hpRatio < 0.3 ? 1.5 : hpRatio < 0.5 ? 1.3 : hpRatio < 0.7 ? 1.15 : 1;
      hero.stats.attackDamage = Math.round(hero.def.stats.attackDamage * bonus);
      hero._passiveDirty = false;
    }
  }

  /** 标记被动需要重新计算 (血量变化时调用) */
  static markPassiveDirty(hero: Hero): void {
    if (hero.id === 'wuxiaojun') hero._passiveDirty = true;
  }

  /** 张轩浩被动: 受击减冷却 */
  static onTakeDamage(hero: Hero): void {
    if (hero.id === 'zhangxuanhao') {
      for (let i = 0; i < 3; i++) {
        if (hero.skillCooldowns[i] > 0) {
          hero.skillCooldowns[i] = Math.max(0, hero.skillCooldowns[i] - 0.5);
        }
      }
    }
  }
}
