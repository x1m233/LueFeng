// AI-1 独占 (ADR-0006): 结算界面 (原创风格全屏) + 终结演出 (Finisher)
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { HEROES } from '@config/heroes';
import type { HeroId } from '@core/types';
import type { Camera } from '@engine/Camera';
import type { Hero } from '@core/Hero';
import type { WasmInput } from '@core/SimTypes';
import type { EffectRenderer } from '@engine/EffectRenderer';
import { TSMatch } from '@core/TSMatch';
import { TIME_LIMIT } from '@core/Match'; // v1.3.25 对局时长统计
import { sound } from '@engine/SoundManager';
import { resumeLobbyBgm } from './bgm';
import { showOverlay } from './lobby';
import { readLobbyKind } from './lobby';
import { getToken } from '@ui/account';
import { activeTrainingCamp } from './training';
import { input, currentLoop } from '../main';
import type { SimDriver } from '../main';

// ===== 终结演出 (Finisher) v0.86.0: 决胜击杀一次性演出 =====
// 时序: 放慢 → 缓缓拉近+最后一击特效 → 定格+击杀者立绘放大转场到结算 (无回位, 总 5.0s)
// 铁律: 全一次性定时阶段, 无长循环 (防电池/发热); 纯客户端表现, 不改变对局结果
const FINISHER_SLOWMO = 1.4;       // 放慢 (×0.25), 镜头不动
const FINISHER_CLOSEUP = 1.6;      // 镜头缓缓拉近击杀者 + 最后一击攻击特效
const FINISHER_FREEZEFRAME = 2.0;  // 定格: 光晕 + 击杀者立绘转场 (0.6s 后启动, 1.4s 到位)
/** 慢放时间倍率 (startMatch/2v2 的 tick 驱动需要, 导出供 main 使用) */
export const FINISHER_TIME_SCALE = 0.25;
const FINISHER_FLY_DELAY = 0.6;    // 定格后延迟启动立绘转场
/** 演出期间零输入 (导出供 main 的 sim.step/net.step 使用) */
export const ZERO_INPUT: WasmInput = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };

/** 演出进行中? (main 对局循环的防御判断用) */
export function isFinisherActive(): boolean {
  return finisher !== null;
}

interface FinisherState {
  phase: 'slowmo' | 'closeup' | 'freezeFrame';
  t: number; // 当前阶段已过秒数
  won: boolean;
  killerPos: { x: number; y: number };
  killerKey: HeroId; // 击杀者立绘 (转场 → 结算左侧立绘, 同图无缝)
  baseZoom: number;
  zoomTarget: number;
  winHeroNames: string[]; // 2v2 定格立绘 (4 人, 败方压暗)
  winTeam?: 'blue' | 'red'; // 2v2 胜方队伍 (转场立绘预渲染测量用)
  atkPlayed: boolean;  // 最后一击攻击特效已播
  flyStarted: boolean; // 击杀者立绘转场已启动
  onDone: () => void;
}
let finisher: FinisherState | null = null;
/** 2v2 对局相机/英雄引用 (onEnd2v2 网络回调路径的演出需要, 无 loop 作用域; lobby 只读) */
export let currentMatchCamera: Camera | null = null;
export function setCurrentMatchCamera(v: Camera | null): void { currentMatchCamera = v; }
export let currentTeamHeroes: Hero[] | null = null;
export function setCurrentTeamHeroes(v: Hero[] | null): void { currentTeamHeroes = v; }
/** 当前对局的特效渲染器 (画质实时切换时更新; 终结演出粒子/攻击特效读取) */
export let currentEffectRenderer: EffectRenderer | null = null;
export function setCurrentEffectRenderer(v: EffectRenderer | null): void { currentEffectRenderer = v; }
/** v0.66 结算已完成标志: 已弹结算画面后, 对方离开不再弹掉线遮罩 (遮罩无退出路径且宽限逻辑依赖已停的 loop → 卡死) */
export let matchEnded = false;
export function setMatchEnded(v: boolean): void { matchEnded = v; }

