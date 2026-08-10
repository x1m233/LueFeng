// 战役模式 UI — DOM 层 (v0.95 AI-1): 大厅入口 / 章节浮层 / 节点地图 / 对白框 / 事件抉择 / 结算
// 战斗内 HUD (轮盘/Boss 血条/波次横幅) 见 campaignHud.ts (Pixi); 对局循环见 main.ts startCampaign

import { CHAPTER1, CHAPTER1_START, chapterNode, type CampaignNode } from '../campaign/chapter1';
import type { CampaignBattleDef } from '../core/CampaignSim';
import { showOverlay } from './lobby';
import { sound } from '@engine/SoundManager';
import { playCutscene } from './campaignCutscene';

/** 第 1 章进度 (localStorage 持久化) */
interface CampaignProgress {
  current: string;
  completed: string[];
}
const LS_KEY = 'yjh-campaign-ch1';

function loadProgress(): CampaignProgress {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as CampaignProgress;
      if (p && typeof p.current === 'string') return p;
    }
  } catch {
    /* 损坏忽略 */
  }
  return { current: CHAPTER1_START, completed: [] };
}
function saveProgress(p: CampaignProgress): void {
  localStorage.setItem(LS_KEY, JSON.stringify(p));
}

let progress: CampaignProgress = loadProgress();
/** main.ts 注入: 开始一个战斗节点 */
let startBattleFn: ((battle: CampaignBattleDef, nodeId: string) => void) | null = null;
/** 战斗结果回调 (main 触发): 记录节点完成/失败后回地图 */
let onBattleEnd: ((nodeId: string, victory: boolean) => void) | null = null;

const ICONS: Record<string, string> = { battle: '⚔', story: '💬', event: '❖' };

/** 大厅入口 + 章节浮层 + 节点地图 + 对白 + 抉择 全部接线 */
export function initCampaignUI(
  onStartBattle: (battle: CampaignBattleDef, nodeId: string) => void,
  onEnd?: (nodeId: string, victory: boolean) => void,
): void {
  startBattleFn = onStartBattle;
  onBattleEnd = onEnd ?? null;

  document.getElementById('btn-campaign')?.addEventListener('click', () => {
    sound.play('click');
    showOverlay('campaign-menu', true);
  });
  document.getElementById('btn-cm-back')?.addEventListener('click', () => {
    sound.play('click');
    showOverlay('campaign-menu', false);
  });
  document.getElementById('btn-cm-start')?.addEventListener('click', () => {
    sound.play('click');
    showOverlay('campaign-menu', false);
    openMap();
  });
  document.getElementById('btn-cmap-back')?.addEventListener('click', () => {
    sound.play('click');
    showOverlay('campaign-map', false);
    showOverlay('lobby', true);
  });
  document.getElementById('cd-skip')?.addEventListener('click', () => {
    sound.play('click');
    closeDialog();
  });
}

/** 打开节点地图 */
export function openMap(): void {
  showOverlay('campaign-map', true);
  renderMap();
}

function nodeState(id: string): 'current' | 'done' | 'locked' {
  if (id === progress.current) return 'current';
  if (progress.completed.includes(id)) return 'done';
  // 已解锁 = 是当前节点的前序链可达 (简化: 与当前节点相邻或已完成的前驱)
  const node = chapterNode(id);
  if (node && node.next === progress.current) return 'current'; // 前驱节点 = 可回看
  if (id === CHAPTER1_START) return 'current';
  return 'locked';
}

function renderMap(): void {
  const wrap = document.getElementById('cmap-nodes');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const n of CHAPTER1) {
    const st = nodeState(n.id);
    const el = document.createElement('div');
    el.className = `cmap-node ${st}`;
    const stateTxt = st === 'current' ? '当前' : st === 'done' ? '完成' : '未解锁';
    el.innerHTML = `<span class="cn-ico">${ICONS[n.type] ?? ''}</span><span class="cn-name">${n.title}</span><span class="cn-state">${stateTxt}</span>`;
    el.addEventListener('click', () => enterNode(n));
    wrap.appendChild(el);
  }
}

