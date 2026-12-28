// 英雄实体 — 纯逻辑层，无 DOM 依赖
// 包含: 移动、血量、普攻、死亡/复活、技能冷却、等级
// ADR-0001: 可被 Node.js 服务器复用

import type { Vec2, Team, HeroStats, HeroDef } from './types';
import type { InputState } from '@engine/Input';
import { SkillExecutor } from './Skills'; // 仅调用静态方法; Skills 只 type-import Hero → 无运行时循环依赖

export type HeroState = 'alive' | 'dead';

/**
 * 伤害种类 (v0.53.6):
 * - hit:    瞬发伤害 (普攻/技能命中) — 完整反馈: 伤害数字 + 白闪 + 音效 + 震动 + 命中顿帧
 * - dot:    持续伤害 (灼烧) — 仅显示伤害数字, 不触发命中反馈
 * - silent: 完全静默 (无敌/系统伤害) — 不显示数字也不触发反馈
 */
export type DamageKind = 'hit' | 'dot' | 'silent';

export class Hero {
  readonly id: string;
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
  /** v1.2.7 K·D 统计: 本局被击杀次数 (每次死亡+1, 跨复活累计) */
  deaths = 0;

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

  // 魅惑状态 (刘泽中幻术 v0.95.0): 被魅惑时不能攻击/放技能, 被牵着走向施法者
  _charmed = false;
  _charmedTimer = 0;
  /** 魅惑者引用 (tick 实时追踪其位置, 施法者走位时目标跟着走) */
  _charmSource: Hero | null = null;
  /** 魅惑目标位置 (由 _charmSource 实时刷新, 渲染层读) */
  _charmPos: { x: number; y: number } | null = null;
  /** 召唤物伤害加成 (刘泽中被动「幻心」: 分身/假身在场 +12%), 由模拟层维护 */
  _summonBonus = 0;
  // 二技能充能/位移 (刘泽中 v0.97.6): 充能 3 次, 每次向摇杆方向瞬间位移脱身; 每 4s 逐格回充
  _lzzCharges = 3;
  /** 回充计时 (秒; 每 CHARGE_SECONDS 补 1 格, 最多 3) */
  _lzzChargeTimer = 0;
  /** 最后移动方向 (模拟层记录, 无摇杆时二技能默认向此方向位移) */
  _lzzLastMoveX = 0;
  _lzzLastMoveY = 0;

  // 等级
  level = 1;
  xp = 0;

  // 临时状态 (工单#6 技能系统会扩展)
  shield = 0;        // 护盾值
  /** 护盾上限 (用于渲染归一化, 与二技能护盾值同步) */
  shieldMax = 500;
  slowTimer = 0;     // 减速剩余时间
  slowFactor = 1;    // 减速倍率
  speedBuffTimer = 0;  // 加速剩余时间 (v0.50.0 张轩浩二技能)
  speedBuffFactor = 1; // 加速倍率 (1=无加成, 2=两倍速)
  /** 攻速加成剩余时间 (胡宇帆疾风骤雨) */
  attackSpeedBuffTimer = 0;
  /** 攻速倍率 (1=无加成, 1.35=疾风骤雨) */
  attackSpeedBuffFactor = 1;
  /** 复活无敌 (v0.51.0): 2 秒无敌 + 1.2 倍移速 */
  invincible = false;
  invincibleTimer = 0;
  /** 隐身 (王浩哲大招): 渲染透明 + 无敌 (wasm 快照同步镜像) */
  invisible = false;
  /** 隐身剩余时间 (v0.72.8 单机 TS 模拟: 绝影隐身 1.5s 后自动解除 (平衡 B 0.73.0)) */
  invisibleTimer = 0;

  // 技能系统内部状态 (由 SkillExecutor 管理)
  _empoweredAttack = false;       // 强化普攻标记
  _burn: { dps: number; remaining: number; displayTimer: number } | null = null;  // 灼烧状态 (displayTimer: 伤害数字弹出节流, v0.53.6)
  _healOverTime: { perSecond: number; remaining: number } | null = null; // 持续治疗
  _passiveDirty = true;           // 被动需要重新计算

