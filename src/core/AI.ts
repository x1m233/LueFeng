// 三层 AI 对手 — 纯逻辑层，无 DOM 依赖
// 意图层(0.5s) → 大局方向 | 状态层(0.28s) → 具体动作 | 技能层(每帧) → 时机窗口
// 核心原则: 意图层决定"打不打", 状态层决定"怎么打", 技能层决定"什么时候放"
// 血量只是输入之一, 不是唯一开关 (修复现状"血量一低就无条件躲"的 bug)
// 难度: rookie/normal/hard (缺省 normal), 叠加在所有层之上
// ADR-0001: 可被 Node.js 服务器复用

import type { Hero } from './Hero';
import type { InputState } from '@engine/Input';
import { ALL_HERO_IDS } from './types';
import type { HeroId } from './types';
import {
  distanceBand,
  healthBand,
  DIFFICULTY,
  type Intent,
  type AIDifficulty,
} from './AIState';

/** 血包只读快照 (由对局循环每帧喂入, 供抢包/守包/保命寻包) */
export interface PickupInfo {
  x: number;
  y: number;
  isSuper?: boolean;
}

/** 随机选择 AI 对手英雄 (四英雄随机, 且不等于玩家所选) */
export function randomEnemyHeroId(playerId: HeroId): HeroId {
  const others = ALL_HERO_IDS.filter((id) => id !== playerId);
  return others[Math.floor(Math.random() * others.length)];
}

