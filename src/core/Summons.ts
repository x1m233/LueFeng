// 召唤物系统 (刘泽中幻术 v0.95.0) — 分身/假身
// 分身 (clone): 攻击 owner 的当前目标 (自动追击普攻), 造成 owner 基础攻击 × damageRatio
// 假身 (decoy): 站桩幻影, 进入敌人目标候选 (骗攻击), 受击 hitsLeft 次或到期消失
// 由模拟层 (TSMatch/TeamSim) 驱动: create → tick → 事件/快照同步

import { Hero } from './Hero';
import type { Vec2 } from './types';
import type { DamageKind } from './Hero';

/** 召唤物实体 */
export interface Summon {
  hero: Hero;
  kind: 'clone' | 'decoy';
  owner: Hero;
  /** 剩余存在时间 (秒) */
  life: number;
  /** 分身攻击力比例 (如 0.5 = 本体 50%) */
  damageRatio: number;
  /** 假身剩余可承受攻击次数 (每次受击 -1, 归零消失; 分身无视) */
  hitsLeft: number;
}

export interface SummonCreateOpts {
  kind: 'clone' | 'decoy';
  pos: Vec2;
  life: number;
  damageRatio: number;
  hitsLeft?: number;
}

/**
 * 召唤物管理器 — 纯逻辑, 事件输出对齐模拟层 (T extends { type: string }: NetEvent)
 */
export class SummonManager<T extends { type: string }> {
  readonly summons: Summon[] = [];
  /** 召唤物受击上报 (分身/假身统一回调; 模拟层可接入顿帧等手感反馈, 不接入则行为不变) */
  onSummonHit?: (dmg: number, kind: DamageKind) => void;

  constructor(private events: T[]) {}

  /** 当前存在的召唤物 (含位置/血量, 供渲染镜像同步) */
  get list(): Summon[] {
    return this.summons;
  }

  /** 创建召唤物 (分身=可攻击的刘泽中幻影; 假身=站桩骗攻击) */
  create(owner: Hero, opts: SummonCreateOpts): void {
    const hero = new Hero(owner.def, owner.team, { x: opts.pos.x, y: opts.pos.y });
    if (opts.kind === 'clone') {
      // 分身: 普攻伤害按比例缩放 (本体基础攻击 × ratio), 攻击 owner 当前目标
      hero.stats.attackDamage = Math.max(1, Math.round(owner.def.stats.attackDamage * opts.damageRatio));
      this.hookCombat(hero, owner.team);
      this.summons.push({
        hero,
        kind: 'clone',
        owner,
        life: opts.life,
        damageRatio: opts.damageRatio,
        hitsLeft: Infinity,
      });
    } else {
      // 假身: 站桩不攻击; 受击计数 (骗 2-3 下普攻)
      const s: Summon = { hero, kind: 'decoy', owner, life: opts.life, damageRatio: 0, hitsLeft: opts.hitsLeft ?? 3 };
      hero.onDamaged = (dmg: number, kind: DamageKind) => {
        if (kind === 'hit' || kind === 'dot') {
          this.events.push({ type: 'popup', pos: { x: hero.pos.x, y: hero.pos.y }, dmg, kind, heal: false, team: hero.team } as unknown as T);
        }
        if (kind === 'hit') s.hitsLeft--;
        this.onSummonHit?.(dmg, kind); // 受击上报 (顿帧等手感反馈由模拟层接入)
      };
      this.summons.push(s);
    }
  }

  /** 每帧推进: 分身追击攻击 / 生命递减 / 假身受击 / 失效清理 (owner 死亡也消散) */
  tick(dt: number): void {
    for (const s of this.summons) {
      s.life -= dt;
      if (s.kind === 'clone') {
        // 分身: 攻击 owner 的当前目标 (目标已由模拟层设置到 owner.attackTarget)
        const t = s.owner.attackTarget;
        if (t && s.hero.isAlive) {
          s.hero.attackTarget = { pos: t.pos, takeDamage: (dmg: number) => t.takeDamage(dmg) };
        } else {
          s.hero.attackTarget = null;
        }
        s.hero.tick(dt, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: true });
      } else {
        // 假身: 站桩 (空输入不移动不攻击; 受击由 onDamaged 计数)
        s.hero.tick(dt, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false });
      }
    }
    // 清理: 生命耗尽 / 假身受击耗尽 / 分身阵亡 / owner 死亡 (移除时置 dead, 防 TeamSim 锁定幽灵召唤物)
    for (let i = this.summons.length - 1; i >= 0; i--) {
      const s = this.summons[i];
      const dead = s.life <= 0 || (s.kind === 'decoy' && s.hitsLeft <= 0) || s.hero.state === 'dead' || s.owner.state === 'dead';
      if (dead) {
        s.hero.state = 'dead';
        this.summons.splice(i, 1);
      }
    }
  }

  /** 某队伍的所有召唤物 (供敌人目标候选) */
  byTeam(team: 'blue' | 'red'): Summon[] {
    return this.summons.filter((s) => s.hero.team === team && s.hero.state !== 'dead');
  }

  /** 某英雄是否有存活召唤物 (刘泽中被动「幻心」判定) */
  hasActive(owner: Hero): boolean {
    return this.summons.some((s) => s.owner === owner && s.hero.state !== 'dead');
  }

  /** 清空全部召唤物 (对局结束/清理) */
  clear(): void {
    this.summons.length = 0;
  }

  /** 战斗事件钩子 (分身受击/出手) */
  private hookCombat(hero: Hero, team: 'blue' | 'red'): void {
    hero.onDamaged = (dmg: number, kind: DamageKind) => {
      if (kind === 'hit' || kind === 'dot') {
        this.events.push({ type: 'popup', pos: { x: hero.pos.x, y: hero.pos.y }, dmg, kind, heal: false, team } as unknown as T);
      }
      this.onSummonHit?.(dmg, kind); // 受击上报 (顿帧等手感反馈由模拟层接入)
    };
    hero.onAttack = (empowered) =>
      this.events.push({ type: 'attack', side: team === 'blue' ? 'player' : 'enemy', empowered: !!empowered } as unknown as T);
  }
}
