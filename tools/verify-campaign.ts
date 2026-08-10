// CampaignSim 核心验证: 战斗①胜利 / Boss 战切换操控 / 波次推进 / Boss 狂暴 (AI-3 核心 + AI-1 UI 对接)
import { CampaignSim, CAMPAIGN_BOSS_ID } from '../src/core/CampaignSim';
import { BATTLE_TUTORIAL, BATTLE_BOSS } from '../src/campaign/chapter1';

let pass = 0;
const check = (l: string, c: boolean): void => {
  console.log(c ? '  PASS' : '  FAIL', l);
  if (!c) process.exit(1);
  pass++;
};

const ATK = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: true, switchTarget: false };
const IDLE = { ...ATK, attack: false };

/** 玩家追逐最近敌人并攻击 (对准位置) */
const chase = (sim: CampaignSim): typeof ATK => {
  const me = sim.allies[sim.activeAllyIndex];
  const t = sim.enemies[0];
  if (!me || !t) return ATK;
  const dx = t.pos.x - me.pos.x;
  const dy = t.pos.y - me.pos.y;
  const dl = Math.hypot(dx, dy) || 1;
  return { moveX: dx / dl, moveY: dy / dl, skill1: false, skill2: false, skillUlt: false, attack: true, switchTarget: false };
};

// 1. 战斗① 教学: 持续攻击 → victory
{
  const sim = new CampaignSim(BATTLE_TUTORIAL);
  let g = 0;
  while (!sim.done && g++ < 12000) sim.step(1 / 60, chase(sim), { direction: null });
  check('战斗① victory (教学 1 杂兵)', sim.done && sim.result === 'victory');
}

// 2. Boss 战: 切换操控 direction → activeAllyIndex + switch 事件
{
  const sim = new CampaignSim(BATTLE_BOSS);
  const ev: string[] = [];
  sim.step(1 / 60, IDLE, { direction: null });
  sim.step(1 / 60, IDLE, { direction: 1 }); // 切到张轩浩 (下标 1)
  check('切换操控 → activeAllyIndex=1', sim.activeAllyIndex === 1);
  check('switch 事件带名字', sim.events.some((e) => e.type === 'switch' && e.toName === '张轩浩'));
  sim.step(1 / 60, IDLE, { direction: null });
  check('切换无效: 下标超界不崩', (() => { sim.step(1 / 60, IDLE, { direction: 5 }); return sim.activeAllyIndex === 1; })());
}

// 3. Boss 战: 波次推进 (打爆波 1 → wave-start 波 2)
{
  const sim = new CampaignSim(BATTLE_BOSS);
  let g = 0;
  const sawWave: number[] = [];
  while (sim.currentWave < 1 && g++ < 12000) {
    sim.step(1 / 60, chase(sim), { direction: null });
    for (const e of sim.events) if (e.type === 'wave-start') sawWave.push(e.wave);
  }
  check('波次推进: 波 2 开始', sim.currentWave === 1);
  check('wave-start 事件发出', sawWave.length > 0);
}

// 4. Boss 狂暴: Boss 血 <50% → boss-rage 事件一次
{
  const sim = new CampaignSim(BATTLE_BOSS);
  let g = 0;
  const raged: string[] = [];
  while (!sim.done && g++ < 40000) {
    sim.step(1 / 60, chase(sim), { direction: null });
    for (const e of sim.events) if (e.type === 'boss-rage') raged.push('rage');
    if (raged.length > 0) break;
  }
  check('Boss 狂暴触发 (boss-rage)', raged.length >= 1);
}

// 5. Boss 战通关: 全波清空 → victory
{
  const sim = new CampaignSim(BATTLE_BOSS);
  let g = 0;
  while (!sim.done && g++ < 80000) sim.step(1 / 60, chase(sim), { direction: null });
  check('Boss 战 victory (3 波全清)', sim.done && sim.result === 'victory');
}

console.log(`\n结果: ${pass} 通过 / 0 失败`);
