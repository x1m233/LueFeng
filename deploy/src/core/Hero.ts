// 英雄实体 — 纯逻辑层，无 DOM 依赖
// 包含: 移动、血量、普攻、死亡/复活、技能冷却、等级
// ADR-0001: 可被 Node.js 服务器复用

import type { Vec2, Team, HeroId, HeroStats, HeroDef } from './types';
import type { InputState } from '@engine/Input';

export type HeroState = 'alive' | 'dead';

export class Hero {
  readonly id: HeroId;
  readonly team: Team;
  readonly def: HeroDef;
  readonly stats: HeroStats;

  // 位置
  pos: Vec2;
  prevPos: Vec2;
  /** 朝向 (弧度) */
  facing = 0;

  // 生命
  hp: number;
  maxHp: number;
  state: HeroState = 'alive';

  // 复活
  respawnTimer = 0;
  /** 复活时间 (秒)，随死亡次数递增 */
  respawnDuration = 5;

  // 普攻
  attackCooldown = 0;
  /** 普攻目标 (null = 无目标) */
  attackTarget: { pos: Vec2; takeDamage: (dmg: number) => void } | null = null;
  /** 攻击意图 (按住攻击键) — 供渲染层做普攻方向提示 */
  attackIntent = false;
  /** 大招瞄准中 (按住大招键) — 供渲染层显示射程/目标指示 */
  aimingUlt = false;

  // 技能冷却 [s1, s2, ult]
  skillCooldowns: [number, number, number] = [0, 0, 0];

  // 等级
  level = 1;
  xp = 0;

  // 临时状态 (工单#6 技能系统会扩展)
  shield = 0;        // 护盾值
  slowTimer = 0;     // 减速剩余时间
  slowFactor = 1;    // 减速倍率

  // 技能系统内部状态 (由 SkillExecutor 管理)
  _empoweredAttack = false;       // 强化普攻标记
  _burn: { dps: number; remaining: number } | null = null;  // 灼烧状态
  _healOverTime: { perSecond: number; remaining: number } | null = null; // 持续治疗
  _passiveDirty = true;           // 被动需要重新计算

  /** 受击回调 (供技能系统挂钩，不直接依赖 SkillExecutor 以避免循环依赖) */
  onDamaged?: (dmg: number) => void;
  /** 普攻命中回调 (音效等由入口注入) */
  onAttack?: () => void;

  constructor(def: HeroDef, team: Team, spawn: Vec2) {
    this.id = def.id;
    this.team = team;
    this.def = def;
    this.stats = { ...def.stats };
    this.pos = { ...spawn };
    this.prevPos = { ...spawn };
    this.hp = def.stats.maxHp;
    this.maxHp = def.stats.maxHp;
  }

  tick(dt: number, input: InputState): void {
    // 死亡状态: 倒计时复活
    if (this.state === 'dead') {
      this.respawnTimer -= dt;
      return;
    }

    // 保存上一帧位置
    this.prevPos.x = this.pos.x;
    this.prevPos.y = this.pos.y;

    // 记录攻击意图 (渲染层普攻方向提示用)
    this.attackIntent = input.attack;

    // 移动 (摇杆/WASD 优先)
    const moveSpeed = this.stats.moveSpeed * this.slowFactor;
    const hasMoveInput = input.moveX !== 0 || input.moveY !== 0;
    if (hasMoveInput) {
      this.pos.x += input.moveX * moveSpeed * dt;
      this.pos.y += input.moveY * moveSpeed * dt;
      this.facing = Math.atan2(input.moveY, input.moveX);
    } else if (input.attack && this.attackTarget) {
      // 王者式追击: 按住普攻自动面向目标，射程外自动走近
      const tx = this.attackTarget.pos.x - this.pos.x;
      const ty = this.attackTarget.pos.y - this.pos.y;
      const dist = Math.hypot(tx, ty);
      if (dist > 1) {
        this.facing = Math.atan2(ty, tx);
        if (dist > this.stats.attackRange) {
          this.pos.x += (tx / dist) * moveSpeed * dt;
          this.pos.y += (ty / dist) * moveSpeed * dt;
        }
      }
    }

    // 减速恢复
    if (this.slowTimer > 0) {
      this.slowTimer -= dt;
      if (this.slowTimer <= 0) this.slowFactor = 1;
    }

    // 血量回复
    if (this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + this.stats.hpRegen * dt);
    }