  /** 受击回调 (供技能系统挂钩，不直接依赖 SkillExecutor 以避免循环依赖) */
  onDamaged?: (dmg: number, kind: DamageKind) => void;
  /** 普攻命中回调 (音效等由入口注入) */
  onAttack?: (empowered?: boolean) => void;
  /** 掩体 LOS 检测 (v0.75.0): 普攻发射点→目标 线段是否被掩体截断; 未注入=不检测 */
  losBlocked?: (ax: number, ay: number, bx: number, by: number) => boolean;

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

    // 魅惑 (刘泽中幻术 v0.95.0): 不能攻击/放技能, 被牵着走向施法者; 输入全部改由魅惑主导
    if (this._charmedTimer > 0) {
      this._charmedTimer -= dt;
      if (this._charmedTimer <= 0) {
        this._charmed = false;
        this._charmSource = null;
        this._charmPos = null;
      } else {
        // 实时追踪施法者位置 (施法者走位时目标跟着走)
        if (this._charmSource) this._charmPos = this._charmSource.pos;
        if (this._charmPos) {
          const dx = this._charmPos.x - this.pos.x;
          const dy = this._charmPos.y - this.pos.y;
          const d = Math.hypot(dx, dy);
          if (d > 1) {
            const spd = this.stats.moveSpeed * this.slowFactor * this.speedBuffFactor;
            this.pos.x += (dx / d) * spd * dt;
            this.pos.y += (dy / d) * spd * dt;
            this.facing = Math.atan2(dy, dx);
          }
        }
      }
      // 魅惑期间: 输入置空 (禁攻击/技能/自由移动)
      input = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
    }

    // 保存上一帧位置
    this.prevPos.x = this.pos.x;
    this.prevPos.y = this.pos.y;

    // 记录攻击意图 (渲染层普攻方向提示用)
    this.attackIntent = input.attack;

    // 移动 (摇杆/WASD 优先) — 减速与加速叠加
    const moveSpeed = this.stats.moveSpeed * this.slowFactor * this.speedBuffFactor;
    const hasMoveInput = input.moveX !== 0 || input.moveY !== 0;
    if (hasMoveInput) {
      this._lzzLastMoveX = input.moveX; // 记忆最后移动方向 (二技能无摇杆时默认逃向)
      this._lzzLastMoveY = input.moveY;
      this.pos.x += input.moveX * moveSpeed * dt;
      this.pos.y += input.moveY * moveSpeed * dt;
      this.facing = Math.atan2(input.moveY, input.moveX);
    } else if (input.attack && this.attackTarget) {
      // 自动追击: 按住普攻自动面向目标，射程外自动走近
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

    // 加速恢复 (v0.50.0)
    if (this.speedBuffTimer > 0) {
      this.speedBuffTimer -= dt;
      if (this.speedBuffTimer <= 0) this.speedBuffFactor = 1;
    }

    // 攻速恢复 (胡宇帆疾风骤雨)
    if (this.attackSpeedBuffTimer > 0) {
      this.attackSpeedBuffTimer -= dt;
      if (this.attackSpeedBuffTimer <= 0) this.attackSpeedBuffFactor = 1;
    }

    // 无敌恢复 (v0.51.0: 复活 2 秒无敌, 期间移速 1.2x)
    if (this.invincibleTimer > 0) {
      this.invincibleTimer -= dt;
      if (this.invincibleTimer <= 0) {
        this.invincible = false;
        // 无敌移速加成随无敌结束而结束
        this.speedBuffFactor = 1;
        this.speedBuffTimer = 0;
      }
    }

    // 隐身恢复 (v0.72.8 王浩哲绝影: 隐身 1.5s 完全无敌 (平衡 B 0.73.0))
    if (this.invisibleTimer > 0) {
      this.invisibleTimer -= dt;
      if (this.invisibleTimer <= 0) this.invisible = false;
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
        // v0.75.0 掩体 LOS: 发射点→目标 被掩体截断则普攻不命中 (不消耗强化/不触发命中回调)
        if (this.losBlocked && this.losBlocked(this.pos.x, this.pos.y, this.attackTarget.pos.x, this.attackTarget.pos.y)) {
          this.attackCooldown = 1 / (this.stats.attackSpeed * this.attackSpeedBuffFactor);
          return;
        }
        let dmg = this.stats.attackDamage;
        // 强化普攻
        let wasEmpowered = false;
        if (this._empoweredAttack) {
          dmg = Math.round(dmg * 2.0);
          this._empoweredAttack = false;
          wasEmpowered = true;
        }
        // 被动: 猎杀 (王浩哲) — 普攻 +20% 伤害 (对齐 Rust heroes.rs)
        if (this.id === 'wanghaozhe') {
          dmg = Math.round(dmg * 1.2);
        }
        // 被动: 幻心 (刘泽中) — 分身/假身在场时本体 +12% 伤害 (v0.95.0)
        if (this._summonBonus > 0) {
          dmg = Math.round(dmg * (1 + this._summonBonus));
        }
        this.attackTarget.takeDamage(dmg);
        this.heal(this.stats.lifesteal);
        this.onAttack?.(wasEmpowered);
        // 被动: 猎手本能 (胡宇帆) — 普攻命中后移速 +15% 2s (疾风骤雨中不覆盖, 避免把 1.3 降成 1.15)
        if (this.id === 'huyufan' && this.speedBuffFactor <= 1.15) {
          this.speedBuffFactor = 1.15;
          this.speedBuffTimer = 2;
        }
        this.attackCooldown = 1 / (this.stats.attackSpeed * this.attackSpeedBuffFactor);
      }
    }

