// 技能系统 — 纯逻辑层
// 框架: SkillExecutor 管理技能释放、冷却、效果应用
// 被动: 每帧 tick 处理持续效果

import type { Hero } from './Hero';
import type { Vec2 } from './types';
import type { SummonCreateOpts } from './Summons';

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
  /** 技能 id (如 'wj-s1'): 专属特效/音效路由 (v0.93.0 加); 无则走通用原语 */
  skillId?: string;
}

/** 技能执行上下文 — 提供技能所需的游戏操作接口 */
export interface SkillContext {
  caster: Hero;
  target: Hero | null;
  /** 产生视觉效果 (供渲染层处理) */
  emitEffect: (effect: SkillEffectData) => void;
  /** 召唤物 (刘泽中幻术 v0.95.0): clone=攻击分身 / decoy=欺骗假身; 未注入=不支持 (服务器/模拟层注入) */
  emitSummon?: (opts: SummonCreateOpts) => void;
  /** 当前移动输入方向 (刘泽中二技能 v0.97.3: 逃跑方向=摇杆方向; 未注入/零向量则用英雄最后移动方向) */
  escapeDir?: Vec2;
}

/** 技能执行器 */
export class SkillExecutor {
  /** 释放技能 (direction 已废弃: 武小钧大招 v0.53.2 重做为自动锁敌, 不再使用方向; 保留参数仅为向后兼容) */
  static cast(index: number, ctx: SkillContext, _direction?: Vec2): boolean {
    const hero = ctx.caster;
    // 魅惑中不能放技能 (刘泽中幻术 v0.95.0): 模拟层先 cast 后 tick, 输入清空拦不住技能, 在唯一入口拦截
    if (hero._charmed) return false;
    if (!hero.canCastSkill(index)) return false;

    const skill = hero.def.skills[index];
    if (!skill || skill.type === 'passive') return false;

    // 执行技能
    const success = this.execute(index, ctx);
    if (success) {
      // 刘泽中二技能充能制 (v0.97.6): 永不走 CD, 回充靠逐格计时器 (每 4s 补 1 格)
      const chargeSkill = hero.id === 'liuzezhong' && index === 1;
      if (!chargeSkill) hero.startCooldown(index);
    }
    return success;
  }

  private static execute(index: number, ctx: SkillContext): boolean {
    const hero = ctx.caster;
    const target = ctx.target;

    switch (hero.id) {
      case 'wuxiaojun':
        return this.executeWuxiaojun(index, hero, target, ctx);
      case 'zhangxuanhao':
        return this.executeZhangxuanhao(index, hero, target, ctx);
      case 'huyufan':
        return this.executeHuyufan(index, hero, target, ctx);
      case 'wanghaozhe':
        return this.executeWanghaozhe(index, hero, target, ctx);
      case 'liuzezhong':
        return this.executeLiuzezhong(index, hero, target, ctx);
      default:
        return false;
    }
  }

  // --- 武小钧 技能 ---