/** 角度归一化到 [-PI, PI] */
function normAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class SimpleAI {
  /** 状态层评估间隔 (秒) — 意图内细分动作 */
  private static readonly STATE_INTERVAL = 0.28;

  private intentTimer = 0;
  private stateTimer = 0;
  private chaseTimer = 0;
  private intent: Intent = 'DUEL';
  private state = 'kite';
  private pickups: PickupInfo[] = [];

  constructor(
    private hero: Hero,
    private enemy: Hero,
    private difficulty: AIDifficulty = 'normal',
  ) {}

  /** 血包只读快照 (对局循环每帧喂入) */
  setPickups(list: PickupInfo[]): void {
    this.pickups = list;
  }

  /** 计算本帧 AI 输入 */
  getInput(dt: number): InputState {
    // 任意一方死亡: 不操作
    if (!this.hero.isAlive || !this.enemy.isAlive) return SimpleAI.empty();

    // 意图层: 低频率评估大局 (难度决定间隔, hard 也有真实反应延迟 ≥0.15s)
    this.intentTimer -= dt;
    if (this.intentTimer <= 0) {
      this.intentTimer = DIFFICULTY[this.difficulty].intentInterval;
      this.intent = this.evaluateIntent();
    }

    // 状态层: 中等频率细分动作
    this.stateTimer -= dt;
    if (this.stateTimer <= 0) {
      this.stateTimer = SimpleAI.STATE_INTERVAL;
      this.state = this.evaluateState();
    }

    // 技能层: 每帧按时机窗口触发
    const input = SimpleAI.empty();
    this.applyMovement(input);
    this.applySkills(input);
    return input;
  }

  private static empty(): InputState {
    return { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };
  }

  // --- 维度计算 (三层共用的每帧输入) ---

  private get dims() {
    const dx = this.enemy.pos.x - this.hero.pos.x;
    const dy = this.enemy.pos.y - this.hero.pos.y;
    const dist = Math.hypot(dx, dy) || 1;
    const R = this.hero.stats.attackRange;
    const diffPct = (this.hero.hpRatio - this.enemy.hpRatio) * 100;

    // 敌方是否在远离我方 (追击/粘人判断): 面朝偏离"朝向我的方向"超过 ~82°
    const enemyDirToMe = Math.atan2(-dy, -dx);
    const enemyFleeing = Math.abs(normAngle(this.enemy.facing - enemyDirToMe)) > Math.PI / 2.2;

    // 最近血包 + 双方谁更近 (我占优或均势才算可抢, 容差 50px)
    let nearest: { x: number; y: number; d: number } | null = null;
    for (const p of this.pickups) {
      const d = Math.hypot(p.x - this.hero.pos.x, p.y - this.hero.pos.y);
      if (!nearest || d < nearest.d) nearest = { x: p.x, y: p.y, d };
    }
    let pickupFavorMe = false;
    if (nearest) {
      const ed = Math.hypot(nearest.x - this.enemy.pos.x, nearest.y - this.enemy.pos.y);
      pickupFavorMe = nearest.d <= ed + 50;
    }

    return {
      dx,
      dy,
      dist,
      R,
      dBand: distanceBand(dist, R),
      hBand: healthBand(this.hero.hpRatio),
      eBand: healthBand(this.enemy.hpRatio),
      diffPct,
      enemyFleeing,
      nearest,
      pickupFavorMe,
      cds: this.hero.skillCooldowns,
    };
  }

  // --- 意图层: 每 intentInterval 评估一次大局 (优先级从高到低) ---

  private evaluateIntent(): Intent {
    const d = this.dims;
    const hard = this.difficulty === 'hard';

    // 1. 反杀: 敌人残血且我方能摸到 → 集火收割 (修复: X- 时自己残血也反杀, 不逃跑)
    if ((d.eBand === 'H3' || d.eBand === 'H4') && (d.dBand === 'D1' || d.dBand === 'D2')) {
      return 'REVENGE';
    }
    // hard 更激进: 敌人 H2 且贴身劣势局也收割
    if (hard && d.eBand === 'H2' && (d.dBand === 'D1' || d.dBand === 'D2') && d.diffPct < 0) {
      return 'REVENGE';
    }

    // 2. 补给: 我方残血且附近有可抢血包 (比我近或均势)
    if ((d.hBand === 'H3' || d.hBand === 'H4') && d.nearest && d.pickupFavorMe && d.nearest.d < 700) {
      return 'REPLENISH';
    }

    // 3. 撤退: 我方残血、敌健康、无包可抢 → 拉开, 绝不在劣势对拼
    if ((d.hBand === 'H3' || d.hBand === 'H4') && (d.eBand === 'H1' || d.eBand === 'H2')) {
      return 'RETREAT';
    }

    // 4. 压制: 敌残血且距离 D1~D3 → 主动压上去 (不许边缘发呆)
    if ((d.eBand === 'H3' || d.eBand === 'H4') && d.dBand !== 'D4') {
      return 'PRESSURE';
    }

    // 5. 对拼/周旋: 均势按英雄特化
    return 'DUEL';
  }

  // --- 状态层: 每 0.28s 在意图内细分具体动作 ---

  private evaluateState(): string {
    const d = this.dims;
    const isMarksman = this.hero.id === 'huyufan';
    const isBurst = this.hero.id === 'wuxiaojun';
    const isIllusion = this.hero.id === 'liuzezhong'; // 幻术师: 中距风筝 (刘泽中 v0.95.0)

    switch (this.intent) {
      case 'REVENGE':
        return d.dBand === 'D1' ? 'execute' : 'push';
      case 'PRESSURE':
        return 'push';
      case 'REPLENISH':
        return d.nearest && d.nearest.d < 60 ? 'guardPickup' : 'seekPickup';
      case 'RETREAT':
        return d.hBand === 'H4' ? 'survive' : 'disengage';
      case 'DUEL': {
        // 追击: 敌在退且够得着 → 跟进; 追超时放弃回中距 (防被风筝遛狗)
        if (d.enemyFleeing && d.dist < d.R * 2.5) {
          this.chaseTimer += SimpleAI.STATE_INTERVAL;
          if (this.chaseTimer <= DIFFICULTY[this.difficulty].chaseTimeout) return 'chase';
        } else {
          this.chaseTimer = 0;
        }
        if (isMarksman) {
          // 射手: 全程保持 D2 风筝, 被贴身拉开
          return d.dBand === 'D1' || d.dBand === 'D2' ? 'kite' : 'approach';
        }
        if (isIllusion) {
          // 幻术师 (刘泽中): 中距风筝放召唤物, 被贴身先脱身
          return d.dBand === 'D1' || d.dBand === 'D2' ? 'kite' : 'approach';
        }
        if (isBurst) {
          // 武小钧: 直奔贴脸换血
          return d.dBand === 'D1' || d.dBand === 'D2' ? 'trade' : 'approach';
        }
        // 张轩浩: 肉搏换血, 中距拉扯骗技能
        if (d.dBand === 'D1' || d.dBand === 'D2') return 'trade';
        if (d.dBand === 'D3') return 'weave';
        return 'approach';
      }
      default:
        return 'approach';
    }
  }

  // --- 移动层 (按状态层动作执行) ---

  private applyMovement(input: InputState): void {
    const d = this.dims;
    const move = (tx: number, ty: number): void => {
      const len = Math.hypot(tx, ty) || 1;
      input.moveX = tx / len;
      input.moveY = ty / len;
    };
    const toEnemy = (): void => move(d.dx, d.dy);
    const awayEnemy = (): void => move(-d.dx, -d.dy);

    switch (this.state) {
      case 'approach':
      case 'push':
      case 'execute':
      case 'chase':
        toEnemy();
        break;
      case 'trade':
        // 站桩互打: 太贴近退半步保持 D2, 够不着跟进
        if (d.dBand === 'D1') awayEnemy();
        else if (d.dBand === 'D4') toEnemy();
        else { input.moveX = 0; input.moveY = 0; }
        break;
      case 'kite':
        // 风筝: 敌贴身则退, 敌远则进, 输出带内横向走位
        if (d.dist < d.R * 0.55) awayEnemy();
        else if (d.dist > d.R + 10) toEnemy();
        else {
          input.moveX = -d.dy / d.dist;
          input.moveY = d.dx / d.dist;
        }
        break;
      case 'weave':
        // 拉扯: 进出骗技能
        if (d.dBand === 'D3') toEnemy();
        else awayEnemy();
        break;
      case 'seekPickup':
        if (d.nearest) move(d.nearest.x - this.hero.pos.x, d.nearest.y - this.hero.pos.y);
        break;
      case 'guardPickup':
        // 守包: 敌人贴近就打, 不离开血包位
        if (d.dBand === 'D1' || d.dBand === 'D2') toEnemy();
        else { input.moveX = 0; input.moveY = 0; }
        break;
      case 'disengage':
        awayEnemy();
        break;
      case 'survive':
        // 保命: 朝血包方向退, 不裸奔
        if (d.nearest) move(d.nearest.x - this.hero.pos.x, d.nearest.y - this.hero.pos.y);
        else awayEnemy();
        break;
      default:
        break;
    }

    // 普攻: 射程内站桩输出
    if (d.dist <= d.R + 15) input.attack = true;
  }

  // --- 技能层: 每帧时机窗口触发 (保命 > 斩杀 > 换血增益 > 消耗, 禁止空放) ---

  private applySkills(input: InputState): void {
    const d = this.dims;
    const cds = d.cds;
    const hard = this.difficulty === 'hard';
    const canKill = d.eBand === 'H3' || d.eBand === 'H4';          // 敌人可斩杀
    const desperate = d.hBand === 'H4';                            // 濒死
    const inCombat = d.dBand === 'D1' || d.dBand === 'D2';         // 摸得到

    // 大招双用途: 保命(濒死被贴身) > 斩杀(敌残且摸得到)
    const ultSave = cds[2] <= 0 && desperate && d.dBand === 'D1';
    const ultKill = cds[2] <= 0 && canKill && inCombat;

    switch (this.hero.id) {
      case 'wuxiaojun': {
        // 冲刺: 起手接近(D3)才用, hard 不准 D4 远冲; 贴身不用 (避免 D1 浪费)
        const wantDash = cds[0] <= 0 && (
          d.dBand === 'D3' ||
          (d.dBand === 'D4' && !hard && d.dist < d.R * 1.8)
        ) && (this.intent === 'DUEL' || this.intent === 'REVENGE' || this.intent === 'PRESSURE');
        if (wantDash) input.skill1 = true;
        // 强化普攻: 贴身/近身才开 (连招: 冲刺→强化→普攻), 撤退不开
        if (cds[1] <= 0 && inCombat && this.intent !== 'RETREAT') input.skill2 = true;
        // 大招: 灼烧粘人 (追击中) 或斩杀/保命
        if (ultSave || ultKill || (cds[2] <= 0 && d.enemyFleeing && inCombat)) input.skillUlt = true;
        break;
      }
      case 'zhangxuanhao': {
        // 重击: 近身黏人 (追击/对拼), 撤退不开
        if (cds[0] <= 0 && inCombat && this.intent !== 'RETREAT') input.skill1 = true;
        // 护盾: 被追杀时开 (敌贴身且血 H2 以下) 或对拼起手换血; 局势平稳 (远距) 不开省 CD
        const shieldWanted = cds[1] <= 0 && (
          (d.dBand === 'D1' && (d.hBand === 'H2' || d.hBand === 'H3' || d.hBand === 'H4')) ||
          (d.dBand === 'D2' && this.intent === 'DUEL' && d.hBand === 'H2')
        );
        if (shieldWanted) input.skill2 = true;
        // 回春: 濒死保命 / 斩杀 / 残血脱离对拼(中距)回血后再回来
        if (ultSave || ultKill || (cds[2] <= 0 && (d.hBand === 'H3' || d.hBand === 'H4') && d.dBand === 'D3')) {
          input.skillUlt = true;
        }
        break;
      }
      case 'huyufan': {
        // 击退弹: 被贴身(D1)才开, 反突进; D2/D3 绝不空放
        if (cds[0] <= 0 && d.dBand === 'D1') input.skill1 = true;
        // 疾风骤雨: 敌进 D2 即将交火 或 被追杀逃跑
        if (cds[1] <= 0 && (inCombat || this.intent === 'RETREAT')) input.skill2 = true;
        // 狙击: 斩杀线 或 濒死保命
        if (ultSave || ultKill) input.skillUlt = true;
        break;
      }
      case 'wanghaozhe': {
        // 影袭: 近身(D1/D2)贴脸爆发 或 追击接近用 (v0.72.8)
        const wantDash = cds[0] <= 0 && (d.dBand === 'D1' || d.dBand === 'D2') && this.intent !== 'RETREAT';
        if (wantDash) input.skill1 = true;
        // 破军斩: 敌方血量 <50% 且摸得到 → 斩杀
        if (cds[1] <= 0 && (d.eBand === 'H2' || d.eBand === 'H3' || d.eBand === 'H4') && inCombat) input.skill2 = true;
        // 绝影: 追杀收割 / 濒死保命 (瞬移+隐身)
        if (ultSave || ultKill || (cds[2] <= 0 && d.enemyFleeing && inCombat)) input.skillUlt = true;
        break;
      }
      case 'liuzezhong': {
        // 幻影分身 (刘泽中 v0.95.0): 交火/追击时开 — 召唤分身凑人数
        if (cds[0] <= 0 && (inCombat || d.enemyFleeing) && this.intent !== 'RETREAT') input.skill1 = true;
        // 诱饵幻象: 被贴身脱身 (假身骗攻击 + 本体后闪) 或交火中混淆
        if (cds[1] <= 0 && (d.dBand === 'D1' || inCombat)) input.skill2 = true;
        // 魅影乱舞: 斩杀 / 濒死保命 (魅惑 + 分身围攻)
        if (ultSave || ultKill) input.skillUlt = true;
        break;
      }
      default:
        break;
    }

    // 难度: rookie 技能层只用保命 (攻击技能禁用, 常 miss), 保留大招保命
    if (DIFFICULTY[this.difficulty].skillModes === 'survive-only') {
      input.skill1 = false;
      input.skill2 = false;
      if (!ultSave) input.skillUlt = false;
    }
  }
}