    // 普攻冷却
    if (this.attackCooldown > 0) this.attackCooldown -= dt;

    // 普攻: 手动攻击 — 按住攻击键且在射程内才攻击
    if (this.attackCooldown <= 0 && this.attackTarget && input.attack) {
      const dist = Math.hypot(
        this.attackTarget.pos.x - this.pos.x,
        this.attackTarget.pos.y - this.pos.y,
      );
      if (dist <= this.stats.attackRange) {
        let dmg = this.stats.attackDamage;
        // 强化普攻
        if (this._empoweredAttack) {
          dmg = Math.round(dmg * 2.0);
          this._empoweredAttack = false;
        }
        this.attackTarget.takeDamage(dmg);
        this.heal(this.stats.lifesteal);
        this.onAttack?.();
        this.attackCooldown = 1 / this.stats.attackSpeed;
      }
    }

    // 技能冷却递减
    for (let i = 0; i < 3; i++) {
      if (this.skillCooldowns[i] > 0) {
        this.skillCooldowns[i] = Math.max(0, this.skillCooldowns[i] - dt);
      }
    }
  }

  /** 受到伤害 (经过护甲减免) */
  takeDamage(amount: number): void {
    if (this.state === 'dead') return;

    // 先扣护盾
    if (this.shield > 0) {
      const absorbed = Math.min(this.shield, amount);
      this.shield -= absorbed;
      amount -= absorbed;
    }

    // 护甲减免
    const actualDamage = amount * (1 - this.stats.armor);
    this.hp -= actualDamage;

    // 受击回调 (触发被动: 张轩浩减冷却 / 武小钧燃血重算; 数值供打击感反馈)
    if (actualDamage > 0) this.onDamaged?.(Math.round(actualDamage));

    if (this.hp <= 0) {
      this.hp = 0;
      this.die();
    }
  }

  /** 治疗 */
  heal(amount: number): void {
    if (this.state === 'dead') return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    this._passiveDirty = true; // 血量变化影响武小钧燃血被动
  }

  /** 死亡 */
  die(): void {
    this.state = 'dead';
    this.respawnTimer = this.respawnDuration;
    this.respawnDuration = Math.min(15, this.respawnDuration + 2); // 递增
    this.shield = 0;
    this.slowTimer = 0;
    this.slowFactor = 1;
    this._burn = null;
    this._healOverTime = null;
    this._empoweredAttack = false;
    this.aimingUlt = false;
    this.attackIntent = false;
  }

  /** 复活 (就地更新坐标，保持外部 pos 引用有效) */
  respawn(pos: Vec2): void {
    this.state = 'alive';
    this.hp = this.maxHp;
    this.pos.x = pos.x;
    this.pos.y = pos.y;
    this.prevPos.x = pos.x;
    this.prevPos.y = pos.y;
    this.attackCooldown = 0;
    this.skillCooldowns = [0, 0, 0];
    this.shield = 0;
    this.slowTimer = 0;
    this.slowFactor = 1;
    this._burn = null;
    this._healOverTime = null;
    this._empoweredAttack = false;
    this.aimingUlt = false;
    this.attackIntent = false;
    this._passiveDirty = true;
    // 复活时血满, 燃血被动无加成 → 重置为基础攻击力, 避免首帧用过期数值
    this.stats.attackDamage = this.def.stats.attackDamage;
  }

  get hpRatio(): number { return this.hp / this.maxHp; }
  get isAlive(): boolean { return this.state === 'alive'; }

  /** 检查技能是否可释放 */
  canCastSkill(index: number): boolean {
    return this.state === 'alive' && this.skillCooldowns[index] <= 0;
  }

  /** 触发技能冷却 */
  startCooldown(index: number): void {
    const skill = this.def.skills[index];
    if (skill) this.skillCooldowns[index] = skill.cooldown;
  }
}