  private static executeWuxiaojun(index: number, hero: Hero, target: Hero | null, ctx: SkillContext): boolean {
    switch (index) {
      case 0: { // 掠影疾冲: 向前冲刺 200px，路径上造成 100 伤害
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

        ctx.emitEffect({ type: 'dash', pos: { ...hero.pos }, color: 0xff6a00, team: hero.team, duration: 0.3, skillId: 'wj-s1' });
        return true;
      }
      case 1: { // 瞬锋淬势: 下次普攻 +50% 伤害 + 灼烧 (视觉反馈: 英雄身上出现火环)
        hero._empoweredAttack = true;
        return true;
      }
      case 2: { // 蚀骨羁敌: 自动锁敌, 范围内必中 (v0.53.2 重做, 抛弃方向扇形机制)
        const radius = 220;
        if (!target || !target.isAlive) return false;

        const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
        // 射程外不打: 不消耗冷却, 灰圈提示
        if (dist > radius) {
          ctx.emitEffect({ type: 'aoe-burst', pos: { ...hero.pos }, radius: 36, color: 0x888888, team: hero.team, duration: 0.3 });
          return false;
        }

        // 从英雄脚下朝目标喷出火浪 + 目标身上持续火苗
        const tl = dist || 1;
        ctx.emitEffect({
          type: 'wave', pos: { ...hero.pos }, radius, color: 0xff4400, team: hero.team, duration: 0.5, skillId: 'wj-ult',
          direction: { x: (target.pos.x - hero.pos.x) / tl, y: (target.pos.y - hero.pos.y) / tl },
        });
        ctx.emitEffect({ type: 'burn', pos: { ...target.pos }, color: 0xff4400, team: hero.team, duration: 2, skillId: 'wj-ult' });

        // v0.51.0: 目标有护盾时 50% 概率完全抵抗大招
        if (target.tryResistUlt()) {
          ctx.emitEffect({ type: 'shield', pos: { ...target.pos }, color: 0x60a060, team: target.team, duration: 0.6 });
          return true; // 消耗冷却, 但目标完全抵抗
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
      case 0: { // 磐石重击: 范围 120 伤害 + 减速 + 减大招 20% CD (v0.51.0)
        const radius = 120;
        if (target && target.isAlive) {
          const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
          if (dist < radius) {
            target.takeDamage(120); // v0.51.0: 60 → 80 → 120
            this.applySlow(target, 0.7, 2); // 减速 30%
          }
        }
        // 减少大招冷却 20% (v0.51.0)
        if (hero.skillCooldowns[2] > 0) {
          hero.skillCooldowns[2] *= 0.8;
        }
        ctx.emitEffect({ type: 'ground-slam', pos: { ...hero.pos }, radius, color: 0x8a5a30, team: hero.team, duration: 0.5, skillId: 'zx-s1' });
        return true;
      }
      case 1: { // 坚韧护盾: 150 护盾(不可叠加, 重置) + 2倍加速 3 秒 + 50% 抗大招 (v0.51.0 重做)
        hero.shield = hero.shieldMax; // 重置护盾, 不叠加
        hero.speedBuffFactor = 2;
        hero.speedBuffTimer = 3;
        ctx.emitEffect({ type: 'shield', pos: { ...hero.pos }, color: 0x60a060, team: hero.team, duration: 0.5, skillId: 'zx-s2' });
        return true;
      }
      case 2: { // 大地回春: 持续治疗 100/s × 4s (v0.51.0: 30→100 加强续航对抗武小钧灼烧)
        hero._healOverTime = { perSecond: 100, remaining: 4 };
        ctx.emitEffect({ type: 'heal', pos: { ...hero.pos }, color: 0x40ff60, team: hero.team, duration: 5, skillId: 'zx-ult' });
        return true;
      }
      default:
        return false;
    }
  }

  // --- 胡宇帆 技能 ---

  private static executeHuyufan(index: number, hero: Hero, target: Hero | null, ctx: SkillContext): boolean {
    switch (index) {
      case 0: { // 击退弹: 90 伤害 + 击退 120px (反突进核心, 打断武小钧连招)
        if (!target || !target.isAlive) return false;
        const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
        if (dist > 400) return false; // 射程外不消耗冷却
        target.takeDamage(90);
        // 沿 hero→target 方向击退 (边界由 sim/客户端 clamp 兜住)
        const dx = target.pos.x - hero.pos.x;
        const dy = target.pos.y - hero.pos.y;
        const tl = dist || 1;
        target.pos.x += (dx / tl) * 120;
        target.pos.y += (dy / tl) * 120;
        ctx.emitEffect({ type: 'wave', pos: { ...hero.pos }, radius: 120, color: 0xffc84a, team: hero.team, duration: 0.4, skillId: 'hyf-s1', direction: { x: dx / tl, y: dy / tl } });
        return true;
      }
      case 1: { // 疾风骤雨: 攻速 +35% 移速 +30% 3s (v0.60 平衡: 攻速 50%→35%, 降爆发)
        hero.attackSpeedBuffFactor = 1.35;
        hero.attackSpeedBuffTimer = 3;
        hero.speedBuffFactor = 1.3;
        hero.speedBuffTimer = 3;
        ctx.emitEffect({ type: 'dash', pos: { ...hero.pos }, color: 0xffc84a, team: hero.team, duration: 0.4, skillId: 'hyf-s2' });
        return true;
      }
      case 2: { // 致命狙击: 自动锁敌, 210 伤害 + 减速 50% 3s (v0.60 平衡: 260→210, 收窄斩杀线)
        const radius = 400;
        if (!target || !target.isAlive) return false;
        const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
        if (dist > radius) return false; // 射程外不消耗冷却
        target.takeDamage(210);
        this.applySlow(target, 0.5, 3);
        ctx.emitEffect({ type: 'aoe-burst', pos: { ...target.pos }, radius: 46, color: 0xffc84a, team: hero.team, duration: 0.4, skillId: 'hyf-ult' });
        return true;
      }
      default:
        return false;
    }
  }

  // --- 王浩哲 技能 (v0.72.8 移植自 Rust skills.rs, 单机 TS 模拟还原) ---

  private static executeWanghaozhe(index: number, hero: Hero, target: Hero | null, ctx: SkillContext): boolean {
    switch (index) {
      case 0: { // 影袭(平衡 B 0.73.0): 连续穿插 4 段 × 100px, 每段判距 130 造成 40 伤害 (原 5×50=250)
        if (!target || !target.isAlive) return false;
        const dx = target.pos.x - hero.pos.x;
        const dy = target.pos.y - hero.pos.y;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        let hit = false;
        for (let i = 0; i < 4; i++) {
          hero.pos.x += ux * 100;
          hero.pos.y += uy * 100;
          if (target.isAlive) {
            const d = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
            if (d < 130) {
              target.takeDamage(40);
              hit = true;
            }
          }
        }
        if (hit) {
          ctx.emitEffect({ type: 'slash', pos: { ...target.pos }, color: 0x9a5aff, team: hero.team, duration: 0.3, skillId: 'whz-s1' });
        }
        return true;
      }
      case 1: { // 破军斩(平衡 B 0.73.0): 射程 200, <20% 直接斩杀, <30% 削到 10%, 其余 140
        if (!target || !target.isAlive) return false;
        const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
        if (dist > 200) return false;
        const ratio = target.hp / target.maxHp;
        if (ratio < 0.2) {
          target.takeTrueDamage(target.hp); // 直接斩杀 (无视护甲/护盾; 此前 takeDamage(hp) 会被护甲减免导致带甲目标剩血不死)
        } else if (ratio < 0.3) {
          target.hp = target.maxHp * 0.1; // 削到 10% 血
          target.onDamaged?.(Math.round(target.hp), 'hit');
        } else {
          target.takeDamage(140);
        }
        ctx.emitEffect({ type: 'slash', pos: { ...target.pos }, color: 0x9a5aff, team: hero.team, duration: 0.4, skillId: 'whz-s2' });
        return true;
      }
      case 2: { // 绝影(平衡 B 0.73.0): 瞬移至目标身后 60px + 攻速 1.4×1.5s + 隐身 1.5s (原 1.6×3s 完全无敌)
        if (!target || !target.isAlive) return false;
        const dx = target.pos.x - hero.pos.x;
        const dy = target.pos.y - hero.pos.y;
        const len = Math.hypot(dx, dy) || 1;
        hero.pos.x = target.pos.x - (dx / len) * 60;
        hero.pos.y = target.pos.y - (dy / len) * 60;
        hero.facing = Math.atan2(dy, dx);
        hero.attackSpeedBuffFactor = 1.4;
        hero.attackSpeedBuffTimer = 1.5;
        hero.invisible = true;
        hero.invisibleTimer = 1.5;
        ctx.emitEffect({ type: 'dash', pos: { ...hero.pos }, color: 0x9a5aff, team: hero.team, duration: 0.4, skillId: 'whz-ult' });
        return true;
      }
      default:
        return false;
    }
  }

  // --- 刘泽中 技能 (v0.95.0 魅惑型幻术: 分身/假身/魅惑) ---

  private static executeLiuzezhong(index: number, hero: Hero, target: Hero | null, ctx: SkillContext): boolean {
    switch (index) {
      case 0: { // 幻影分身: 召唤 1 分身 (本体 50% 攻击, 5s) 自动攻击当前目标
        ctx.emitSummon?.({ kind: 'clone', pos: { ...hero.pos }, life: 5, damageRatio: 0.5 });
        ctx.emitEffect({ type: 'aoe-burst', pos: { ...hero.pos }, radius: 30, color: 0x55b8ff, team: hero.team, duration: 0.4, skillId: 'lzz-s1' });
        return true;
      }
      case 1: { // 诱饵幻象 (v0.97.4 定稿): 原地假身 (5s, 受击 3 次) + 本体瞬间位移到摇杆方向脱身
        // 位移方向: 摇杆当前方向 → 最后移动方向 → 面向反方向 (兜底); 充能 3 次可连放
        ctx.emitSummon?.({ kind: 'decoy', pos: { ...hero.pos }, life: 5, damageRatio: 0, hitsLeft: 3 });
        const ex = ctx.escapeDir?.x || hero._lzzLastMoveX || 0;
        const ey = ctx.escapeDir?.y || hero._lzzLastMoveY || 0;
        if (ex === 0 && ey === 0) {
          hero.pos.x -= Math.cos(hero.facing) * 140;
          hero.pos.y -= Math.sin(hero.facing) * 140;
        } else {
          const len = Math.hypot(ex, ey) || 1;
          hero.pos.x += (ex / len) * 140;
          hero.pos.y += (ey / len) * 140;
          hero.facing = Math.atan2(ey, ex);
        }
        if (hero._lzzCharges > 0) hero._lzzCharges--;
        ctx.emitEffect({ type: 'dash', pos: { ...hero.pos }, color: 0x55b8ff, team: hero.team, duration: 0.3, skillId: 'lzz-s2' });
        return true;
      }
      case 2: { // 魅影乱舞: 魅惑目标 1.5s (不能攻击/放技能, 被牵着走向自己) + 召唤 2 分身 (40% 攻击, 6s) 围攻
        // 射程 450 限制 (超出不打不耗冷却, 避免全图硬控过强)
        if (!target || !target.isAlive) return false;
        const dist = Math.hypot(target.pos.x - hero.pos.x, target.pos.y - hero.pos.y);
        if (dist > 450) return false;
        target._charmed = true;
        target._charmedTimer = 1.5;
        target._charmSource = hero;
        target._charmPos = { x: hero.pos.x, y: hero.pos.y };
        ctx.emitSummon?.({ kind: 'clone', pos: { x: hero.pos.x - 60, y: hero.pos.y }, life: 6, damageRatio: 0.4 });
        ctx.emitSummon?.({ kind: 'clone', pos: { x: hero.pos.x + 60, y: hero.pos.y }, life: 6, damageRatio: 0.4 });
        ctx.emitEffect({ type: 'aoe-burst', pos: { ...hero.pos }, radius: 60, color: 0x55b8ff, team: hero.team, duration: 0.6, skillId: 'lzz-ult' });
        return true;
      }
      default:
        return false;
    }
  }

  // --- 状态效果 ---

  static applyBurn(target: Hero, dps: number, duration: number): void {
    target._burn = { dps, remaining: duration, displayTimer: 0.1 };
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
      // v0.53.6: 灼烧伤害每帧施加 (silent=不触发顿帧/白闪/震动/音效)
      hero.takeDamage(hero._burn.dps * dt, 'silent');
      if (!hero.isAlive) return; // 灼烧致死: die() 已清空 _burn, 结束本帧处理
      hero._burn.remaining -= dt;
      // 灼烧伤害数字: 每 0.1 秒弹一个 (dps*0.1, 仅数字不触发命中反馈)
      hero._burn.displayTimer -= dt;
      if (hero._burn.displayTimer <= 0) {
        hero._burn.displayTimer = 0.1;
        hero.onDamaged?.(Math.max(1, Math.round(hero._burn.dps * 0.1)), 'dot');
      }
      if (hero._burn.remaining <= 0) hero._burn = null;
    }

    // 持续治疗
    if (hero._healOverTime) {
      hero.heal(hero._healOverTime.perSecond * dt);
      hero._healOverTime.remaining -= dt;
      if (hero._healOverTime.remaining <= 0) hero._healOverTime = null;
    }

    // 被动: 噬血 (武小钧) — 血量越低攻击力越高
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