/* ==================== 结算界面 (原创风格全屏): 辅助函数 ==================== */
export const NAME_TO_HERO_ID: Record<string, HeroId> = (() => {
  const m: Record<string, HeroId> = {};
  for (const k of Object.keys(HEROES) as HeroId[]) m[HEROES[k].name] = k;
  return m;
})();
const ROLE_LABEL: Record<string, string> = { burst: '爆发型', sustain: '持续型', marksman: '射手型', assassin: '刺客型' };

/** 重播结算入场动画 (一次性, 非热路径允许重动效) */
export function playResultAnim(): void {
  const wrap = document.getElementById('match-result');
  if (!wrap) return;
  wrap.querySelectorAll('.mr-band, .mr-mode, .mr-hero, .mr-info > *, .mr-vs, .mr2-damage, .mr2-kills').forEach((el) => {
    const e = el as HTMLElement;
    e.style.animation = 'none';
    void e.offsetWidth;
    e.style.animation = '';
  });
}
/** 比分跳字 (一次性) */
export function animateScoreText(el: HTMLElement, a: number, b: number, dur = 620, onDone?: () => void): void {
  const t0 = performance.now();
  const ease = (t: number) => 1 - Math.pow(1 - t, 3);
  const frame = (now: number) => {
    const p = Math.min(1, (now - t0) / dur);
    const e = ease(p);
    el.innerHTML = `${Math.round(a * e)}<span class="colon"> : </span>${Math.round(b * e)}`;
    if (p < 1) requestAnimationFrame(frame);
    else onDone?.();
  };
  requestAnimationFrame(frame);
}
export function pulseScoreEl(el: HTMLElement): void {
  el.classList.remove('score-pulse');
  void el.offsetWidth;
  el.classList.add('score-pulse');
}
function animateNum(el: HTMLElement, target: number, dur = 480): void {
  const t0 = performance.now();
  const ease = (t: number) => 1 - Math.pow(1 - t, 3);
  const frame = (now: number) => {
    const p = Math.min(1, (now - t0) / dur);
    el.textContent = String(Math.round(target * ease(p)));
    if (p < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** 1v1 对阵渲染 (v0.99.1: HEROES 查表兜底 — 非法 id 不再读 undefined.avatar 崩溃)
 *  昵称 (v0.99.2): 在线/单机昵称优先展示, 无昵称回落英雄名 */
export function render1v1Vs(pKey: HeroId, eKey: HeroId, pKills: number, eKills: number, state: 'win' | 'lose' | 'draw', pName?: string, eName?: string): void {
  const vs = document.getElementById('mrVs');
  if (!vs) return;
  const pd = HEROES[pKey] ?? HEROES.wuxiaojun;
  const ed = HEROES[eKey] ?? HEROES.wuxiaojun;
  vs.innerHTML =
    `<div class="mr-fighter ${state === 'win' ? 'win-side' : ''}">` +
    `<div class="f-ava"><img src="${pd.avatar}" alt=""></div>` +
    `<div class="f-meta"><span class="f-name">${pName || pd.name}</span><span class="f-kills">击杀 ${pKills}</span></div></div>` +
    `<div class="mr-vsmark">VS</div>` +
    `<div class="mr-fighter ${state === 'lose' ? 'win-side' : ''}">` +
    `<div class="f-ava"><img src="${ed.avatar}" alt=""></div>` +
    `<div class="f-meta"><span class="f-name">${eName || ed.name}</span><span class="f-kills">击杀 ${eKills}</span></div></div>`;
}
/** 1v1 大立绘 + 铭牌 (v0.99.1: HEROES 查表兜底) */
export function render1v1Hero(key: HeroId): void {
  const wrap = document.getElementById('mrHeroes');
  if (!wrap) return;
  const def = HEROES[key] ?? HEROES.wuxiaojun;
  wrap.className = 'mr-heroes';
  wrap.innerHTML =
    `<div class="mr-hero-big"><img src="${def.portrait}" alt="">` +
    `<div class="mr-hero-tag"><div class="ht-name">${def.name}</div>` +
    `<div class="ht-sub">${def.title} · <b>${ROLE_LABEL[def.role] ?? ''}</b></div></div></div>`;
}
/** 2v2 立绘: 胜方错落叠放 + 败方角落 */
function render2v2Heroes(heroNames: string[], winner: 'blue' | 'red' | 'draw'): void {
  const wrap = document.getElementById('mrHeroes');
  if (!wrap) return;
  const entries = heroNames.map((n, i) => ({ key: (NAME_TO_HERO_ID[n] ?? 'wuxiaojun') as HeroId, team: i < 2 ? 'blue' : 'red' }));
  const winTeam: 'blue' | 'red' = winner === 'red' ? 'red' : 'blue';
  const winnerKeys = entries.filter((e) => e.team === winTeam).map((e) => e.key);
  const loserKeys = entries.filter((e) => e.team !== winTeam).map((e) => e.key);
  wrap.className = 'mr-heroes mr-heroes-2v2';
  wrap.innerHTML =
    `<div class="mr-2v2hero-main"><img src="${HEROES[winnerKeys[0]].portrait}" alt=""></div>` +
    `<div class="mr-2v2hero-sub"><img src="${HEROES[winnerKeys[1] ?? winnerKeys[0]].portrait}" alt=""></div>` +
    `<div class="mr-2v2hero-mini">${loserKeys.map((k) => `<img src="${HEROES[k].portrait}" alt="">`).join('')}</div>`;
}

// ===== 终结演出 (Finisher): 决胜击杀瞬间的一次性演出 =====
/** 启动终结演出: 放慢开始, tick 驱动后续阶段; 演出期间输入全屏蔽 (导出供测试/集成者复用) */
export function playFinisher(opts: {
  won: boolean;
  killerPos: { x: number; y: number };
  killerKey: HeroId;
  baseZoom: number;
  zoomMul: number; // 镜头推近倍率: 1v1=1.25 / 2v2=1.15
  heroNames?: string[]; // 2v2 定格立绘: 4 人全量 (败方自动压暗)
  winTeam?: 'blue' | 'red';
  onDone: () => void;
}): void {
  if (finisher) return; // 防御: 演出中不重入
  finisher = {
    phase: 'slowmo', t: 0, won: opts.won,
    killerPos: opts.killerPos, killerKey: opts.killerKey,
    baseZoom: opts.baseZoom, zoomTarget: opts.baseZoom * opts.zoomMul,
    winHeroNames: opts.heroNames ?? [],
    winTeam: opts.winTeam,
    atkPlayed: false, flyStarted: false,
    onDone: opts.onDone,
  };
  // 全屏脉冲 (一次性色闪 0.8s, 胜=瓦红 / 败=暗灰)
  sound.play('hit'); sound.play('skill'); // v0.87.0: 冻结段终结冲击 (重低频 + 下滑)
  resumeLobbyBgm(); // v0.87.1: 大厅音乐从终结那一刻切入 (已停时从头重播 + 1.8s 渐入)
  const pulse = document.getElementById('finisher-pulse');
  if (pulse) {
    pulse.className = 'finisher-pulse ' + (opts.won ? 'win' : 'lose');
    pulse.classList.remove('hidden');
    window.setTimeout(() => pulse.classList.add('hidden'), 950);
  }
  // 击杀点粒子 (复用特效渲染器, 世界坐标)
  currentEffectRenderer?.emitHitSpark(opts.killerPos.x, opts.killerPos.y, true, 0, -1);
  currentEffectRenderer?.emitHitSpark(opts.killerPos.x, opts.killerPos.y, false, 0, 1);
  // 2v2 定格立绘: 4 人横排闪现, 败方压暗 (定格阶段显示, 演出结束移除)
  const heroNames = opts.heroNames ?? [];
  if (heroNames.length) {
    const heroesEl = document.getElementById('finisher-heroes');
    if (heroesEl) {
      heroesEl.classList.remove('out');
      heroesEl.innerHTML = heroNames.map((n, i) => {
        const key = NAME_TO_HERO_ID[n] ?? 'wuxiaojun';
        const dim = opts.winTeam && (i < 2 ? 'blue' : 'red') !== opts.winTeam ? ' dim' : '';
        return `<div class="fh-card${dim}"><img src="${HEROES[key].portrait}" alt=""></div>`;
      }).join('');
      window.setTimeout(() => {
        if (finisher && finisher.phase === 'freezeFrame') heroesEl.classList.remove('hidden'); // 定格时闪现
      }, (FINISHER_SLOWMO + FINISHER_CLOSEUP) * 1000);
      window.setTimeout(() => {
        if (finisher) heroesEl.classList.add('out'); // 淡出
      }, (FINISHER_SLOWMO + FINISHER_CLOSEUP + FINISHER_FREEZEFRAME) * 1000 - 60);
      window.setTimeout(() => {
        heroesEl.classList.add('hidden');
        heroesEl.classList.remove('out');
        heroesEl.innerHTML = '';
      }, (FINISHER_SLOWMO + FINISHER_CLOSEUP + FINISHER_FREEZEFRAME) * 1000 + 150);
    }
  }
}

/**
 * 终结演出 tick 驱动 (1v1/2v2 loop 共用): 返回 true = 演出进行中 (tick 短路),
 * 演出期间输入全屏蔽 (零输入 + clearTriggers); 结束时回调 onDone 进结算。
 */
export function finisherTick(dt: number, slowmoStep: () => void): boolean {
  if (!finisher) return false;
  const f = finisher;
  f.t += dt;
  if (f.phase === 'slowmo') {
    if (f.t >= FINISHER_SLOWMO) { f.phase = 'closeup'; f.t = 0; }
    else slowmoStep(); // 放慢: 模拟以 0.25 速率推进 (世界缓动), 输入零
  } else if (f.phase === 'closeup') {
    if (f.t >= FINISHER_CLOSEUP) {
      f.phase = 'freezeFrame'; f.t = 0;
      sound.play(f.won ? 'victory' : 'defeat'); // v0.87.0: 定格段胜利/失败主题音
    }
    else {
      if (!f.atkPlayed) { f.atkPlayed = true; playFinisherAtk(); } // 最后一击攻击特效
      slowmoStep(); // 拉近阶段世界继续慢放
    }
  } else {
    // 定格: 0.6s 后击杀者立绘放大转场 → 2.0s 结束进结算 (无回位)
    if (f.t >= FINISHER_FREEZEFRAME) {
      const done = f.onDone;
      finisher = null;
      hideFinisherFly();
      input.clearTriggers();
      done();
      return true;
    }
    if (f.t >= FINISHER_FLY_DELAY && !f.flyStarted) {
      f.flyStarted = true;
      startFinisherFly();
    }
  }
  input.clearTriggers();
  return true;
}

/** 终结演出镜头: 放慢(不动) → 缓缓拉近锁定击杀者 → 定格保持特写 (无回位) */
export function finisherCamera(camera: Camera): void {
  const f = finisher;
  if (!f) return;
  if (f.phase === 'slowmo') {
    camera.zoom = f.baseZoom; // 放慢: 镜头不动
    camera.follow(f.killerPos);
  } else if (f.phase === 'closeup') {
    const p = Math.min(1, f.t / FINISHER_CLOSEUP); // 缓缓拉近 (1.6s 缓动)
    camera.zoom = f.baseZoom + (f.zoomTarget - f.baseZoom) * (1 - (1 - p) * (1 - p));
    camera.follow(f.killerPos);
  } else {
    camera.zoom = f.zoomTarget; // 定格保持特写
    camera.follow(f.killerPos);
  }
}

/** 最后一击攻击特效: 击杀点斩击线 + 星芒 (拉近阶段播放) */
function playFinisherAtk(): void {
  if (!finisher) return;
  const { killerPos, won } = finisher;
  sound.play('attack'); // v0.87.0: 最后一击命中声
  const angle = won ? 0 : Math.PI; // 玩家击杀→朝右挥, 敌人击杀→朝左挥
  currentEffectRenderer?.emitSlash(killerPos.x, killerPos.y, angle, true);
  currentEffectRenderer?.emitHitSpark(killerPos.x, killerPos.y, true, won ? 1 : -1, 0);
}

/** 转场: 击杀者立绘从画面中心半透明浮现 → 逐渐放大移动到结算左侧立绘位 (结算弹出同图无缝) */
function startFinisherFly(): void {
  if (!finisher) return;
  const fly = document.getElementById('finisher-fly') as HTMLImageElement | null;
  if (!fly) return;
  const def = HEROES[finisher.killerKey];
  if (!def) return;
  fly.src = def.portrait;
  const run = () => {
    const f = finisher;
    if (!f) return; // 异步加载期间演出已结束, 不启动转场
    const W = window.innerWidth;
    const H = window.innerHeight;
    const aspect = fly.naturalWidth > 0 && fly.naturalHeight > 0
      ? fly.naturalWidth / fly.naturalHeight
      : 0.5; // 全身立绘常规宽高比兜底
    // —— 终点: 结算左侧立绘真实渲染位置 (单一事实来源: 预渲染 + 冻结入场动画测量, 与 CSS 媒体查询/动画终态完全一致) ——
    let target: { left: number; bottom: number; width: number; height: number } | null = null;
    const panel = document.getElementById('match-result');
    const heroesEl = document.getElementById('mrHeroes');
    if (panel && heroesEl) {
      const is2v2 = f.winHeroNames.length > 0;
      // 预渲染结算立绘 (与 showResult1v1/showResult2v2 同模板同函数)
      if (is2v2) render2v2Heroes(f.winHeroNames, f.winTeam ?? 'blue');
      else render1v1Hero(f.killerKey);
      panel.dataset['2v2'] = is2v2 ? '1' : '0';
      // 面板临时可见 (z-index 150, 被终结覆层 8800 遮住, 无闪烁) 以获取布局
      panel.classList.remove('hidden');
      // 冻结入场动画 (mrHero translateX(-60px) 滑入), 测量静止终态 (转场对齐的目标态)
      const animEls = Array.from(panel.querySelectorAll<HTMLElement>('.mr-hero, .mr-hero-big, .mr-2v2hero-main'));
      animEls.forEach((el) => { el.style.animation = 'none'; el.style.transform = 'none'; });
      const img = heroesEl.querySelector<HTMLImageElement>(is2v2 ? '.mr-2v2hero-main img' : '.mr-hero-big img');
      if (img) {
        const r = img.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          target = { left: r.left, bottom: r.bottom, width: r.width, height: r.height };
        }
      }
      animEls.forEach((el) => { el.style.animation = ''; el.style.transform = ''; });
      panel.classList.add('hidden');
      panel.dataset['2v2'] = '0';
    }
    // 起点: 画面中心半透明浮现 (左上点定位, 回算中心)
    const startW = W * 0.14;
    const startH = startW / aspect;
    fly.style.transition = 'none';
    fly.style.left = `${(W - startW) / 2}px`;
    fly.style.top = `${H * 0.45 - startH / 2}px`;
    fly.style.width = `${startW}px`;
    fly.style.height = `${startH}px`;
    fly.style.opacity = '0.35';
    void fly.offsetWidth; // 强制重排, 让 transition 生效
    // 终点: 与结算左侧立绘同几何 (左边缘/底边对齐; 测量失败则保持原位不动)
    if (target) {
      fly.style.transition =
        'left 1.4s cubic-bezier(.22,1,.36,1), top 1.4s cubic-bezier(.22,1,.36,1), ' +
        'width 1.4s cubic-bezier(.22,1,.36,1), height 1.4s cubic-bezier(.22,1,.36,1), opacity .45s ease';
      fly.style.left = `${target.left}px`;
      fly.style.top = `${target.bottom}px`; // transform translate(0,-100%): top = 底边
      fly.style.width = `${target.width}px`;
      fly.style.height = `${target.height}px`;
      fly.style.opacity = '1';
    }
  };
  if (fly.complete && fly.naturalWidth > 0) run();
  else fly.onload = run;
}

/** 结算弹出后移除转场立绘 (结算左侧立绘同图, 无缝衔接) */
function hideFinisherFly(): void {
  const fly = document.getElementById('finisher-fly') as HTMLImageElement | null;
  if (fly) { fly.style.opacity = '0'; fly.src = ''; }
}

/** 2v2 结算: 队伍比分 + 总伤害 + 个人击杀 (四人 + 全局 MVP) + 胜方立绘错落 */
export function showResult2v2(data: {
  myTeam: 'blue' | 'red';
  winner: 'blue' | 'red' | 'draw';
  teamScores: [number, number];
  totalDamage: [number, number];
  kills: [number, number, number, number];
  heroNames: string[];
  reason?: string;
}): void {
  resumeLobbyBgm(); // v0.87.0: 结算界面接入大厅音乐 (fadeToLobby 已停时从头重播)
  matchEnded = true;
  const wrap = document.getElementById('match-result');
  if (!wrap) return;
  const isDraw = data.winner === 'draw';
  const won = data.winner === data.myTeam;
  wrap.dataset['2v2'] = '1';
  wrap.className = 'overlay hidden ' + (isDraw ? 'draw' : won ? 'win' : 'lose');
  // 模式/英文小标/标题/原因
  const mode = document.getElementById('mrMode');
  if (mode) mode.textContent = '2V2';
  const verdict = document.getElementById('mrVerdict');
  if (verdict) verdict.textContent = '// ' + (isDraw ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT');
  const tag = document.getElementById('result-tag');
  if (tag) tag.textContent = isDraw ? '平 局' : won ? '胜 利' : '失 败';
  const reason = document.getElementById('result-reason');
  if (reason) reason.textContent = data.reason ?? (isDraw ? '平局收场' : won ? '先得 10 分获胜' : '对方先得 10 分');
  // 大比分跳字
  const scoreEl = document.getElementById('result-score');
  if (scoreEl) animateScoreText(scoreEl, data.teamScores[0], data.teamScores[1], 620, () => pulseScoreEl(scoreEl));
  // 队伍比分卡 + 胜标
  const tBlue = document.getElementById('mr2-teamscore');
  const tRed = document.getElementById('mr2-teamscore-red');
  const winFlag = document.getElementById('mr2-winflag');
  if (winFlag) winFlag.style.display = isDraw || data.winner === 'red' ? 'none' : '';
  // 总伤害条
  const dm = document.getElementById('mr2-damage');
  if (dm) {
    const total = data.totalDamage[0] + data.totalDamage[1];
    const pct = total > 0 ? Math.round((data.totalDamage[0] / total) * 100) : 50;
    dm.innerHTML =
      `<span>蓝 ${Math.round(data.totalDamage[0]).toLocaleString()}</span>` +
      `<div class="d-bar"><div class="d-fill" style="width:${pct}%"></div></div>` +
      `<span>${Math.round(data.totalDamage[1]).toLocaleString()} 红</span>`;
  }
  // 击杀列表: 4 人, 全局 MVP
  const killsEl = document.getElementById('mr2-kills');
  if (killsEl) {
    const entries = data.kills.map((n, slot) => ({
      slot, n, team: (slot < 2 ? 'blue' : 'red') as 'blue' | 'red',
      key: (NAME_TO_HERO_ID[data.heroNames[slot]] ?? 'wuxiaojun') as HeroId,
    }));
    const mvpSlot = entries.reduce((a, b) => (b.n > a.n ? b : a)).slot;
    killsEl.innerHTML = '';
    entries.forEach((k, i) => {
      const row = document.createElement('div');
      row.className = `mr2-killrow ${k.team}` + (k.slot === mvpSlot && k.n > 0 ? ' mvp' : '');
      row.style.setProperty('--dl', `${280 + i * 60}ms`);
      const def = HEROES[k.key];
      row.innerHTML =
        `<span class="k-ava"><img src="${def.avatar}" alt=""></span>` +
        `<span class="k-name">${data.heroNames[k.slot] ?? def.name}</span>` +
        `<span class="k-team">${k.team === 'blue' ? '蓝' : '红'}</span>` +
        `<span class="k-num">${k.n}</span>` +
        (k.slot === mvpSlot && k.n > 0 ? '<span class="k-mvp">MVP</span>' : '');
      killsEl.appendChild(row);
    });
    setTimeout(() => {
      if (tBlue) animateNum(tBlue, data.teamScores[0]);
      if (tRed) animateNum(tRed, data.teamScores[1]);
    }, 380);
  }
  // 立绘: 胜方错落
  render2v2Heroes(data.heroNames, data.winner);
  // 隐藏 1v1 对阵
  const vs = document.getElementById('mrVs');
  if (vs) vs.innerHTML = '';
  document.getElementById('mr2v2')?.classList.remove('hidden');
  playResultAnim();
  showOverlay('match-result', true);
}

/** 1v1 结算 (原创风格全屏): 三态 胜主题/败暗/平中性 + 训练营统计分支
 *  自 startMatch 闭包参数化拆出 (拆分瘦身工单 v0.90.0), 行为零变化
 *  @param sim 对局驱动 (TSMatch=单机 / NetMatch=在线)
 *  @param playerHeroId 玩家英雄 id
 */
export function showResult1v1(sim: SimDriver, playerHeroId: HeroId): void {
  resumeLobbyBgm(); // v0.87.0: 结算界面接入大厅音乐 (fadeToLobby 已停时从头重播)
  currentLoop?.stop();
  setMatchEnded(true); // v0.66: 结算后对方离开不再弹掉线遮罩 (防卡死)
  const wrap = document.getElementById('match-result');
  if (!wrap) return;
  // 恢复普通结算元素显隐 (防上一局训练营结算残留)
  document.getElementById('mr-training')?.classList.add('hidden');
  document.getElementById('mrVs')?.classList.remove('hidden');
  document.getElementById('result-score')?.classList.remove('hidden');
  document.getElementById('result-reason')?.classList.remove('hidden');
  // 训练营 (ADR-0008): 训练统计结算 — 无胜负语义 (不显示 VICTORY/DEFEAT), 隐藏比分/原因/对阵, 显示统计区
  if (activeTrainingCamp && sim instanceof TSMatch) {
    const t = sim as TSMatch;
    // 结算即隐藏一键结束按钮 (对局已终止); 隐藏 2v2 分支防跨模式残留
    document.getElementById('btn-training-end')?.classList.add('hidden');
    document.getElementById('mr2v2')?.classList.add('hidden');
    wrap.dataset['2v2'] = '0';
    wrap.className = 'overlay hidden draw'; // 中性底色
    const modeEl = document.getElementById('mrMode');
    if (modeEl) modeEl.textContent = '训练营';
    const verdictEl = document.getElementById('mrVerdict');
    if (verdictEl) verdictEl.textContent = '// 训练完成';
    const tag = document.getElementById('result-tag');
    if (tag) tag.textContent = '训 练';
    document.getElementById('mrVs')?.classList.add('hidden');
    document.getElementById('result-score')?.classList.add('hidden');
    document.getElementById('result-reason')?.classList.add('hidden');
    document.getElementById('mr-training')?.classList.remove('hidden');
    const dmg = Math.round(t.trainingDamage);
    const secs = Math.max(0, t.trainingElapsed);
    const setTxt = (id: string, v: string): void => {
      const el = document.getElementById(id);
      if (el) el.textContent = v;
    };
    setTxt('mrt-damage', String(dmg));
    setTxt('mrt-dps', String(secs > 0 ? Math.round(dmg / secs) : 0));
    setTxt('mrt-hits', String(t.trainingSkillHits));
    setTxt('mrt-time', `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`);
    render1v1Hero(playerHeroId); // 主角立绘 (训练营无胜者概念)
    playResultAnim();
    showOverlay('match-result', true);
    return;
  }
  // 1v1 结算不显示 2v2 分支 (防残留)
  document.getElementById('mr2v2')?.classList.add('hidden');
  wrap.dataset['2v2'] = '0';
  const isDraw = sim.winner === 'draw';
  const won = sim.winner === 'player';
  wrap.className = 'overlay hidden ' + (isDraw ? 'draw' : won ? 'win' : 'lose');
  const mode = document.getElementById('mrMode');
  if (mode) mode.textContent = '1V1';
  const verdict = document.getElementById('mrVerdict');
  if (verdict) verdict.textContent = '// ' + (isDraw ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT');
  const tagEl = document.getElementById('result-tag');
  if (tagEl) tagEl.textContent = isDraw ? '平 局' : won ? '胜 利' : '失 败';
  const scoreEl = document.getElementById('result-score');
  if (scoreEl) animateScoreText(scoreEl, sim.playerKills, sim.enemyKills, 620, () => pulseScoreEl(scoreEl));
  const reasonEl = document.getElementById('result-reason');
  if (reasonEl) {
    reasonEl.textContent = isDraw ? '时间到 · 平局收场'
      : won ? '先击杀 3 次获胜'
      : '被先击杀 3 次';
  }
  // 对阵 + 立绘 (胜者大立绘, 平局=玩家)
  // v0.99.1: 直接用 SimDriver.enemyHeroId (此前强转读 NetMatch 不存在的字段 → undefined → 'avatar' 崩溃)
  // v0.99.2: 昵称展示 (在线=服务器下发 / 单机=本机昵称, 缺省回落英雄名)
  const enemyHeroId = sim.enemyHeroId;
  render1v1Vs(playerHeroId, enemyHeroId, sim.playerKills, sim.enemyKills, isDraw ? 'draw' : won ? 'win' : 'lose', sim.playerName, sim.enemyName);
  render1v1Hero(isDraw ? playerHeroId : won ? playerHeroId : enemyHeroId);
  playResultAnim();
  showOverlay('match-result', true);
}

/** v1.3 上报人机对局结果到 /api/match-local (仅本地 AI 对决; 训练营/在线不报): 匹配(casual)计记录不计统计/ELO, 排位(ranked)计统计+段位ELO */
export function reportLocalAiMatch(sim: SimDriver, playerHeroId?: HeroId): void {
  try {
    if (activeTrainingCamp) return; // 训练营绝不上报 (用户铁律)
    const token = getToken();
    if (!token) return; // 未登录(游客)跳过
    const kind = readLobbyKind();
    // 同源部署: 客户端与 /api 同端口 (正式5555/本地5560), 直接取当前 origin
    const domain = window.location.origin;
    if (!domain) return;
    const won = sim.winner === 'player';
    const result = sim.winner === 'draw' ? 'draw' : won ? 'win' : 'lose';
    const kills = Math.max(0, Math.floor(sim.playerKills ?? 0));
    const deaths = Math.max(0, Math.floor(sim.enemyKills ?? 0)); // 1v1: 对方击杀数 = 我方死亡
    const duration = Math.max(0, Math.floor(TIME_LIMIT - (sim.timeLeft ?? TIME_LIMIT))); // v1.3.25 已进行时长(秒)
    void fetch(`${domain}/api/match-local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        kind,               // 'casual' | 'ranked'
        mode: '1v1',
        result,
        kills,
        deaths,
        heroId: playerHeroId ?? null, // v1.3.25 记录所用英雄
        duration,                     // v1.3.25 记录时长
        difficulty: '',     // 排位随段位, 服务端不用难度; 保留字段兼容
      }),
    }).catch((e) => console.warn('[战绩] 人机对局上报失败', e));
  } catch (e) {
    console.warn('[战绩] 人机对局上报异常', e);
  }
}