function enterNode(n: CampaignNode): void {
  const st = nodeState(n.id);
  if (st === 'locked') {
    sound.play('click');
    return;
  }
  sound.play('click');
  if (n.type === 'story') {
    // v0.97 (AI-4): story 节点改走过场演出 (对白驱动 + 立绘转场 + 镜头 + 跳过), 结束推进下一节点
    playCutscene(n, () => advanceFrom(n));
  } else if (n.type === 'event') {
    openEventChoices(n);
  } else if (n.type === 'battle' && n.battle) {
    // 战斗: 隐藏地图, 交给 main.startCampaign
    showOverlay('campaign-map', false);
    startBattleFn?.(n.battle, n.id);
  }
}

/** 标记节点完成并推进 */
function advanceFrom(node: CampaignNode): void {
  progress.completed.push(node.id);
  if (node.next) progress.current = node.next;
  saveProgress(progress);
  renderMap();
}

// ===== 对白框 (v0.97 AI-4 过场演出接管: story 分支 playCutscene; 本段仅保留 cd-skip 兜底关闭) =====
function closeDialog(): void {
  const overlay = document.getElementById('campaign-dialog');
  if (overlay) overlay.classList.add('hidden');
}

// ===== 事件抉择 =====
function openEventChoices(node: CampaignNode): void {
  const overlay = document.getElementById('campaign-event');
  const wrap = document.getElementById('ce-choices');
  if (!overlay || !wrap) return;
  wrap.innerHTML = '';
  for (const c of node.choices ?? []) {
    const btn = document.createElement('button');
    btn.className = 'ce-choice';
    btn.textContent = c.label;
    btn.addEventListener('click', () => {
      sound.play('click');
      overlay.classList.add('hidden');
      // 跳转到所选下一节点
      progress.completed.push(node.id);
      progress.current = c.next;
      saveProgress(progress);
      renderMap();
      const next = chapterNode(c.next);
      if (next) enterNode(next);
    });
    wrap.appendChild(btn);
  }
  overlay.classList.remove('hidden');
}

// ===== 战役结算 (main.startCampaign 结束回调触发) =====
export interface CampaignAllyResult {
  name: string;
  alive: boolean;
}

export function showCampaignResult(
  victory: boolean,
  allies: CampaignAllyResult[],
  durationSec: number,
  onRematch: () => void,
  onHome: () => void,
): void {
  const tag = document.getElementById('result-tag');
  if (tag) tag.textContent = victory ? '过 关' : '战 败';
  const reason = document.getElementById('result-reason');
  if (reason) reason.textContent = victory ? '敌方波次全部清空，Boss 已击破' : '我方小队全部倒下……';
  // 战损
  const cmp = document.getElementById('mr-campaign');
  if (cmp) cmp.classList.remove('hidden');
  const train = document.getElementById('mr-training');
  if (train) train.classList.add('hidden');
  const v2 = document.getElementById('mr2v2');
  if (v2) v2.classList.add('hidden');
  const linesEl = document.getElementById('mrc-lines');
  if (linesEl) {
    linesEl.innerHTML = '';
    for (const a of allies) {
      const s = document.createElement('span');
      s.className = `mrc-line ${a.alive ? 'alive' : 'dead'}`;
      s.textContent = `${a.name} ${a.alive ? '✓ 存活' : '✗ 阵亡'}`;
      linesEl.appendChild(s);
    }
  }
  const timeEl = document.getElementById('mrc-time');
  if (timeEl) {
    const m = Math.floor(durationSec / 60);
    const s = Math.floor(durationSec % 60);
    timeEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
  }
  const allyEl = document.getElementById('mrc-ally');
  if (allyEl) {
    const alive = allies.filter((a) => a.alive).length;
    allyEl.textContent = `${alive}/${allies.length}`;
  }
  // 结算主区
  document.getElementById('match-result')?.classList.remove('hidden');
  document.getElementById('btn-rematch')?.addEventListener('click', onRematch, { once: true });
  document.getElementById('btn-result-home')?.addEventListener('click', onHome, { once: true });
}

/** main.startCampaign 战斗结束后调用: 记录进度 → 回节点地图 */
export function endCampaignBattle(nodeId: string, victory: boolean): void {
  const node = chapterNode(nodeId);
  if (node && victory) {
    progress.completed.push(node.id);
    if (node.next) progress.current = node.next;
    saveProgress(progress);
  }
  onBattleEnd?.(nodeId, victory);
}