    // 技能冷却递减
    for (let i = 0; i < 3; i++) {
      if (this.skillCooldowns[i] > 0) {
        this.skillCooldowns[i] = Math.max(0, this.skillCooldowns[i] - dt);
      }
    }
    // 刘泽中二技能逐格回充 (v0.97.6): 每 4s 补 1 格, 最多 3 格 (不是 CD 到了一次满)
    if (this.id === 'liuzezhong' && this._lzzCharges < 3) {
      this._lzzChargeTimer += dt;
      const sec = this.def.skills[1]?.cooldown || 4; // 4s/格
      while (this._lzzChargeTimer >= sec && this._lzzCharges < 3) {
        this._lzzChargeTimer -= sec;
        this._lzzCharges++;
      }
    }
  }

  /**
   * 受到伤害 (经过护甲减免)
   * @param kind 伤害种类 (v0.53.6):
   *   - hit:    完整反馈 (数字 + 顿帧/白闪/震动/音效)
   *   - dot:    仅伤害数字, 不触发命中反馈 (灼烧用, 避免顿帧冻结模拟)
   *   - silent: 完全静默 (无数字无反馈)
   */
  takeDamage(amount: number, kind: DamageKind = 'hit'): void {
    // v0.72.8: 隐身期间完全无敌 (王浩哲绝影 1.5s)
    if (this.state === 'dead' || this.invincible || this.invisible) return;
    let reported = 0;
    let hasHit = false;

    // v0.51.0 护盾重做: 护盾存在时, 护盾掉 1.5x, 血量掉 0.5x (同步损耗)
    if (this.shield > 0) {
      const shieldDamage = amount * 1.5;
      const hpDamage = amount * 0.5;
      this.shield = Math.max(0, this.shield - shieldDamage);
      // 护盾未穿透时血量仍按 0.5x 掉 (与血条磨损同步)
      const actualHpDamage = hpDamage * (1 - this.stats.armor);
      this.hp -= actualHpDamage;
      if (actualHpDamage > 0) { reported = Math.round(actualHpDamage); hasHit = true; }
    } else {
      // 无护盾: 正常护甲减免
      const actualDamage = amount * (1 - this.stats.armor);
      this.hp -= actualDamage;
      if (actualDamage > 0) { reported = Math.round(actualDamage); hasHit = true; }
    }
    if (hasHit && kind !== 'silent') this.onDamaged?.(reported, kind);
    this.finishDamage(kind);
  }

  /** 真实伤害 / 处决 (无视护甲与护盾; 斩杀类技能用): 仍遵守 死亡 / 无敌 / 隐身 保护 */
  takeTrueDamage(amount: number, kind: DamageKind = 'hit'): void {
    if (this.state === 'dead' || this.invincible || this.invisible) return;
    const actual = Math.max(0, amount);
    this.hp -= actual;
    if (actual > 0 && kind !== 'silent') this.onDamaged?.(Math.round(actual), kind);
    this.finishDamage(kind);
  }

  /** 伤害结算收尾: 死亡判定 / 噬血脏位 / 张轩浩「不屈」受击减冷却 (所有伤害入口共用) */
  private finishDamage(kind: DamageKind): void {
    if (this.hp <= 0) {
      this.hp = 0;
      this.deaths++; // v1.2.7 K·D 统计: 记录死亡数 (每次致死仅计一次)
      this.die();
      return;
    }
    this._passiveDirty = true; // 血量变化影响武小钧噬血被动 (纯受伤同样要重算, 此前只在 heal 置位)
    if (kind === 'hit') SkillExecutor.onTakeDamage(this); // 张轩浩被动「不屈」: 受击减全部冷却 0.5s (此前 onTakeDamage 无调用点)
  }

  /** v0.51.0 大招抵抗判定: 有护盾时 50% 概率完全抵抗敌方大招 */
  tryResistUlt(): boolean {
    if (this.shield > 0 && Math.random() < 0.5) return true;
    return false;
  }

  /** 治疗 */
  heal(amount: number): void {
    if (this.state === 'dead') return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    this._passiveDirty = true; // 血量变化影响武小钧噬血被动
  }

  /** 死亡 */
  die(): void {
    this.state = 'dead';
    this.respawnTimer = this.respawnDuration;
    this.respawnDuration = Math.min(15, this.respawnDuration + 2); // 递增
    this.shield = 0;
    this.slowTimer = 0;
    this.slowFactor = 1;
    this.speedBuffTimer = 0;
    this.speedBuffFactor = 1;
    this.attackSpeedBuffTimer = 0;
    this.attackSpeedBuffFactor = 1;
    this.invincible = false;
    this.invincibleTimer = 0;
    this._burn = null;
    this._healOverTime = null;
    this._empoweredAttack = false;
    this.aimingUlt = false;
    this.attackIntent = false;
    // 死亡解除魅惑 (v0.95.0 刘泽中幻术)
    this._charmed = false;
    this._charmedTimer = 0;
    this._charmSource = null;
    this._charmPos = null;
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
    this.speedBuffTimer = 0;
    this.speedBuffFactor = 1;
    this.attackSpeedBuffTimer = 0;
    this.attackSpeedBuffFactor = 1;
    // v0.51.0: 复活 2 秒无敌 + 1.2 倍移速
    this.invincible = true;
    this.invincibleTimer = 2;
    this.speedBuffFactor = 1.2;
    this.speedBuffTimer = 2;
    this._burn = null;
    this._healOverTime = null;
    this._empoweredAttack = false;
    this.aimingUlt = false;
    this.attackIntent = false;
    this._passiveDirty = true;
    // 复活清理幻术状态 (魅惑/召唤物加成由模拟层重算, v0.95.0)
    this._charmed = false;
    this._charmedTimer = 0;
    this._charmSource = null;
    this._charmPos = null;
    this._summonBonus = 0;
    // 复活时血满, 噬血被动无加成 → 重置为基础攻击力, 避免首帧用过期数值
    this.stats.attackDamage = this.def.stats.attackDamage;
  }

  get hpRatio(): number { return this.hp / this.maxHp; }
  get isAlive(): boolean { return this.state === 'alive'; }

  /** 检查技能是否可释放 */
  canCastSkill(index: number): boolean {
    if (this.state !== 'alive') return false;
    // 刘泽中二技能充能制 (v0.97.6): 仅充能 > 0 可放; 不走 CD (回充靠逐格计时器)
    if (this.id === 'liuzezhong' && index === 1) return this._lzzCharges > 0;
    return this.skillCooldowns[index] <= 0;
  }

  /** 触发技能冷却 */
  startCooldown(index: number): void {
    const skill = this.def.skills[index];
    if (skill) this.skillCooldowns[index] = skill.cooldown;
  }
}
