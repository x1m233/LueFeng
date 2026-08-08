// 对局流程 — 纯逻辑层，无 DOM 依赖
// 工单#10: 击杀计数 + 胜负判定 (先到 N 杀获胜)
// v0.50.0: 单局时间限制 5 分钟，超时按击杀数判定
// ADR-0001: 可被 Node.js 服务器复用

import type { Hero } from './Hero';

export type Side = 'player' | 'enemy';
export type MatchWinner = Side | 'draw' | null;

export interface KillEvent {
  /** 击杀者阵营 */
  killer: Side;
  /** 击杀者英雄 */
  killerHero: Hero;
  /** 被击杀的英雄 */
  victim: Hero;
}

/** 单局时间上限 (秒) — 超时按击杀数判定 */
export const TIME_LIMIT = 5 * 60; // 5 分钟

export class Match {
  readonly killToWin: number;
  playerKills = 0;
  enemyKills = 0;
  winner: MatchWinner = null;
  /** 已用时间 (秒) — tick 累加，达 TIME_LIMIT 触发超时判定 */
  elapsedTime = 0;

  private playerWasDead = false;
  private enemyWasDead = false;

  constructor(killToWin = 3) {
    this.killToWin = killToWin;
  }

  /** 剩余时间 (秒) */
  get remainingTime(): number {
    return Math.max(0, TIME_LIMIT - this.elapsedTime);
  }

  /** 每帧检测击杀 (必须在 hero.tick 之后调用)，命中时回调击杀事件 */
  tick(player: Hero, enemy: Hero, onKill: (e: KillEvent) => void, dt: number = 1 / 60): void {
    if (this.winner) return;

    // 累加时间，超时判定
    this.elapsedTime += dt;
    if (this.elapsedTime >= TIME_LIMIT) {
      this.winner = this.playerKills > this.enemyKills
        ? 'player'
        : this.enemyKills > this.playerKills
          ? 'enemy'
          : 'draw';
      return;
    }

    // 玩家击杀了敌方
    if (enemy.state === 'dead' && !this.enemyWasDead) {
      this.playerKills++;
      onKill({ killer: 'player', killerHero: player, victim: enemy });
      if (this.playerKills >= this.killToWin) {
        this.winner = 'player';
        this.enemyWasDead = true;
        this.playerWasDead = player.state === 'dead';
        return; // 先到 N 杀即胜, 不再检测同帧双杀
      }
    }
    this.enemyWasDead = enemy.state === 'dead';

    // 敌方击杀了玩家
    if (player.state === 'dead' && !this.playerWasDead) {
      this.enemyKills++;
      onKill({ killer: 'enemy', killerHero: enemy, victim: player });
      if (this.enemyKills >= this.killToWin) this.winner = 'enemy';
    }
    this.playerWasDead = player.state === 'dead';
  }
}
