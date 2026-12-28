// AI-1 独占 (ADR-0006): 训练营 (ADR-0008) — 设置浮层 + 状态
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { HEROES } from '@config/heroes';
import { ALL_HERO_IDS } from '@core/types';
import type { HeroId } from '@core/types';
import type { AIDifficulty } from '@core/AIState';
import { sound } from '@engine/SoundManager';
import { showOverlay, readAIDifficulty } from './lobby';

/** 训练营配置 (ADR-0008): 设置浮层确认后暂存, startMatch 透传; null=普通 AI 对决 */
export let pendingTraining: { dummy: boolean; killGoal: number; difficulty: AIDifficulty; enemyHeroId: HeroId } | null = null;
/** 当前对局是否为训练营 (一键结束按钮/结算分支/循环判定用; cleanupMatch 重置) */
export let activeTrainingCamp = false;

export function setPendingTraining(v: { dummy: boolean; killGoal: number; difficulty: AIDifficulty; enemyHeroId: HeroId } | null): void {
  pendingTraining = v;
}

export function setActiveTrainingCamp(v: boolean): void {
  activeTrainingCamp = v;
}

/** 清空训练营配置 (AI 对决/在线路径不残留) */
export function clearPendingTraining(): void {
  pendingTraining = null;
}

// ===== 训练营 (ADR-0008): 设置浮层 — 对手/目标击杀/难度/对手英雄 → 暂存 pendingTraining =====
export function setupTrainingCamp(): void {
  const cfg = {
    dummy: true,                        // 默认木桩 (站桩目标练连招)
    killGoal: 3,                        // 默认目标击杀 3
    difficulty: readAIDifficulty(),     // 默认沿用全局 AI 难度
    enemyHeroId: 'wuxiaojun' as HeroId, // 默认对手英雄
  };

  // 大厅 PLAY 左侧小按钮 → 训练营设置浮层
  document.getElementById('btn-training')?.addEventListener('click', () => {
    sound.init();
    showOverlay('lobby', false);
    showOverlay('training-camp', true);
  });

  // 选项组绑定 (统一 data-val): 对手 / 目标击杀 / AI 难度
  const bindGroup = (containerId: string, onPick: (v: string) => void): void => {
    const box = document.getElementById(containerId);
    if (!box) return;
    const opts = () => box.querySelectorAll<HTMLElement>('[data-val]');
    opts().forEach((el) => {
      el.addEventListener('click', () => {
        opts().forEach((o) => o.classList.remove('selected'));
        el.classList.add('selected');
        onPick(el.dataset.val ?? '');
      });
    });
  };
  bindGroup('tc-opp', (v) => {
    cfg.dummy = v === 'dummy';
    // 木桩无 AI: 难度列隐藏 (腾空间, 一屏装下); AI 陪练恢复
    document.getElementById('tc-diff-col')?.classList.toggle('hidden', cfg.dummy);
  });
  bindGroup('tc-kill', (v) => { cfg.killGoal = Number(v) || 3; });
  bindGroup('tc-diff', (v) => { cfg.difficulty = (v as AIDifficulty) || 'normal'; });
  // 初始应用: 默认木桩 → 难度列隐藏
  document.getElementById('tc-diff-col')?.classList.toggle('hidden', cfg.dummy);

  // 对手英雄列表 (4 英雄, 带头像; 木桩 = 该英雄外观的站桩)
  const list = document.getElementById('tc-hero-list');
  if (list) {
    ALL_HERO_IDS.forEach((id) => {
      const h = HEROES[id];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tc-hero' + (id === cfg.enemyHeroId ? ' selected' : '');
      btn.dataset.hero = id;
      btn.innerHTML = `<img src="${h.avatar}" alt=""><span class="tc-hn">${h.name}</span>`;
      btn.addEventListener('click', () => {
        list.querySelectorAll('.tc-hero').forEach((o) => o.classList.remove('selected'));
        btn.classList.add('selected');
        cfg.enemyHeroId = id;
      });
      list.appendChild(btn);
    });
  }

  // 返回大厅 / 进入训练营
  document.getElementById('btn-tc-back')?.addEventListener('click', () => {
    sound.init();
    showOverlay('training-camp', false);
    showOverlay('lobby', true);
  });
  document.getElementById('btn-tc-start')?.addEventListener('click', () => {
    sound.init();
    pendingTraining = { dummy: cfg.dummy, killGoal: cfg.killGoal, difficulty: cfg.difficulty, enemyHeroId: cfg.enemyHeroId };
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = `训练营 · 先击杀 ${cfg.killGoal} 次`;
    showOverlay('training-camp', false);
    showOverlay('hero-select', true);
  });
}
