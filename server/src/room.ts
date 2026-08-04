// 对局房间 — 管理一局在线对战: 收集双方输入, 60Hz 权威模拟, 广播快照
import { WebSocket } from 'ws';
import { MatchSim } from './sim';
import type { HeroId } from '../../src/core/types';
import type { NetInput, S2C } from '../../src/net/protocol';

const TICK_MS = 1000 / 64; // 64Hz 权威模拟

export interface RoomPlayer {
  ws: WebSocket;
  side: 'blue' | 'red';
  name: string;
  hero: HeroId;
}

function emptyInput(): NetInput {
  return { moveX: 0, moveY: 0, attack: false, skill1: false, skill2: false, skillUlt: false, ultDir: null };
}

export class Room {
  readonly id: string;
  readonly blue: RoomPlayer;
  readonly red: RoomPlayer;

  private sim: MatchSim;
  private inputs: Record<'blue' | 'red', NetInput> = { blue: emptyInput(), red: emptyInput() };
  private timer: ReturnType<typeof setInterval> | null = null;
  private ended = false;

  constructor(id: string, p1: RoomPlayer, p2: RoomPlayer) {
    this.id = id;
    // p1 蓝, p2 红
    this.blue = p1.side === 'blue' ? p1 : p2;
    this.red = p1.side === 'blue' ? p2 : p1;
    this.sim = new MatchSim(this.blue.hero, this.red.hero);
  }

  /** 接收玩家输入 (由 gateway 转发) */
  setInput(side: 'blue' | 'red', input: NetInput): void {
    this.inputs[side] = { ...input, ultDir: input.ultDir ? { ...input.ultDir } : null };
  }

  start(): void {
    // 通知双方开局 (各自下发自己的阵营, 避免同英雄时客户端推断错误)
    this.send(this.blue.ws, { type: 'start', heroBlue: this.blue.hero, heroRed: this.red.hero, yourSide: 'blue' });
    this.send(this.red.ws, { type: 'start', heroBlue: this.blue.hero, heroRed: this.red.hero, yourSide: 'red' });

    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private tick(): void {
    const dt = TICK_MS / 1000;
    const kill = this.sim.step(dt, this.inputs.blue, this.inputs.red);

    if (kill) {
      const msg: S2C = { type: 'killed', killerSide: kill.killerSide, killerName: kill.killerName, victimName: kill.victimName };
      this.send(this.blue.ws, msg);
      this.send(this.red.ws, msg);
    }

    // 技能特效广播 (事件型: 有才发)
    if (this.sim.effects.length > 0) {
      const eff: S2C = { type: 'effects', list: this.sim.effects };
      this.send(this.blue.ws, eff);
      this.send(this.red.ws, eff);
    }

    // 快照广播
    const snap: S2C = {
      type: 'snapshot',
      t: 0,
      heroes: [
        this.snapshotHero(this.sim.blue),
        this.snapshotHero(this.sim.red),
      ],
      score: [this.sim.match.playerKills, this.sim.match.enemyKills],
      winner: this.sim.winner,
    };
    this.send(this.blue.ws, snap);
    this.send(this.red.ws, snap);

    // 结束判定
    if (this.sim.done) this.end();
  }

  private snapshotHero(h: typeof this.sim.blue) {
    return {
      side: h.team,
      x: h.pos.x,
      y: h.pos.y,
      facing: h.facing,
      hp: Math.round(h.hp),
      maxHp: h.maxHp,
      shield: Math.round(h.shield),
      alive: h.state === 'alive',
      cds: [...h.skillCooldowns],
      empowered: h._empoweredAttack,
    };
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;

    const winner = this.sim.winner;
    if (winner) {
      this.send(this.blue.ws, { type: 'end', winner });
      this.send(this.red.ws, { type: 'end', winner });
    }
    // 结束对局后断开连接 (客户端回到大厅)
    this.blue.ws.close();
    this.red.ws.close();
  }

  /** 一方断线: 判另一方获胜并结束 */
  disconnect(side: 'blue' | 'red'): void {
    if (this.ended) return;
    const winner: 'blue' | 'red' = side === 'blue' ? 'red' : 'blue';
    const winnerWs = side === 'blue' ? this.red.ws : this.blue.ws;
    this.send(winnerWs, { type: 'end', winner });
    winnerWs.close();
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private send(ws: WebSocket, msg: S2C): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}
