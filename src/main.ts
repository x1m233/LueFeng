// 掠锋 — 入口
// 工单#4+#5: 英雄实体 + 战斗系统
// 工单#10: 对局流程 — 选人 → 先杀 3 次获胜 → 结算

import { Text, Container, Graphics } from 'pixi.js';
import { GameApp } from '@engine/GameApp';
import { InputManager, createEmptyInput } from '@engine/Input';
import { FixedTimestepLoop } from '@core/GameLoop';
import { checkVersionAndRefresh } from '@core/versionCheck';
import { createStandardMap, createRingArenaMap, createEpochRiftMap, type MapDef, type MapId } from '@core/MapDef';

/** 地图显示名 (v0.82.0: 修正 epoch 在顶部状态栏显示成「标准竞技场」的 bug) */
const MAP_NAMES: Record<MapId, string> = { standard: '标准竞技场', ring: '环形竞技场', epoch: '时光裂隙' };
import { MapRenderer } from '@engine/MapRenderer';
import { Camera } from '@engine/Camera';
import { Hero } from '@core/Hero';
import { HeroRenderer } from '@engine/HeroRenderer';
import { EffectRenderer } from '@engine/EffectRenderer';
import { HudButtons } from '@engine/HudButtons';
import { HEROES } from '@config/heroes';
import { CHANGELOG, CURRENT_VERSION } from '@config/changelog';
import type { VersionEntry } from '@config/changelog';
import { sound } from '@engine/SoundManager';
import { getQualityConfig, setQualityTier, detectQualityTier } from '@engine/QualityTier';
import type { QualityTier } from '@core/types';
import { ALL_HERO_IDS, type HeroId } from '@core/types';
import type { AIDifficulty } from '@core/AIState';
import { TSMatch } from '@core/TSMatch';
import { toRenderEffect, type WasmEvent, type WasmInput } from '@core/SimTypes';
import { NetMatch, type NetMatchStart } from '@net/NetMatch';
import { Theme, applyThemeToDOM, setPalette, PALETTES, PALETTE_NAMES, type PaletteKey, type PaletteColor } from '@ui/theme/Theme';
import { mountIntro, initIntro, playIntro, getIntroBgm } from '@ui/intro';
import { initLobbyBg } from '@ui/lobbyBg';
import { initHeroSelect, hideSkillPop } from '@ui/heroSelect';
import { initMapSelect, getSelectedMapId } from '@ui/mapSelect';
import { enterFullscreenLandscape, fullscreenSupported, showIosFullscreenTip } from '@ui/fullscreen';

/** 触屏设备检测 (手机/平板) */
const IS_TOUCH = typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** 全局共享: 引擎 + 输入 (对局重开时复用，不重建) */
let gameApp: GameApp;
const inputState = createEmptyInput();
let input: InputManager;
let currentLoop: FixedTimestepLoop | null = null;
/** 设置界面返回目标: 大厅 / 本地对局 */
let settingsReturnTo: 'lobby' | 'match' = 'lobby';
/** 当前对局的 HUD 按钮 (退出/清理时释放监听) */
let lastHud: HudButtons | null = null;
/** 当前对局的特效渲染器 (画质实时切换时更新) */
let currentEffectRenderer: EffectRenderer | null = null;
/** 当前在线会话 (服务器连接; 大厅/对局共用) */
let currentNetMatch: NetMatch | null = null;
/** 在线模式待执行动作: 快速匹配 (选人流程透传) */
let onlineAction: 'queue' | null = null;
/** 在线人数模式 (2v2): 默认 1v1, 只影响入口与对局内 HUD 分支 (工单 2V2 前端 UI) */
let onlineSize: '1v1' | '2v2' = '1v1';
/** 当前大厅模式 (solo=AI 对决 / multi=真人在线) — v0.68 联机大厅并入首页 */
let lobbyMode: 'solo' | 'multi' = 'solo';
/** 在线匹配中标志: PLAY 大按钮切换为「取消匹配」, 由 queue 生命周期控制 (v0.68) */
let onlineMatching = false;
/** 我方槽位 (0=蓝方 1=红方; 服务器 RoomJoined 下发) */
let onlineMyIndex = 0;
/** v0.66 结算已完成标志: 已弹结算画面后, 对方离开不再弹掉线遮罩 (遮罩无退出路径且宽限逻辑依赖已停的 loop → 卡死) */
let matchEnded = false;

// ===== 终结演出 (Finisher) v0.86.0: 决胜击杀一次性演出 =====
// 时序: 命中冻结 0.8s → 慢放+镜头推近 0.8s → 定格+光晕 1.4s → 镜头回位 1.0s → 结算 (总 ~4.0s)
// 铁律: 全一次性定时阶段, 无长循环 (防电池/发热); 纯客户端表现, 不改变对局结果
// 用户验收定稿时序 (2026-08-10): 放慢 → 缓缓拉近+最后一击特效 → 定格+击杀者立绘放大转场到结算 (无回位, 总 5.0s)
const FINISHER_SLOWMO = 1.4;       // 放慢 (×0.25), 镜头不动
const FINISHER_CLOSEUP = 1.6;      // 镜头缓缓拉近击杀者 + 最后一击攻击特效
const FINISHER_FREEZEFRAME = 2.0;  // 定格: 光晕 + 击杀者立绘转场 (0.6s 后启动, 1.4s 到位)
const FINISHER_TIME_SCALE = 0.25;
const FINISHER_FLY_DELAY = 0.6;    // 定格后延迟启动立绘转场
const ZERO_INPUT: WasmInput = { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false };

interface FinisherState {
  phase: 'slowmo' | 'closeup' | 'freezeFrame';
  t: number; // 当前阶段已过秒数
  won: boolean;
  killerPos: { x: number; y: number };
  killerKey: HeroId; // 击杀者立绘 (转场 → 结算左侧立绘, 同图无缝)
  baseZoom: number;
  zoomTarget: number;
  winHeroNames: string[]; // 2v2 定格立绘 (4 人, 败方压暗)
  atkPlayed: boolean;  // 最后一击攻击特效已播
  flyStarted: boolean; // 击杀者立绘转场已启动
  onDone: () => void;
}
let finisher: FinisherState | null = null;
/** 2v2 对局相机/英雄引用 (onEnd2v2 网络回调路径的演出需要, 无 loop 作用域) */
let currentMatchCamera: Camera | null = null;
let currentTeamHeroes: Hero[] | null = null;
/** 本机玩家名 (localStorage 持久化) */
let playerName = localStorage.getItem('yjh-player-name') ?? '';
let toastTimer = 0;
/** 选地图阶段临时保存的已选英雄 ID（从 hero-select → map-select 透传） */
let pendingHeroId: HeroId | null = null;
/** 训练营配置 (ADR-0008): 设置浮层确认后暂存, startMatch 透传; null=普通 AI 对决 */
let pendingTraining: { dummy: boolean; killGoal: number; difficulty: AIDifficulty; enemyHeroId: HeroId } | null = null;
/** 当前对局是否为训练营 (一键结束按钮/结算分支/循环判定用; cleanupMatch 重置) */
let activeTrainingCamp = false;

/** 全局水印: 左下角两行 (版本/浏览器/系统 + IP/机型)，贯穿加载页到结算 */
function initWatermark(): void {
  const el = document.getElementById('watermark');
  if (!el) return;
  const ua = navigator.userAgent;

  let browser = '浏览器未知';
  if (/MicroMessenger/i.test(ua)) browser = '微信内置浏览器';
  else if (/QQBrowser\//.test(ua)) browser = `QQ浏览器 ${ua.match(/QQBrowser\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Edg\//.test(ua)) browser = `Edge ${ua.match(/Edg\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Chrome\//.test(ua)) browser = `Chrome ${ua.match(/Chrome\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Firefox\//.test(ua)) browser = `Firefox ${ua.match(/Firefox\/([\d.]+)/)?.[1] ?? ''}`;
  else if (/Safari\//.test(ua) && !/CriOS|Edg/.test(ua)) browser = `Safari ${ua.match(/Version\/([\d.]+)/)?.[1] ?? ''}`;

  let os = '系统未知';
  if (/Android/.test(ua)) os = `Android ${ua.match(/Android ([\d.]+)/)?.[1] ?? ''}`;
  else if (/iPhone|iPad|iPod/.test(ua)) os = `iOS ${ua.match(/OS ([\d_]+)/)?.[1]?.replace(/_/g, '.') ?? ''}`;
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = `macOS ${ua.match(/Mac OS X ([\d_.]+)/)?.[1]?.replace(/_/g, '.') ?? ''}`;
  else if (/Linux/.test(ua)) os = 'Linux';

  const device = detectDevice(ua);

  // 第一行: 版本/浏览器/系统; 第二行: IP/机型 (IP 异步获取, 失败显示未知)
  const row1 = `掠锋 · v${CURRENT_VERSION} · ${browser} · ${os}`;
  const setRow2 = (ip: string): void => {
    el.textContent = `${row1}\nIP ${ip} · ${device}`;
  };
  setRow2('获取中');
  // 多源尝试: icanhazip(纯文本) 为主, ipify(JSON) 兜底; 总超时 6s
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  const ipv4ish = (t: string): boolean => /(\d{1,3}\.){3}\d{1,3}/.test(t);
  (async () => {
    try {
      const r1 = await fetch('https://ipv4.icanhazip.com', { signal: ctrl.signal });
      if (r1.ok) {
        const t = (await r1.text()).trim();
        if (t && ipv4ish(t)) { setRow2(t); return; }
      }
    } catch { /* 尝试下一源 */ }
    try {
      const r2 = await fetch('https://api.ipify.org?format=json', { signal: ctrl.signal });
      if (r2.ok) {
        const d = await r2.json();
        if (d && typeof d.ip === 'string' && d.ip) { setRow2(d.ip); return; }
      }
    } catch { /* 兜底 */ }
    setRow2('未知');
  })().finally(() => clearTimeout(timer));
}

/** 从 UA 识别设备机型: 品牌型号 → Android 括号段裸型号 → 设备类型兜底 (保证有值) */
function detectDevice(ua: string): string {
  // 1) 品牌 + 型号 (品牌与型号以空格/连字符分隔; 纯裸型号交给第 2 步)
  const known = ua.match(
    /(iPhone[\d,A-Z]*|iPad[\d,A-Z]*|Pixel \d+(?: [A-Za-z]+)?|SM-[A-Z]\d{3}[A-Z]?|Xiaomi \d+[\w]*|Redmi \w+|HUAWEI [\w\-]+|HONOR \d+|MI \d+|OPPO \w+|vivo \w+|realme \w+|OnePlus \w+|MEIZU \w+)/i,
  );
  if (known) return known[0].trim();
  // 2) Android 括号段: 逐段取第一个像型号的 token (允许数字开头, 跳过系统/内核词)
  const seg = ua.match(/Android \d+;([^)]+)/)?.[1] ?? '';
  const tok = seg.split(';').map((s) => s.trim().split(/\s+/)[0]).find((t) =>
    /^[A-Za-z0-9][A-Za-z0-9\-]{3,23}$/.test(t)
    && !/^(MIUI|Xiaomi|Build|SamsungBrowser|wv|rv|AppleWebKit|Kernel|Linux)\b/i.test(t),
  );
  if (tok) return tok;
  // 3) 设备类型兜底
  if (/iPad|Tablet/.test(ua)) return '平板';
  if (/Mobile|Android|iPhone/.test(ua)) return '手机';
  return 'PC';
}

/** v0.71: 加载进度数字定时器 (模拟 0→88%, 真实加载完成后收满 100%) */
let ldPctTimer = 0;

/** v0.71: 加载完成 — 进度条收满 100% → 短暂定格 → 淡出加载页 (进入片头「点击全屏开始」界面) */
function finishLoading(): void {
  clearInterval(ldPctTimer);
  const fill = document.getElementById('ld-bar-fill');
  const pct = document.getElementById('ld-pct');
  const status = document.getElementById('load-status');
  if (fill) fill.style.width = '100%';
  if (pct) pct.textContent = '100%';
  if (status) status.textContent = '加载完成';
  setTimeout(() => {
    document.getElementById('loading')?.classList.add('hidden');
  }, 500);
}

/** v0.70.3: 字体设置 — misans=内置 MiSans / system=跟随系统 (设置→主题); DOM 由 html.font-system 类控制 */
const FONT_KEY = 'yjh-font';
function applyFontSelection(): void {
  document.documentElement.classList.toggle('font-system', (localStorage.getItem(FONT_KEY) ?? 'misans') === 'system');
}
/** v0.71.8: 界面质感 — on=毛玻璃(测试版, 吃性能) / off=标准(默认, 实色背景); DOM 由 html.glass 类控制 */
const GLASS_KEY = 'yjh-glass';
function applyGlassSelection(): void {
  document.documentElement.classList.toggle('glass', (localStorage.getItem(GLASS_KEY) ?? 'off') === 'on');
}
/** Pixi Text 字体栈 (随字体设置切换; 对局内 HUD 文字重进生效) */
function uiFontFamily(): string {
  return (localStorage.getItem(FONT_KEY) ?? 'misans') === 'system'
    ? 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
    : 'MiSans, system-ui, sans-serif';
}

/** 顶部英雄状态栏: 头像 + 名字 + 血条 + 护盾条 */
function createHeroStatus(hero: Hero, isSelf = false): { container: Container; update: () => void } {
  const container = new Container();
  const teamColor = hero.team === 'blue' ? Theme.color.ally.pixi : Theme.color.enemy.pixi;

  // 头像圆
  const avatar = new Graphics();
  avatar.circle(0, 0, 13).fill({ color: teamColor, alpha: 0.95 });
  avatar.circle(0, 0, 13).stroke({ width: 2, color: 0xffffff, alpha: 0.35 });

  // 名字
  const name = new Text({
    text: hero.def.name,
    style: { fontFamily: uiFontFamily(), fontSize: 12, fill: 0xffffff, fontWeight: 'bold' },
  });
  name.x = 19;
  name.y = -6;
  name.anchor.set(0, 0.5);

  // 血条
  const hpBg = new Graphics();
  hpBg.roundRect(19, 4, 110, 8, 4).fill({ color: Theme.color.hpBg.pixi, alpha: 0.8 });
  const hp = new Graphics();
  // v0.63 打击特效: 血条延迟白条 (扣血残留, 画在血条下方)
  const ghost = new Graphics();
  // v0.51.0: 护盾条 (血条下方, 同步损耗可视化)
  const shield = new Graphics();

  container.addChild(avatar, name, hpBg, ghost, hp, shield);

  // v0.61.0-beta17: 血条/护盾脏检查 (值未变化不重绘, 消除每帧 4 个 roundRect 的恒定开销)
  // v0.61.0-beta19: 量化到 2% 才重绘 — 每帧重建 Graphics 上传 GPU buffer 是 Pixi render 帧时间大头
  let lastDrawn = -1;
  let lastColor = -1;
  let lastShieldRatio = -1;
  // v0.63: 血条延迟白条状态 — 扣血时白条从旧值延迟 300ms 回填到新值 (数值仍即时)
  let prevRatio = -1;   // 上一帧真实比例 (扣血检测, 与重绘阈值解耦)
  let ghostRatio = -1;  // 白条残留比例 (-1 = 无残留)
  let ghostTimer = 0;   // 回填剩余时间 (秒)
  let lastGhostDrawn = -1;
  const update = (): void => {
    const ratio = hero.hpRatio;
    const color = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
    // 扣血/加血检测 (基于上一帧真实值)
    if (prevRatio >= 0) {
      if (ratio < prevRatio - 0.001) {
        if (ghostRatio < 0) ghostRatio = prevRatio; // 白条残留 = 扣血前显示值
        ghostTimer = 0.4; // 延迟回填窗口
      } else if (ratio > prevRatio + 0.001) {
        ghostRatio = -1; // 加血: 无残留
        ghostTimer = 0;
      }
    }
    prevRatio = ratio;
    if (Math.abs(ratio - lastDrawn) >= 0.02 || color !== lastColor) {
      lastDrawn = ratio;
      lastColor = color;
      hp.clear();
      if (ratio > 0) {
        hp.roundRect(19, 4, 110 * ratio, 8, 4).fill(color);
      }
    }
    // v0.63: 白条延迟回填 (脏检查量化 2%)
    if (ghostRatio >= 0) {
      if (ghostTimer > 0) {
        ghostTimer -= 1 / 60;
        const k = Math.max(0, ghostTimer / 0.4);
        ghostRatio = ratio + (ghostRatio - ratio) * k;
        if (ghostRatio <= ratio + 0.001) ghostRatio = -1; // 回填完成, 残留消失
      }
      if (ghostRatio >= 0 && Math.abs(ghostRatio - lastGhostDrawn) >= 0.02) {
        lastGhostDrawn = ghostRatio;
        ghost.clear();
        ghost.roundRect(19, 4, 110 * ghostRatio, 8, 4).fill({ color: 0xffffff, alpha: 0.7 });
      }
    } else if (lastGhostDrawn >= 0) {
      lastGhostDrawn = -1;
      ghost.clear();
    }
    // v0.51.0: 护盾条绘制
    const sr = hero.shield > 0 && hero.isAlive ? Math.min(1, hero.shield / hero.shieldMax) : 0;
    if (Math.abs(sr - lastShieldRatio) >= 0.02) {
      lastShieldRatio = sr;
      shield.clear();
      if (sr > 0) {
        shield.roundRect(19, 13, 110, 3, 1).fill({ color: 0x1a3a1a, alpha: 0.8 });
        shield.roundRect(19, 13, 110 * sr, 3, 1).fill({ color: 0x60e060, alpha: 0.95 });
      }
    }
    // v0.65.1: 敌方隐身时顶部状态也完全隐藏 (真隐身, 不给任何提示)
    container.alpha = hero.isAlive ? (hero.invisible && !isSelf ? 0 : 1) : 0.4;
  };

  return { container, update };
}

/** 2v2 对局 HUD (工单 2V2 前端 UI): 4 血条 (snap2v2 契约) + 队伍比分
 *  数据源: heroes[4] 固定槽位序 (0,1=蓝 2,3=红), meIndex=自己, teamScores=[蓝,红]
 *  布局: 蓝队左上并排 / 红队右上并排 / 队伍比分顶部中间 (设计文档 §2.2)
 *  实施工单在 mode==='2v2' 时调用渲染; 本函数只做 UI, 不改判定
 *  (export: 作为实施工单接入点, 避免 noUnusedLocals) */
export function build2v2Hud(
  app: GameApp,
  heroes: Hero[],
  meIndex: number,
  teamScores: [number, number],
): { statuses: ReturnType<typeof createHeroStatus>[]; updateScores: (s: [number, number]) => void } {
  const statuses = heroes.map((h, i) => createHeroStatus(h, i === meIndex));
  statuses.forEach((st) => app.hud.addChild(st.container));
  const w = app.screen.width;
  // 蓝队 (槽 0,1) 左上; 红队 (槽 2,3) 右上
  statuses[0]?.container.position.set(8, 6);
  statuses[1]?.container.position.set(160, 6);
  statuses[2]?.container.position.set(w - 168, 6);
  statuses[3]?.container.position.set(w - 320, 6);
  // 队伍比分 (顶部中间, 10 分制)
  const scoreText = new Text({
    text: `蓝 ${teamScores[0]} : ${teamScores[1]} 红`,
    style: { fontFamily: uiFontFamily(), fontSize: 18, fill: 0xffffff, fontWeight: 'bold' },
  });
  scoreText.anchor.set(0.5);
  scoreText.x = w / 2;
  scoreText.y = 14;
  app.hud.addChild(scoreText);
  const updateScores = (s: [number, number]): void => {
    scoreText.text = `蓝 ${s[0]} : ${s[1]} 红`;
  };
  return { statuses, updateScores };
}

/** 2v2 结算画面 (工单 2V2 前端 UI): 队伍比分 + 总伤害 + 本队个人击杀/MVP
 *  数据源契约 match_end (mode:'2v2'): winner(blue/red/draw) + teamScores + totalDamage + kills[4]
 *  胜负按 me 队伍转 win/lose/draw; 实施工单收到 match_end 后调用
 *  (export: 作为实施工单接入点) */
/* ==================== 结算界面 (瓦风全屏): 辅助函数 ==================== */
const NAME_TO_HERO_ID: Record<string, HeroId> = (() => {
  const m: Record<string, HeroId> = {};
  for (const k of Object.keys(HEROES) as HeroId[]) m[HEROES[k].name] = k;
  return m;
})();
const ROLE_LABEL: Record<string, string> = { burst: '爆发型', sustain: '持续型', marksman: '射手型', assassin: '刺客型' };

/** 重播结算入场动画 (一次性, 非热路径允许重动效) */
function playResultAnim(): void {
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
function animateScoreText(el: HTMLElement, a: number, b: number, dur = 620, onDone?: () => void): void {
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
function pulseScoreEl(el: HTMLElement): void {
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

/** 1v1 对阵渲染 */
function render1v1Vs(pKey: HeroId, eKey: HeroId, pKills: number, eKills: number, state: 'win' | 'lose' | 'draw'): void {
  const vs = document.getElementById('mrVs');
  if (!vs) return;
  const pd = HEROES[pKey];
  const ed = HEROES[eKey];
  vs.innerHTML =
    `<div class="mr-fighter ${state === 'win' ? 'win-side' : ''}">` +
    `<div class="f-ava"><img src="${pd.avatar}" alt=""></div>` +
    `<div class="f-meta"><span class="f-name">${pd.name}</span><span class="f-kills">击杀 ${pKills}</span></div></div>` +
    `<div class="mr-vsmark">VS</div>` +
    `<div class="mr-fighter ${state === 'lose' ? 'win-side' : ''}">` +
    `<div class="f-ava"><img src="${ed.avatar}" alt=""></div>` +
    `<div class="f-meta"><span class="f-name">${ed.name}</span><span class="f-kills">击杀 ${eKills}</span></div></div>`;
}
/** 1v1 大立绘 + 铭牌 */
function render1v1Hero(key: HeroId): void {
  const wrap = document.getElementById('mrHeroes');
  if (!wrap) return;
  const def = HEROES[key];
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
function finisherTick(dt: number, slowmoStep: () => void): boolean {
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
function finisherCamera(camera: Camera): void {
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
  // 起点: 画面中心 (镜头已锁定击杀者) 半透明叠化浮现
  fly.style.transition = 'none';
  fly.style.left = '50%';
  fly.style.top = '45%';
  fly.style.width = '14%';
  fly.style.opacity = '0.35';
  void fly.offsetWidth; // 强制重排, 让 transition 生效
  // 逐渐放大 + 移动到结算左侧立绘位 (1.4s 缓动), 叠化到不透明
  fly.style.transition =
    'left 1.4s cubic-bezier(.22,1,.36,1), top 1.4s cubic-bezier(.22,1,.36,1), ' +
    'width 1.4s cubic-bezier(.22,1,.36,1), opacity .45s ease';
  fly.style.left = '5%';
  fly.style.top = '54%';
  fly.style.width = '30%';
  fly.style.opacity = '1';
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

/** 顶部固定状态栏 (v0.68): 右侧内容随 大厅/设置 切换 (ID/主题/改名 ⇄ 更新日志) */
function updateTopbar(active: 'lobby' | 'settings'): void {
  const user = document.getElementById('topbar-user');
  const changelog = document.getElementById('btn-changelog');
  if (user) user.style.display = active === 'lobby' ? '' : 'none';
  if (changelog) changelog.style.display = active === 'settings' ? '' : 'none';
}

/** 显示/隐藏 DOM 遮罩层 (大厅显示时刷新玩家 ID/版本/地图; 顶部状态栏仅大厅/设置/弹窗显示, 选人/地图等界面隐藏) */
function showOverlay(id: string, visible: boolean): void {
  document.getElementById(id)?.classList.toggle('hidden', !visible);
  const topbar = document.getElementById('topbar');
  if (topbar) {
    if (id === 'lobby' || id === 'settings') {
      topbar.classList.toggle('hidden', !visible);
    } else if (id === 'theme-picker' || id === 'rename-dialog') {
      if (visible) topbar.classList.remove('hidden'); // 弹窗打开: 固定状态栏保留; 关闭: 不动 (底下仍是大厅/设置)
    } else if (visible) {
      topbar.classList.add('hidden'); // 选人/地图等界面有自己的顶部栏
    }
  }
  if (id === 'lobby' && visible) {
    refreshLobby();
    setNavTab('lobby');
    resumeLobbyBgm(); // v0.68.4: 回到大厅重新播放开场音乐 (start 幂等, 已在播不重复)
  }
}

/** v0.68.4→v0.69: 进入/回到大厅 → 开场曲与大厅曲 crossfade (intro.ts fadeToLobby 统一处理开关/降级) */
function resumeLobbyBgm(): void {
  getIntroBgm()?.fadeToLobby();
}

/** v0.68.6: 音乐设置 localStorage — 大厅播放开关(默认开) / 音乐音量(0~100, 默认 80) */
const BGM_LOBBY_KEY = 'yjh-bgm-lobby';
const BGM_VOL_KEY = 'yjh-bgm-volume';
/** v0.69.3: 大厅专属音乐开关 (测试版, 默认关 — 关=开场曲延续, 开=进大厅播专属音乐+crossfade) */
const LOBBY_BGM_KEY = 'yjh-lobby-bgm';
/** v0.69.7: 音乐流式传输开关 (默认关 — 关=完整版单文件循环, 开=分段流式) */
const LOBBY_STREAM_KEY = 'yjh-lobby-stream';

function readBgmLobby(): string {
  return localStorage.getItem(BGM_LOBBY_KEY) ?? '1';
}

function readLobbyBgm(): string {
  return localStorage.getItem(LOBBY_BGM_KEY) ?? '0'; // 默认关
}

function readLobbyStream(): string {
  return localStorage.getItem(LOBBY_STREAM_KEY) ?? '0'; // 默认关=完整版
}

function readBgmVolume(): number {
  const v = Number(localStorage.getItem(BGM_VOL_KEY));
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : 80;
}

/** 应用音乐音量 (设置页滑杆实时调用; 持久化 + 同步 BGM) */
function applyBgmVolume(v: number): void {
  localStorage.setItem(BGM_VOL_KEY, String(v));
  getIntroBgm()?.setVolume(v / 100);
}

/** 顶部导航标签激活态: 大厅与设置界面的"游戏/设置"标签联动 (v0.54.3) */
function setNavTab(active: 'lobby' | 'settings'): void {
  document.querySelectorAll<HTMLElement>('.nav-tab').forEach((el) => {
    el.classList.toggle('on', el.dataset.tab === active);
  });
  updateTopbar(active); // 顶部固定状态栏右侧内容跟随界面
}

/** 从设置界面返回: 按进入来源恢复大厅/本地对局/在线对局 (v0.54.3; v0.75.0 健壮化: 对局已结束则回大厅) */
function backFromSettings(): void {
  showOverlay('settings', false);
  const matchAlive =
    settingsReturnTo === 'match' && currentLoop &&
    // 在线对局: 必须未结束 (winner 未定) 才恢复; 本地对局: currentLoop 存在即可
    (!currentNetMatch || !currentNetMatch.winner);
  if (matchAlive) {
    currentLoop!.start(); // 恢复暂停的对局
    currentNetMatch?.stopHeartbeat(); // 恢复后停止保活心跳
  } else {
    showOverlay('lobby', true);
  }
}

/** 刷新大厅动态信息: 玩家在线 ID / 版本 / 当前地图 (v0.54.0) */
function refreshLobby(): void {
  const name = playerName || '新玩家';
  const idEl = document.getElementById('lobby-player-id');
  if (idEl) idEl.textContent = name;
  const nameEl = document.getElementById('lb-player-name');
  if (nameEl) nameEl.textContent = name;
  const verEl = document.getElementById('lb-ver');
  if (verEl) verEl.textContent = `v${CURRENT_VERSION}`;
  const mapEl = document.getElementById('lb-map');
  if (mapEl) mapEl.textContent = MAP_NAMES[getSelectedMapId()] ?? '标准竞技场';
}

/** AI 难度 localStorage key (v0.60.0) */
const AI_DIFF_KEY = 'yjh-ai-difficulty';

/** 读取 AI 难度 (大厅选择, localStorage 持久化; 缺省 normal) */
function readAIDifficulty(): AIDifficulty {
  const v = localStorage.getItem(AI_DIFF_KEY);
  return v === 'rookie' || v === 'normal' || v === 'hard' ? v : 'normal';
}

/** 统一 PLAY 大按钮文案 (v0.68.8): solo=开始对局 / multi 匹配中=取消匹配 / multi 空闲=开始匹配(2v2) */
function updatePlayBtn(): void {
  const playBtn = document.getElementById('btn-play');
  if (!playBtn) return;
  if (lobbyMode === 'solo') {
    playBtn.textContent = '开始对局';
  } else if (onlineMatching) {
    playBtn.textContent = '取消匹配'; // 匹配中 PLAY 即取消按钮 (无独立取消钮, 面板只显示状态)
  } else {
    playBtn.textContent = onlineSize === '2v2' ? '开始匹配 (2v2)' : '开始匹配';
  }
}

/** 设置大厅模式 (v0.68): 模式卡选中态 / PLAY 文案 / AI 难度显隐 / 在线子面板显隐 统一联动 */
function setLobbyMode(m: 'solo' | 'multi'): void {
  lobbyMode = m;
  document.querySelectorAll<HTMLElement>('.lb-mode[data-mode]').forEach((el) => {
    el.classList.toggle('selected', el.dataset.mode === m);
  });
  const subEl = document.getElementById('lb-mode-sub');
  const diffEl = document.getElementById('lb-diff');
  const onlinePanel = document.getElementById('lb-online');
  updatePlayBtn();
  if (subEl) subEl.textContent = m === 'solo' ? '单人对决 · 先击杀 3 次获胜' : '在线对战 · 快速匹配';
  diffEl?.classList.toggle('hidden', m !== 'solo'); // AI 难度仅在 AI 对决模式显示
  onlinePanel?.classList.toggle('hidden', m !== 'multi'); // 在线子面板仅在真人在线模式显示
  // 匹配中切回单人 → 取消匹配 (防止匹配队列悬挂)
  if (m === 'solo' && onlineMatching) {
    currentNetMatch?.cancelQueue();
    onlineMatching = false;
    hideOnlinePanels();
    setOnlineStatus(currentNetMatch ? '已连接 · 可快速匹配' : '未连接');
    updatePlayBtn();
  }
}

/** 游戏大厅: 原创硬边竞技风格 — AI 对决 / 真人在线 + PLAY 按钮 + 设置 (v0.54.0, v0.68 联机并入首页) */
function setupLobby(): void {
  refreshLobby();
  const playBtn = document.getElementById('btn-play');
  // v0.60.0: AI 难度选择 (仅单人显示, 选中态持久化)
  const diffBtns = document.querySelectorAll<HTMLElement>('.lb-diff-btn');
  const setDifficulty = (d: AIDifficulty): void => {
    localStorage.setItem(AI_DIFF_KEY, d);
    diffBtns.forEach((el) => el.classList.toggle('selected', el.dataset.diff === d));
  };
  setDifficulty(readAIDifficulty());
  diffBtns.forEach((el) => el.addEventListener('click', () => setDifficulty((el.dataset.diff as AIDifficulty) ?? 'normal')));

  // 模式切换: 单人(AI 对决) / 多人(真人在线) — 联动由 setLobbyMode 统一处理
  document.querySelectorAll<HTMLElement>('.lb-mode[data-mode]').forEach((el) => {
    el.addEventListener('click', () => setLobbyMode(el.dataset.mode === 'multi' ? 'multi' : 'solo'));
  });
  setLobbyMode('solo');

  // PLAY: 单人→选人; 多人→连接+进选人 (匹配中再点=取消, 取消走 PLAY 大按钮)
  playBtn?.addEventListener('click', () => {
    sound.init();
    if (lobbyMode === 'solo') {
      pendingTraining = null; // AI 对决: 训练营配置不残留 (训练营走左侧小按钮)
      const sub = document.getElementById('select-sub');
      if (sub) sub.textContent = '先击杀对方 3 次获胜';
      showOverlay('lobby', false);
      showOverlay('hero-select', true);
      return;
    }
    // 多人在线: 匹配中 → 取消
    if (onlineMatching) {
      pendingTraining = null; // 在线路径不残留训练营配置
      currentNetMatch?.cancelQueue();
      onlineMatching = false;
      hideOnlinePanels();
      setOnlineStatus(currentNetMatch ? '已连接 · 可快速匹配' : '未连接');
      updatePlayBtn();
      toast('已取消匹配');
      return;
    }
    // 未连接 → 先连接再进选人 (连接失败留在首页)
    if (!currentNetMatch) {
      toast('正在连接服务器，请稍候');
      void connectOnline();
      return;
    }
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = onlineSize === '2v2' ? '2V2 快速匹配 · 选择你的英雄' : '快速匹配 · 选择你的英雄';
    enterOnlineSelect();
  });

  document.getElementById('nav-settings')?.addEventListener('click', () => {
    sound.init();
    settingsReturnTo = 'lobby';
    setNavTab('settings');
    showOverlay('lobby', false);
    showOverlay('settings', true);
  });

  // 大厅"游戏"标签: 若正停留在设置界面则切回 (兜底, 通常设置界面的"游戏"标签负责返回)
  document.getElementById('nav-lobby')?.addEventListener('click', () => {
    if (document.getElementById('settings')?.classList.contains('hidden')) return;
    backFromSettings();
  });

  // 更改名称 (v0.54.1): 大厅入口弹窗, 与在线模式共用同一玩家名称
  document.getElementById('btn-lobby-rename')?.addEventListener('click', () => {
    sound.init();
    const input = document.getElementById('rename-input') as HTMLInputElement | null;
    if (input) input.value = playerName;
    showOverlay('rename-dialog', true);
  });
  document.getElementById('btn-rename-confirm')?.addEventListener('click', () => {
    const input = document.getElementById('rename-input') as HTMLInputElement | null;
    const name = (input?.value ?? '').trim().slice(0, 12);
    if (!name) {
      toast('名称不能为空');
      return;
    }
    playerName = name;
    localStorage.setItem('yjh-player-name', name);
    refreshLobby();
    showOverlay('rename-dialog', false);
    toast('名称已保存');
  });
  document.getElementById('btn-rename-cancel')?.addEventListener('click', () => {
    showOverlay('rename-dialog', false);
  });

  // 主题 (v0.55.8): 大厅顶部入口弹窗, 全局界面 + 对局 HUD 实时切换
  document.getElementById('btn-lobby-theme')?.addEventListener('click', () => {
    sound.init();
    buildThemePicker();
    refreshThemeSelection();
    showOverlay('theme-picker', true);
  });
  document.getElementById('btn-tp-close')?.addEventListener('click', () => {
    showOverlay('theme-picker', false);
  });
}

// ===== 训练营 (ADR-0008): 设置浮层 — 对手/目标击杀/难度/对手英雄 → 暂存 pendingTraining =====
function setupTrainingCamp(): void {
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

// ===== 在线对战 (v0.68 联机大厅并入首页): 连接 → 首页内嵌面板匹配中 → 服务器 MatchStart =====

/** 刷新在线面板状态文本 (首页在线子面板) */
function setOnlineStatus(text: string): void {
  const el = document.getElementById('ol2-status');
  if (el) el.textContent = text;
}

/** 隐藏在线工作台面板 (取消匹配/切模式时) */
function hideOnlinePanels(): void {
  document.getElementById('ol2-panel')?.classList.add('hidden');
}

/** 显示匹配中面板 (服务器 Queueing 确认后) */
function showMatchingPanel(heroName: string): void {
  document.getElementById('ol2-panel')?.classList.remove('hidden');
  document.getElementById('ol2-match')?.classList.remove('hidden');
  const hint = document.getElementById('mm-hint');
  if (hint) hint.textContent = heroName ? `已选择：${heroName} · 正在寻找队友…` : '正在寻找对手…';
  setOnlineStatus('匹配中…');
  anchorOldMatchPanel(); // v0.69.8: 旧版面板出现在取消匹配按钮正下方
}

/** 连接服务器 (PLAY「真人在线」时自动调用; 失败可重试) */
async function connectOnline(): Promise<void> {
  if (currentNetMatch) return;
  setOnlineStatus('连接中…');
  try {
    currentNetMatch = await NetMatch.connect(playerName || '新玩家', {
      onRoom: (room) => {
        // 快速匹配: 服务器建房后回传槽位 (0=蓝 1=红; 2v2 交替分队) — 仅记录, 无房间等待界面
        if (!room) return;
        onlineMyIndex = room.index;
        setOnlineStatus(onlineMyIndex === 0 ? '匹配成功 · 蓝方' : '匹配成功 · 红方');
      },
      onQueueing: () => {
        onlineMatching = true;
        updatePlayBtn();
        showMatchingPanel('');
      },
      onQueueCancelled: () => {
        onlineMatching = false;
        updatePlayBtn();
        hideOnlinePanels();
        setOnlineStatus('已连接 · 可快速匹配');
      },
      onPeerLeft: (message) => {
        // v0.75.0: 服务器已删除重连机制 — 任一方退出即立即判负 (match_end 结算),
        // 此回调不再被触发, 保留兜底提示
        if (matchEnded) {
          toast('对方已离开本局');
          return;
        }
        toast(message);
      },
      onDisconnect: () => {
        toast('与服务器断开连接');
        setOnlineStatus('已断开');
        currentNetMatch = null;
        onlineMatching = false;
        updatePlayBtn();
      },
      onError: (msg) => toast(msg),
      onEnd2v2: (data) => {
        // 2v2 结算: 服务器 match_end (mode=2v2) → 有胜负先播终结演出 (v0.86.0) 再展示 2v2 结算画面
        const showIt = (): void => {
          showResult2v2({
            ...data,
            kills: [data.kills[0] ?? 0, data.kills[1] ?? 0, data.kills[2] ?? 0, data.kills[3] ?? 0],
          });
          currentLoop?.stop();
        };
        if (data.winner === 'draw') { showIt(); return; } // 平局无决胜击杀
        const cam = currentMatchCamera;
        const heroes = currentTeamHeroes;
        if (!cam || !heroes || heroes.length < 4) { showIt(); return; } // 防御: 无镜头/英雄引用直接结算
        const winTeam: 'blue' | 'red' = data.winner === 'red' ? 'red' : 'blue';
        const winHeroIdx = winTeam === 'blue' ? 0 : 2;
        const winHero = (winTeam === 'blue' ? heroes[0] : heroes[2])!;
        playFinisher({
          won: data.winner === data.myTeam,
          killerPos: { x: winHero.pos.x, y: winHero.pos.y },
          killerKey: (NAME_TO_HERO_ID[data.heroNames[winHeroIdx]] ?? 'wuxiaojun') as HeroId,
          baseZoom: cam.zoom, zoomMul: 1.15,
          heroNames: data.heroNames, winTeam,
          onDone: showIt,
        });
      },
    });
    setOnlineStatus('已连接 · 可快速匹配');
  } catch (e) {
    console.error('[在线] 连接失败', e);
    setOnlineStatus('连接失败');
    toast('无法连接服务器，请确认服务器已启动');
    currentNetMatch = null;
  }
}

/** 断开服务器连接 */
function disconnectOnline(): void {
  currentNetMatch?.destroy();
  currentNetMatch = null;
  onlineAction = null;
  onlineMatching = false;
  updatePlayBtn();
  hideOnlinePanels();
  setOnlineStatus('未连接');
}

/** 在线选人流程 (复用 hero-select → map-select, 确认后入快速匹配队列) */
function enterOnlineSelect(): void {
  onlineAction = 'queue';
  showOverlay('lobby', false);
  showOverlay('hero-select', true);
}

/** 在线对局: 等待对手 → 服务器 MatchStart → 开战 (1v1 / 2v2 分流) */
function startOnlineMatch(): void {
  const net = currentNetMatch;
  if (!net) return;
  void net.waitForMatchStart().then((info) => {
    enterFullscreen();
    onlineMatching = false;
    updatePlayBtn();
    showOverlay('lobby', false);
    if (info.mode === '2v2') {
      void startMatch2v2(info.mapId, info);
    } else {
      startMatch(info.playerHeroId, info.mapId, 'online', info);
    }
  });
}

/** 首页在线子面板接线 (v0.68): 人数切换 (PLAY 开始/取消已由 setupLobby 处理) */
function setupOnlinePanel(): void {
  // 人数模式切换 (2v2): 默认 1v1, 只影响匹配人数与文案
  const osTags = document.querySelectorAll<HTMLElement>('#ol2-size .os-tag');
  const refreshSizeTexts = (sz: '1v1' | '2v2'): void => {
    // 匹配中副文案 (2v2 提示)
    const hint = document.getElementById('mm-hint');
    if (hint && hint.textContent) hint.textContent = sz === '2v2' ? '2V2 · 正在寻找队友…' : '正在寻找对手…';
    hideOnlinePanels();
  };
  osTags.forEach((el) => el.addEventListener('click', () => {
    sound.init();
    const sz = el.dataset.size === '2v2' ? '2v2' : '1v1';
    onlineSize = sz;
    osTags.forEach((t) => t.classList.toggle('active', t === el));
    // 未匹配中: PLAY 文案随人数切换 (匹配中保持「取消匹配」)
    if (!onlineMatching && lobbyMode === 'multi') {
      updatePlayBtn();
    }
    refreshSizeTexts(sz);
  }));
}

/** 统一主题切换: 持久化 + 注入 DOM 变量 + 同步所有入口 active 态 */
function applyPaletteSelection(key: PaletteKey): void {
  setPalette(key);
  applyThemeToDOM();
  refreshThemeSelection();
  toast(`主题已切换：${PALETTE_NAMES[key]}`);
}

/** 刷新所有主题入口 (设置页 set-tag + 大厅弹窗 tp-item) 的选中态 */
function refreshThemeSelection(): void {
  const key = Theme.paletteKey;
  document.querySelectorAll<HTMLElement>('.set-tag[data-palette], .tp-item[data-palette]').forEach((el) => {
    el.classList.toggle('active', el.dataset.palette === key);
  });
}

/** 构建大厅主题弹窗选项 (从 PALETTES 动态生成, 增删主题自动同步) */
function buildThemePicker(): void {
  const list = document.getElementById('tp-list');
  if (!list || list.childElementCount > 0) return;
  const entries = Object.entries(PALETTES) as [PaletteKey, PaletteColor][];
  for (const [key, p] of entries) {
    const item = document.createElement('button');
    item.className = 'tp-item';
    item.dataset.palette = key;
    item.innerHTML =
      `<span class="swatch" style="background:${p.ally.css}"></span>` +
      `<span class="swatch" style="background:${p.enemy.css}"></span>` +
      `<span class="tp-name">${PALETTE_NAMES[key]}</span>`;
    item.addEventListener('click', () => {
      applyPaletteSelection(key);
      showOverlay('theme-picker', false);
    });
    list.appendChild(item);
  }
}

/** UI 版本 localStorage key (v0.68): 新版(联机大厅并入首页) / 旧版(经典布局无真人在线入口) */
const UI_VERSION_KEY = 'yjh-ui-version';
type UiVersion = 'new' | 'old';

/** 读取 UI 版本 (缺省新版) */
function readUiVersion(): UiVersion {
  return localStorage.getItem(UI_VERSION_KEY) === 'old' ? 'old' : 'new';
}

/** 应用 UI 版本: 切 html.ui-old class + 标题 DOM 位置(新版→玩家卡上方, 旧版→PLAY 区) + 设置页选中态; 旧版强制回单人 (真人在线入口不可用) */
function applyUiVersion(v: UiVersion): void {
  localStorage.setItem(UI_VERSION_KEY, v);
  document.documentElement.classList.toggle('ui-old', v === 'old');
  // 标题 DOM 位置: 新版→hero 顶部; 旧版→PLAY 区 (SELECT MODE 之后, 与服务器 v0.60.2 一致)
  const title = document.querySelector<HTMLElement>('.lb-hero .lb-title, .lb-play .lb-title');
  const hero = document.querySelector<HTMLElement>('.lb-hero');
  const playTag = document.querySelector<HTMLElement>('.lb-p-tag');
  if (title) {
    if (v === 'old' && playTag) playTag.after(title);
    else if (v === 'new' && hero) hero.prepend(title);
  }
  document.querySelectorAll<HTMLElement>('.set-tag[data-ui]').forEach((el) => {
    el.classList.toggle('active', el.dataset.ui === v);
  });
  // v0.69.8: 旧版匹配面板锚定到「取消匹配」按钮正下方 (标题 DOM 移动可能改变 PLAY 区高度)
  anchorOldMatchPanel();
}

/** v0.69.8: 旧版 UI 匹配面板锚定到「取消匹配」(PLAY 大按钮) 正下方 (右下角) — 不占模式区, 不遮挡真人在线按钮 */
function anchorOldMatchPanel(): void {
  const panel = document.getElementById('ol2-panel');
  const play = document.querySelector<HTMLElement>('.lb-play');
  if (!panel || !play) return;
  // 新版 UI 或竖屏兜底 (纵向堆叠): 保持面板在模式区内文档流, 清除浮动定位
  if (!document.documentElement.classList.contains('ui-old')
    || window.matchMedia('(orientation: portrait) and (pointer: coarse)').matches) {
    panel.style.top = '';
    panel.style.right = '';
    panel.style.width = '';
    return;
  }
  // position:fixed 相对视口 (= #lobby inset 0), 面板右缘/宽度与 PLAY 大按钮精确对齐
  const pr = play.getBoundingClientRect();
  panel.style.top = `${Math.round(pr.bottom + 8)}px`;
  panel.style.right = `${Math.round(window.innerWidth - pr.right)}px`;
  panel.style.width = `${Math.round(pr.width)}px`;
}

let oldPanelObserver: ResizeObserver | null = null;
/** 监听 PLAY 区尺寸变化 (切版本/窗口缩放/标题字号) 自动重锚匹配面板 */
function initOldMatchPanelAnchor(): void {
  const play = document.querySelector<HTMLElement>('.lb-play');
  if (!play || oldPanelObserver) return;
  oldPanelObserver = new ResizeObserver(() => anchorOldMatchPanel());
  oldPanelObserver.observe(play);
  // v0.69.8: 大厅 overlayIn 动画期间 transform 平移会污染 getBoundingClientRect → 动画结束重锚一次
  document.getElementById('lobby')?.addEventListener('animationend', (e) => {
    if (e.animationName === 'overlayIn') anchorOldMatchPanel();
  });
}

/** 设置界面: 标签页(画质/主题/声音/按键与HUD) + 各设置项 */
function setupSettings(): void {
  // 左侧标签页切换右侧内容
  const tabs = document.querySelectorAll<HTMLElement>('.set-tab');
  const pages = document.querySelectorAll<HTMLElement>('.set-page');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      tabs.forEach((t) => t.classList.toggle('active', t === tab));
      pages.forEach((p) => p.classList.toggle('hidden', p.dataset.page !== name));
    });
  });

  // v0.73.0: 游戏标签页 — 缓存清除 (清 Cache Storage + 自动重启, localStorage 设置保留)
  const btnClearCache = document.getElementById('btn-clear-cache') as HTMLButtonElement | null;
  btnClearCache?.addEventListener('click', async () => {
    if (btnClearCache.disabled) return;
    btnClearCache.textContent = '正在清除...';
    btnClearCache.disabled = true;
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {
      /* 无 Cache Storage 则忽略 */
    }
    // 清掉版本刷新标记, 让重启后能再次检测 (与 versionCheck 共用)
    sessionStorage.removeItem('yjh-version-refreshed');
    location.reload(); // 自动重启网站 (加载最新资源)
  });
  // 版本信息 (游戏标签页)
  const verEl = document.getElementById('set-game-version');
  if (verEl) verEl.textContent = `掠锋 v${CURRENT_VERSION}`;

  // UI 版本 (v0.68): 新版(联机并入首页) / 旧版(经典布局无在线)
  applyUiVersion(readUiVersion());
  document.querySelectorAll<HTMLElement>('.set-tag[data-ui]').forEach((el) => {
    el.addEventListener('click', () => {
      const v = el.dataset.ui as UiVersion | undefined;
      if (!v || v === readUiVersion()) return;
      applyUiVersion(v);
      toast(v === 'new' ? '已切换新版 UI' : '已切换旧版 UI');
    });
  });

  // 画质档位 (v0.61.0-beta23: 预设低/中/高/自定义 + 自定义分辨率/特效, 实时生效)
  const qualityRow = document.getElementById('quality-row');
  applyQualityUi();
  qualityRow?.querySelectorAll<HTMLElement>('.set-tag').forEach((el) => {
    el.addEventListener('click', () => {
      const t = el.dataset.tier as QualityTier | undefined;
      if (!t) return;
      setQualityTier(t);
      applyQualityUi();
      applyQualityLive();
    });
  });

  // 主题配色 (v0.55.8: 与大厅弹窗共用统一切换逻辑)
  document.querySelectorAll<HTMLElement>('.set-tag[data-palette]').forEach((el) => {
    const p = el.dataset.palette as PaletteKey | undefined;
    el.classList.toggle('active', p === Theme.paletteKey);
    el.addEventListener('click', () => {
      if (!p) return;
      applyPaletteSelection(p);
    });
  });

  // v0.70.3: 字体选择 (MiSans 内置 / 系统字体) — DOM 即时生效, 对局 HUD 重进生效
  const fontBtns = document.querySelectorAll<HTMLElement>('#font-row .set-tag');
  const refreshFont = (): void => {
    const cur = localStorage.getItem(FONT_KEY) ?? 'misans';
    fontBtns.forEach((el) => el.classList.toggle('active', el.dataset.font === cur));
  };
  fontBtns.forEach((el) => el.addEventListener('click', () => {
    localStorage.setItem(FONT_KEY, el.dataset.font ?? 'misans');
    applyFontSelection();
    refreshFont();
    toast(el.dataset.font === 'system' ? '已切换为系统字体' : '已切换为 MiSans 字体');
  }));
  refreshFont();

  // v0.71.5: 界面质感 (毛玻璃测试版 / 标准) — DOM 即时生效; 默认标准(实色背景)
  const glassBtns = document.querySelectorAll<HTMLElement>('#glass-row .set-tag');
  const refreshGlass = (): void => {
    const cur = localStorage.getItem(GLASS_KEY) ?? 'off';
    glassBtns.forEach((el) => el.classList.toggle('active', el.dataset.glass === cur));
  };
  glassBtns.forEach((el) => el.addEventListener('click', () => {
    localStorage.setItem(GLASS_KEY, el.dataset.glass ?? 'off');
    applyGlassSelection();
    refreshGlass();
    toast(el.dataset.glass === 'on' ? '已开启毛玻璃效果（测试版，可能影响流畅度）' : '已切换为标准界面');
  }));
  refreshGlass();

  // 音量
  const volSlider = document.getElementById('vol-slider') as HTMLInputElement | null;
  if (volSlider) {
    volSlider.value = String(Math.round(sound.volume * 100));
    volSlider.addEventListener('input', () => {
      sound.volume = Number(volSlider.value) / 100;
    });
  }

  // 音效开关 (文字直接反映当前声音状态，避免"开启/关闭"歧义)
  const muteBtn = document.getElementById('btn-mute') as HTMLButtonElement | null;
  const updateMute = (): void => {
    if (!muteBtn) return;
    muteBtn.textContent = sound.muted ? '声音：关' : '声音：开';
    muteBtn.style.background = sound.muted ? '#3a2020' : '';
  };
  updateMute();
  muteBtn?.addEventListener('click', () => {
    sound.muted = !sound.muted;
    updateMute();
  });

  // v0.68.6: 音乐音量 (独立于音效, 控制开场/大厅背景音乐)
  const bgmSlider = document.getElementById('bgm-slider') as HTMLInputElement | null;
  if (bgmSlider) {
    bgmSlider.value = String(readBgmVolume());
    applyBgmVolume(readBgmVolume()); // 应用持久化音量 (BGM 未就绪时 intro.ts 起播会用 localStorage 值)
    bgmSlider.addEventListener('input', () => applyBgmVolume(Number(bgmSlider.value)));
  }

  // v0.68.6: 大厅播放音乐开关 (开: 大厅/设置也播; 关: 仅入场动画播放)
  const bgmLobbyBtn = document.getElementById('btn-bgm-lobby') as HTMLButtonElement | null;
  const refreshBgmLobbyBtn = (): void => {
    if (bgmLobbyBtn) bgmLobbyBtn.textContent = readBgmLobby() === '1' ? '开' : '关';
  };
  bgmLobbyBtn?.addEventListener('click', () => {
    const on = readBgmLobby() === '1';
    localStorage.setItem(BGM_LOBBY_KEY, on ? '0' : '1');
    if (on) {
      getIntroBgm()?.stop(); // 关闭: 立即停止大厅音乐
    } else {
      resumeLobbyBgm(); // 开启: 立即恢复大厅音乐
    }
    refreshBgmLobbyBtn();
  });
  refreshBgmLobbyBtn();

  // v0.69.3: 大厅专属音乐开关 (测试版, 默认关)
  // 开 → 进大厅 crossfade 到专属音乐; 关 → 开场曲延续(从开场界面一路播到大厅, 进对局才停)
  const lobbyBgmBtn = document.getElementById('btn-lobby-bgm') as HTMLButtonElement | null;
  const refreshLobbyBgmBtn = (): void => {
    if (lobbyBgmBtn) lobbyBgmBtn.textContent = readLobbyBgm() === '1' ? '开' : '关';
  };
  lobbyBgmBtn?.addEventListener('click', () => {
    const on = readLobbyBgm() === '1';
    localStorage.setItem(LOBBY_BGM_KEY, on ? '0' : '1');
    if (on) {
      // 关闭: 立即停全部音乐(含专属曲), 从开场曲 0 重播 → 回归开场曲延续 (v0.72.5: stopNow 防叠播)
      getIntroBgm()?.stopNow();
      void getIntroBgm()?.start();
      toast('已切换为开场曲延续');
    } else {
      // 开启: 立即切换到大厅专属音乐 (crossfade)
      resumeLobbyBgm();
      toast('已开启大厅专属音乐（测试版）');
    }
    refreshLobbyBgmBtn();
  });
  refreshLobbyBgmBtn();

  // v0.69.7: 音乐流式传输开关 (默认关=完整版单文件循环; 开=分段流式)
  // v0.72.3: 移除"开流式联动开专属音乐" — 流式仅在大厅专属音乐开启时生效, 未开启时给出提示
  const lobbyStreamBtn = document.getElementById('btn-lobby-stream') as HTMLButtonElement | null;
  const refreshLobbyStreamBtn = (): void => {
    if (lobbyStreamBtn) lobbyStreamBtn.textContent = readLobbyStream() === '1' ? '开' : '关';
  };
  lobbyStreamBtn?.addEventListener('click', () => {
    const on = readLobbyStream() === '1';
    localStorage.setItem(LOBBY_STREAM_KEY, on ? '0' : '1');
    const intro = getIntroBgm();
    if (readLobbyBgm() === '1' && intro) {
      // 专属音乐开启: 立即停旧曲, 重启专属音乐, 按新传输方式(完整/流式)重新播放 (v0.72.5: stopNow 防叠播)
      intro.stopNow();
      resumeLobbyBgm();
      toast(on ? '已切换为完整音乐' : '已切换为分段流式音乐');
    } else if (intro) {
      // 专属音乐关: 立即停旧曲, 重启开场曲, 按新传输方式(完整/流式)立即生效
      intro.stopNow();
      void intro.start();
      toast(on ? '已关闭流式传输（开场曲已切换为完整版）' : '已开启流式传输（开场曲已切换为分段）');
    } else {
      toast(on ? '已关闭流式传输' : '已开启流式传输');
    }
    refreshLobbyStreamBtn();
  });
  refreshLobbyStreamBtn();

  // 安全区 (按钮向屏幕中心内缩量)
  const safeSlider = document.getElementById('safe-slider') as HTMLInputElement | null;
  if (safeSlider) {
    safeSlider.value = String(Number(localStorage.getItem('yjh-safe-offset')) || 0);
    safeSlider.addEventListener('input', () => {
      localStorage.setItem('yjh-safe-offset', safeSlider.value);
    });
  }

  // 自定义按键 → 进入编辑场景
  document.getElementById('btn-edit-layout')?.addEventListener('click', () => {
    createLayoutEditor();
  });

  // 返回: 大厅进设置→回大厅; 本地对局→恢复; 在线对局→恢复输入
  // (顶部固定状态栏的"游戏"标签 #nav-lobby 承担返回; v0.78.0 竖屏设置界面已恢复 topbar 显示)

  // 版本更新日志
  document.getElementById('btn-changelog')?.addEventListener('click', () => {
    renderChangelog();
    showOverlay('settings', false);
    showOverlay('changelog', true);
  });
  document.getElementById('btn-changelog-back')?.addEventListener('click', () => {
    showOverlay('changelog', false);
    showOverlay('settings', true);
  });
}

/** 渲染版本更新日志: 左侧版本标签(标题带版本号) + 右侧该版本详细内容 */
function renderChangelog(): void {
  const tabs = document.getElementById('changelog-tabs');
  const body = document.getElementById('changelog-body');
  if (!tabs || !body || tabs.childElementCount > 0) return;

  // 左侧: 每个版本一个标签, 标题带版本号 (最新版金色高亮)
  for (const [i, entry] of CHANGELOG.entries()) {
    const tab = document.createElement('button');
    tab.className = 'cl-tab' + (i === 0 ? ' active latest' : '');
    const ver = document.createElement('span');
    ver.className = 'cl-tab-ver';
    ver.textContent = `v${entry.version}`;
    const name = document.createElement('span');
    name.textContent = entry.title;
    tab.append(ver, name);
    tab.addEventListener('click', () => {
      tabs.querySelectorAll('.cl-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      renderChangelogBody(entry);
    });
    tabs.appendChild(tab);
  }

  // 默认展示最新版本
  renderChangelogBody(CHANGELOG[0]);
}

/** 渲染单个版本的详细内容 (标题带版本号 + 玩家可读列表) */
function renderChangelogBody(entry: VersionEntry): void {
  const body = document.getElementById('changelog-body');
  if (!body) return;
  body.innerHTML = '';

  const title = document.createElement('div');
  title.className = 'cl-body-title';
  const verTag = document.createElement('span');
  verTag.className = 'cl-ver-tag';
  verTag.textContent = `v${entry.version}`;
  title.append(verTag, document.createTextNode(entry.title));
  body.appendChild(title);

  const list = document.createElement('div');
  list.className = 'cl-body-list';
  for (const item of entry.items) {
    const li = document.createElement('div');
    li.className = 'cl-body-item';
    li.textContent = item;
    list.appendChild(li);
  }
  body.appendChild(list);

  // 重新播放内容淡入动画 (标签切换时内容灵动切换)
  body.style.animation = 'none';
  void body.offsetWidth;
  body.style.animation = '';
}

/** 自定义按键编辑场景: 静态地图 + 可拖动按钮，保存到 localStorage */
function createLayoutEditor(): void {
  cleanupMatch();
  showOverlay('settings', false);
  document.getElementById('layout-toolbar')!.style.display = 'flex';

  // 静态竞技场背景
  const mapDef = createStandardMap();
  const mapRenderer = new MapRenderer(mapDef, gameApp.quality);
  gameApp.world.addChild(mapRenderer.container);

  // 假英雄 (仅用于构建按钮，不参与战斗)
  const dummy = new Hero(HEROES.wuxiaojun, 'blue', mapDef.blueSpawn);
  const hudButtons = new HudButtons(dummy, input, gameApp);
  // 先重建常驻摇杆 (cleanupMatch 已清空 HUD 层并销毁原摇杆图形), 再进入编辑模式:
  // setEditMode 需要拿到存活的可拖动摇杆容器, 顺序颠倒会导致摇杆无法拖动
  input.ensureJoystickVisible();
  // 编辑模式: 暂停对局摇杆输入, 摇杆只作为整体移动键拖动定位
  input.setEditing(true);
  hudButtons.setEditMode(true);
  lastHud = hudButtons; // 退出编辑器时随 cleanupMatch 释放监听
  gameApp.hud.addChild(hudButtons.container);

  let exited = false;
  const exit = (): void => {
    if (exited) return;
    exited = true;
    document.getElementById('layout-toolbar')!.style.display = 'none';
    cleanupMatch();
    input.setEditing(false); // 恢复对局摇杆输入
    showOverlay('settings', true);
  };
  document.getElementById('btn-layout-save')!.onclick = () => {
    localStorage.setItem('yjh-button-layout', JSON.stringify(hudButtons.getLayout()));
    localStorage.setItem('yjh-joystick-offset', JSON.stringify(input.getJoystickOffset()));
    exit();
  };
  document.getElementById('btn-layout-cancel')!.onclick = exit;
}

/** 移动端进入全屏 (仅触屏设备); v0.64.1: 全屏后自动锁横屏 */
function enterFullscreen(): void {
  if (!IS_TOUCH) return;
  void enterFullscreenLandscape().then((entered) => {
    if (!entered && !fullscreenSupported()) showIosFullscreenTip();
  });
}

/** 底部 toast 提示 */
function toast(msg: string): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2600);
}

// --- 画质设置: 预设档位选中态同步 (还原 60 版: 无性能侦测/自定义锁帧) ---
function applyQualityUi(): void {
  const saved = localStorage.getItem('yjh-quality') as QualityTier | null;
  const cur = saved === 'low' || saved === 'medium' || saved === 'high' ? saved : detectQualityTier();
  document.getElementById('quality-row')?.querySelectorAll<HTMLElement>('.set-tag').forEach((el) => {
    el.classList.toggle('active', el.dataset.tier === cur);
  });
}

/** 实时应用画质 (分辨率/特效, 无需重进对局) */
function applyQualityLive(): void {
  if (!gameApp) return;
  const q = getQualityConfig();
  // 分辨率实时生效 (Pixi v8 renderer.resolution setter + 重设 view 尺寸)
  gameApp.app.renderer.resolution = q.resolution;
  gameApp.app.renderer.resize(gameApp.screen.width, gameApp.screen.height, q.resolution);
  // 特效实时生效 (之后新产生的特效按新画质绘制)
  currentEffectRenderer?.setQuality(q);
}









async function main() {
  // 版本检测 (同步自正式版 0.73.1): 服务器有新版本则清缓存刷新 (保留 localStorage 设置)
  await checkVersionAndRefresh();

  // 注入主题 CSS 变量 (必须在任何 DOM UI 渲染前)
  applyThemeToDOM();

  const canvas = document.getElementById('game') as HTMLCanvasElement;
  if (!canvas) throw new Error('canvas not found');

  // 0. 全局水印: 版本/浏览器/系统 (贯穿所有界面)
  initWatermark();
  applyFontSelection(); // v0.70.3: 字体设置 (MiSans/系统) 应用到 DOM
  applyGlassSelection(); // v0.71.5: 界面质感 (毛玻璃/标准) 应用到 DOM

  // v0.71: 加载进度数字模拟递增 (0→88%, 真实加载完成后收满 100%)
  const ldPctEl = document.getElementById('ld-pct');
  if (ldPctEl) {
    let n = 0;
    ldPctTimer = window.setInterval(() => {
      n = Math.min(88, n + 2 + Math.random() * 3);
      ldPctEl.textContent = Math.floor(n) + '%';
    }, 120);
  }

  // 0.5 音频解锁: 任意触摸/点击(用户手势)时初始化音频上下文 —
  // 移动端浏览器必须在手势中创建并 resume AudioContext，否则所有音效无声
  document.addEventListener('pointerdown', () => sound.init(), { capture: true });

  // 0.6 全局 UI 点击音效: 任何按钮/选人卡片点击都有声音反馈
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('button, .hero-card')) sound.play('click');
  });

  // 1. 引擎 (渲染层初始化一次，对局重开复用)
  gameApp = await GameApp.create(canvas);
  finishLoading(); // v0.71: 加载完成 — 进度收满 → 淡出加载页, 进入片头「点击全屏开始」

  // 2. 输入 (全局唯一，避免重复绑定 touch)
  input = new InputManager(gameApp.hud);
  input.bindTouch(canvas);
  // v0.68.5: 触屏固定摇杆构造时即常驻画在 canvas — 大厅/设置阶段隐藏, 进对局 ensureJoystickVisible() 再显示,
  // 否则切换 游戏↔设置 过渡帧 overlay 半透明会露出左下角摇杆
  input.hideJoystick();

  // 3. 选人界面 (从大厅"AI 对决"进入后显示; ADR-0006: UI 逻辑在 @ui/heroSelect)
  initHeroSelect({
    onConfirm: (heroId) => {
      enterFullscreen();
      showOverlay('hero-select', false);
      // 选完英雄 → 跳选地图界面 (@ui/mapSelect)
      pendingHeroId = heroId;
      initMapSelect({
        onConfirm: (mapId) => {
          if (!pendingHeroId) {
            toast('请先选择英雄');
            return;
          }
          enterFullscreen();
          showOverlay('map-select', false);
          // 在线模式: 确认即入快速匹配队列, 凑满自动开局
          if (onlineAction === 'queue') {
            const net = currentNetMatch;
            if (!net) {
              toast('未连接服务器');
              showOverlay('lobby', true);
              return;
            }
            net.queue(pendingHeroId, mapId, onlineSize);
            onlineAction = null;
            onlineMatching = true; // 进队列即视为匹配中 (PLAY 大按钮切为「取消匹配」, 不等服务器 queueing 确认)
            updatePlayBtn();
            startOnlineMatch();
            // 回到首页显示匹配中面板 (联机大厅已并入首页)
            showOverlay('lobby', true);
            setLobbyMode('multi');
            showMatchingPanel(HEROES[pendingHeroId].name);
          } else {
            startMatch(pendingHeroId, mapId);
          }
        },
        onBack: () => {
          showOverlay('map-select', false);
          showOverlay('hero-select', true);
        },
        toast,
      });
      showOverlay('map-select', true);
    },
    toast,
  });
  setupLobby();
  setupTrainingCamp(); // v0.88 训练营 (ADR-0008): 设置浮层绑定
  initLobbyBg(); // 大厅背景灯明暗闪烁 (lobby-bg demo 实装: 蓝灯呼吸 + 粒子, 只渲染不改判定)
  setupOnlinePanel();
  setupSettings();
  initOldMatchPanelAnchor(); // v0.69.8: 旧版匹配面板跟随 PLAY 区尺寸自动重锚 (切版本/缩放/标题字号)

  // 4. 再来一局 / 返回大厅 (每一层界面都有退出路径)
  document.getElementById('btn-rematch')?.addEventListener('click', () => {
    enterFullscreen();
    matchEnded = false;
    showOverlay('match-result', false);
    if (currentNetMatch) {
      // 在线: 断开旧会话回首页 (保持多人在线选中), 重新连接
      disconnectOnline();
      onlineMyIndex = 0;
      showOverlay('lobby', true);
      setLobbyMode('multi');
      void connectOnline();
    } else {
      showOverlay('hero-select', true);
    }
  });
  document.getElementById('btn-result-home')?.addEventListener('click', () => {
    matchEnded = false;
    currentNetMatch?.destroy();
    currentNetMatch = null;
    showOverlay('match-result', false);
    showOverlay('lobby', true);
  });
  document.getElementById('btn-select-back')?.addEventListener('click', () => {
    hideSkillPop();
    const fromOnline = onlineAction !== null;
    onlineAction = null;
    showOverlay('hero-select', false);
    // 在线选人返回 → 首页 (保持多人在线选中)
    showOverlay('lobby', true);
    if (fromOnline) setLobbyMode('multi');
  });

  // 5. 片头动画 → 进入大厅 (ADR-0006: intro 已拆到 @ui/intro, AI-4 域)
  mountIntro();
  initIntro();

  // v0.64.1 全屏横屏修复: intro.ts 入口点击是"同步 requestFullscreen + lock" (lock 在全屏前被浏览器拒绝 →
  // 只全屏不横屏)。这里补一个正确时序的监听: 先 await 全屏成功再锁 landscape。两监听共存互不影响。
  // iPhone Safari 无全屏 API → 引导添加到主屏幕。
  const introFsBtn = document.getElementById('btn-intro-fullscreen');
  introFsBtn?.addEventListener('click', () => {
    void enterFullscreenLandscape().then((entered) => {
      if (!entered && !fullscreenSupported()) showIosFullscreenTip();
    });
  });

  playIntro(() => {
    enterFullscreen();
    sound.init();
    showOverlay('lobby', true);
  });
}

/** 清理上一局的所有渲染对象与循环 */
function cleanupMatch(): void {
  currentLoop?.stop();
  currentLoop = null;
  lastHud?.destroy(); // 移除 resize 监听，避免跨对局累积
  lastHud = null;
  currentEffectRenderer = null;
  // 训练营 (ADR-0008): 清理一键结束按钮 + 重置对局内训练营标志
  const endBtn = document.getElementById('btn-training-end');
  if (endBtn) {
    endBtn.onclick = null;
    endBtn.classList.add('hidden');
  }
  activeTrainingCamp = false;
  gameApp.world.removeChildren().forEach((c) => c.destroy({ children: true }));
  gameApp.hud.removeChildren().forEach((c) => c.destroy({ children: true }));
}

// --- v0.80.0 重构: 1v1/2v2 对局公共场景与反馈系统 (原 startMatch/startMatch2v2 逐行重复) ---

/** 创建对局场景: 地图渲染 + 相机 + 特效层 + 血包层 (行为与两处旧实现完全一致) */
function createMatchScene(mapId: MapId): { mapDef: MapDef; camera: Camera; effectRenderer: EffectRenderer; pickupLayer: Container } {
  const mapDef = mapId === 'ring' ? createRingArenaMap() : mapId === 'epoch' ? createEpochRiftMap() : createStandardMap();
  const mapRenderer = new MapRenderer(mapDef, gameApp.quality);
  gameApp.world.addChild(mapRenderer.container);
  const camera = new Camera(gameApp.screen, mapDef.width, mapDef.height);
  camera.zoom = Math.min(1, gameApp.screen.width / 1150);
  const effectRenderer = new EffectRenderer(gameApp.quality);
  currentEffectRenderer = effectRenderer;
  gameApp.world.addChild(effectRenderer.container);
  const pickupLayer = new Container();
  pickupLayer.zIndex = 40;
  gameApp.world.addChild(pickupLayer);
  return { mapDef, camera, effectRenderer, pickupLayer };
}

/** 伤害飘字系统 (世界层上飘 + 淡入淡出; 还原 60 版: 每帧 new Text, 无对象池) */
function createPopupSystem(): {
  spawn(x: number, y: number, dmg: number, color: number, big: boolean, heal?: boolean): void;
  update(): void;
} {
  const popups: { text: Text; vy: number; timer: number }[] = [];
  return {
    spawn: (x, y, dmg, color, big, heal = false) => {
      const str = heal ? `+${dmg}` : `-${dmg}`;
      const t = new Text({
        text: str,
        style: {
          fontFamily: 'monospace',
          fontSize: big ? 26 : 18,
          fill: color,
          fontWeight: 'bold',
          stroke: { color: 0x000000, width: 3 },
        },
      });
      t.anchor.set(0.5, 1);
      t.x = x + (Math.random() * 30 - 15);
      t.y = y - 34;
      t.zIndex = 200;
      gameApp.world.addChild(t);
      popups.push({ text: t, vy: 46 + Math.random() * 20, timer: 0 });
    },
    update: () => {
      for (let i = popups.length - 1; i >= 0; i--) {
        const p = popups[i];
        p.timer += 1 / 60;
        p.text.y -= p.vy / 60;
        if (p.timer < 0.12) {
          p.text.alpha = p.timer / 0.12;
        } else if (p.timer > 0.85) {
          p.text.alpha = Math.max(0, 1 - (p.timer - 0.85) / 0.25);
        }
        if (p.timer >= 1.1) {
          p.text.destroy();
          popups.splice(i, 1);
        }
      }
    },
  };
}

/** 击杀 toast 系统 (HUD 顶部浮动, 2 秒后淡出; y 为顶部偏移) */
function createToastSystem(y: number): {
  spawn(msg: string, color: number): void;
  update(): void;
} {
  const toasts: { text: Text; timer: number }[] = [];
  return {
    spawn: (msg, color) => {
      const t = new Text({
        text: msg,
        style: { fontFamily: uiFontFamily(), fontSize: 18, fill: color, fontWeight: 'bold' },
      });
      t.anchor.set(0.5);
      t.x = gameApp.screen.width / 2;
      t.y = y;
      t.alpha = 0;
      gameApp.hud.addChild(t);
      toasts.push({ text: t, timer: 0 });
    },
    update: () => {
      for (let i = toasts.length - 1; i >= 0; i--) {
        const t = toasts[i];
        t.timer += 1 / 60;
        if (t.timer < 0.2) {
          t.text.alpha = t.timer / 0.2;
        } else if (t.timer > 2) {
          t.text.alpha = Math.max(0, 1 - (t.timer - 2));
        }
        if (t.timer >= 3) {
          t.text.destroy();
          toasts.splice(i, 1);
        }
      }
    },
  };
}

/** 操作提示 (屏幕中下部浮动, 5 秒后淡出) */
function createHintTip(text: string): { container: Container; update(): void } {
  const tipText = new Text({ text, style: { fontFamily: uiFontFamily(), fontSize: 15, fill: 0xffffff } });
  tipText.anchor.set(0.5);
  const tipBg = new Graphics();
  tipBg.roundRect(0, 0, tipText.width + 32, 36, 18).fill({ color: 0x000000, alpha: 0.55 });
  tipText.x = tipBg.width / 2;
  tipText.y = 18;
  const hint = new Container();
  hint.addChild(tipBg, tipText);
  hint.pivot.set(tipBg.width / 2, 18);
  hint.x = gameApp.screen.width / 2;
  hint.y = gameApp.screen.height / 2 - 50;
  gameApp.hud.addChild(hint);
  let hintElapsed = false;
  let hintTimer = 0;
  return {
    container: hint,
    update: () => {
      if (hintElapsed) return;
      hintTimer += 1 / 60;
      if (hintTimer > 5) {
        hint.alpha = Math.max(0, 1 - (hintTimer - 5));
        if (hintTimer >= 6) {
          hint.destroy();
          hintElapsed = true;
        }
      }
    },
  };
}

/** 血包层上一帧数据快照 (脏检查: 未变化则跳过重建, 避免每帧销毁/创建 Graphics 拖垮主线程) */
let lastPickupKey = '';

/** 同步血包地面图标 (数据源: 驱动快照; 仅数据变化时重建) */
function syncPickupLayer(layer: Container, pickups: { x: number; y: number; isSuper: boolean }[]): void {
  const key = pickups.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)},${p.isSuper ? 1 : 0}`).join('|');
  if (key === lastPickupKey) return;
  lastPickupKey = key;
  layer.removeChildren().forEach((c) => c.destroy({ children: true }));
  for (const p of pickups) {
    const g = new Graphics();
    if (p.isSuper) {
      // 超级血包: 金色光环 + 大十字 + 橘金色
      g.circle(0, 0, 42).fill({ color: 0x663300, alpha: 0.28 });
      g.circle(0, 0, 34).stroke({ width: 3, color: 0xffaa00, alpha: 0.9 });
      g.circle(0, 0, 20).fill({ color: 0xffcc40, alpha: 0.5 });
      // 十字 (橘金)
      g.rect(-5, -22, 10, 44).fill({ color: 0xffcc40, alpha: 0.95 });
      g.rect(-22, -5, 44, 10).fill({ color: 0xffcc40, alpha: 0.95 });
    } else {
      // 普通血包: 绿十字
      g.circle(0, 0, 28).fill({ color: 0x224422, alpha: 0.3 });
      g.circle(0, 0, 22).stroke({ width: 2, color: 0x40ff60, alpha: 0.6 });
      g.rect(-4, -16, 8, 32).fill({ color: 0x40ff60, alpha: 0.9 });
      g.rect(-16, -4, 32, 8).fill({ color: 0x40ff60, alpha: 0.9 });
    }
    g.x = p.x;
    g.y = p.y;
    layer.addChild(g);
  }
}

/** 对局驱动统一接口: AI=WasmMatch (wasm 核心) / 在线=NetMatch (服务器快照) */
interface SimDriver {
  step(dt: number, input: WasmInput, onEvent: (e: WasmEvent) => void): void;
  playerKills: number;
  enemyKills: number;
  timeLeft: number;
  winner: 'player' | 'enemy' | 'draw' | null;
  pickups: { x: number; y: number; isSuper: boolean }[];
}

/** 2v2 在线对局渲染 (工单 2V2 客户端接入) — 服务器权威 4 英雄全量快照, 独立于 1v1 startMatch
 *  数据源: NetMatch.snap2v2 (heroes[4] + me + teamScores + totalDamage), 事件全量下发不翻转 */
async function startMatch2v2(mapId: MapId, info: NetMatchStart): Promise<void> {
  cleanupMatch();
  getIntroBgm()?.stop(); // 真正进入对局: 停止开场背景音乐 (此前延续至大厅)
  const net = currentNetMatch;
  if (!net || !info.heroes) {
    toast('2v2 对局信息缺失');
    showOverlay('lobby', true);
    setLobbyMode('multi');
    return;
  }
  const meIndex = info.me ?? 0;
  const myTeam: 'blue' | 'red' = meIndex < 2 ? 'blue' : 'red';

  // 1. 地图 + 摄像机 + 特效/血包层 (v0.80.0 共享 createMatchScene)
  const { mapDef, camera, effectRenderer, pickupLayer } = createMatchScene(mapId);

  // 2. 4 英雄渲染镜像 (槽位序 0-3: [蓝0,蓝1,红0,红1]) — 出生点对齐 Rust TeamSession
  const teamHeroes: Hero[] = info.heroes.map((h, i) => {
    const isBlue = i < 2;
    const spawn = isBlue
      ? (i === 0 ? { x: mapDef.blueSpawn.x - 120, y: mapDef.blueSpawn.y } : { x: mapDef.blueSpawn.x + 120, y: mapDef.blueSpawn.y })
      : (i === 2 ? { x: mapDef.redSpawn.x - 120, y: mapDef.redSpawn.y } : { x: mapDef.redSpawn.x + 120, y: mapDef.redSpawn.y });
    return new Hero(HEROES[(h.heroId as HeroId)] ?? HEROES.wuxiaojun, isBlue ? 'blue' : 'red', spawn);
  });
  net.bindTeam(teamHeroes, meIndex);
  // 终结演出: 2v2 对局引用 (onEnd2v2 网络回调无 loop 作用域, 走这里取镜头/英雄)
  currentMatchCamera = camera;
  currentTeamHeroes = teamHeroes;
  const myHero = teamHeroes[meIndex];

  // 3. 渲染: 自己醒目, 队友/敌人常规
  const renderers = teamHeroes.map((h, i) => {
    const r = new HeroRenderer(h, i === meIndex);
    r.container.zIndex = i === meIndex ? 100 : 99 - i;
    gameApp.world.addChild(r.container);
    return r;
  });

  // 特效/血包层已在 createMatchScene 创建 (v0.80.0)
  camera.snapTo(myHero.pos);

  // 4. 飘字 (v0.80.0 共享 createPopupSystem)
  const popups = createPopupSystem();

  // 5. 2v2 事件消费 (全量视角不翻转; kill 按名字归位)
  const onTeamEvent = (e: WasmEvent): void => {
    switch (e.type) {
      case 'skill': {
        const eff = toRenderEffect(e);
        if (eff) effectRenderer.emit(eff);
        break;
      }
      case 'attack': {
        sound.play('attack');
        break;
      }
      case 'popup': {
        if (!e.pos) return;
        const team = e.team ?? 'blue';
        if (e.heal) {
          popups.spawn(e.pos.x, e.pos.y - 30, e.dmg ?? 0, 0x40ff60, false, true);
        } else {
          const dmg = e.dmg ?? 0;
          if (dmg <= 0) return;
          popups.spawn(e.pos.x, e.pos.y, dmg, team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, dmg >= 70);
          // 受击反馈: 按 pos 就近匹配英雄
          let best = -1;
          let bestD = Infinity;
          teamHeroes.forEach((h, i) => {
            if (h.team !== team) return;
            const d = Math.hypot(h.pos.x - e.pos!.x, h.pos.y - e.pos!.y);
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          });
          if (best >= 0 && renderers[best]) {
            renderers[best].flash();
            const dx = teamHeroes[best].pos.x - e.pos.x;
            const dy = teamHeroes[best].pos.y - e.pos.y;
            const dl = Math.hypot(dx, dy) || 1;
            renderers[best].hitPush(dx / dl, dy / dl, dmg >= 70);
          }
        }
        break;
      }
      case 'pickup': {
        sound.play('skill');
        break;
      }
      case 'kill': {
        sound.play('kill');
        // 全量播报: 按名字匹配我方 (2v2 无 killerSide 翻转)
        const killerIsMine = teamHeroes.some((h, i) => (i < 2 ? 'blue' : 'red') === myTeam && h.def.name === e.killerName);
        if (killerIsMine) {
          toasts.spawn(`击杀了 ${e.victimName}！`, Theme.color.score.pixi);
        } else {
          toasts.spawn(`${e.killerName} 击杀了 ${e.victimName}`, Theme.color.textSecondary.pixi);
        }
        break;
      }
    }
  };

  // 6. HUD: 2v2 4 血条 + 队伍比分 (AI-1 build2v2Hud)
  const hud2 = build2v2Hud(gameApp, teamHeroes, meIndex, [0, 0]);
  const hudButtons = new HudButtons(myHero, input, gameApp);
  gameApp.hud.addChild(hudButtons.container);
  lastHud = hudButtons;
  // 2v2: 显示切目标按钮 + 接线 (下发 switchTarget 信号给服务器核心)
  let switchPending = false;
  hudButtons.enableSwitchTarget();
  hudButtons.onSwitchTarget = () => {
    sound.play('click');
    switchPending = true;
  };
  if (IS_TOUCH) input.ensureJoystickVisible();
  hudButtons.onSettings = () => {
    settingsReturnTo = 'match';
    setNavTab('settings');
    currentLoop?.stop();
    currentNetMatch?.startHeartbeat();
    showOverlay('settings', true);
  };
  hudButtons.onExit = () => {
    showOverlay('settings', false);
    showOverlay('match-result', false);
    cleanupMatch();
    currentNetMatch?.destroy();
    currentNetMatch = null;
    showOverlay('lobby', true);
    setLobbyMode('multi');
  };

  // 顶部倒计时
  const timerText = new Text({
    text: '5:00',
    style: { fontFamily: 'Fira Code, monospace', fontSize: 16, fill: Theme.color.textSecondary.pixi },
  });
  timerText.anchor.set(0.5);
  timerText.x = gameApp.screen.width / 2;
  timerText.y = 40;
  gameApp.hud.addChild(timerText);

  // 击杀 toast (顶部浮动; v0.80.0 共享 createToastSystem)
  const toasts = createToastSystem(64);

  // 操作提示 (v0.80.0 共享 createHintTip)
  const hint = createHintTip('左手摇杆移动 · 右手按钮技能 · 切目标钮切换锁定');

  // 7. 结算 (NetMatch.onEnd2v2 已接线 → showResult2v2; 循环兜底检测 teamWinner)
  const showResult2v2FromNet = (): void => {
    if (matchEnded) return;
    const myTeam2: 'blue' | 'red' = net.meIndex < 2 ? 'blue' : 'red';
    showResult2v2({
      myTeam: myTeam2,
      winner: net.teamWinner ?? 'draw',
      teamScores: net.teamScores,
      totalDamage: net.totalDamage,
      kills: net.personalKills as [number, number, number, number],
      heroNames: net.teamHeroNames,
      reason: net.teamWinner === 'draw' ? '平局收场' : net.teamWinner === myTeam2 ? '先得 10 分获胜' : '对方先得 10 分',
    });
  };

  // 8. 游戏循环
  let frameErrShown = false;
  const loop = new FixedTimestepLoop(
    {
      tick: (dt) => {
        // 终结演出 (决胜击杀): 冻结/慢放/定格/回位, 输入全屏蔽; 演出结束回调进结算
        if (finisherTick(dt, () => net.step(dt * FINISHER_TIME_SCALE, { ...ZERO_INPUT, switchTarget: false }, onTeamEvent))) return;
        const polled = input.poll();
        Object.assign(inputState, polled);

        net.step(
          dt,
          {
            moveX: inputState.moveX,
            moveY: inputState.moveY,
            skill1: inputState.skill1,
            skill2: inputState.skill2,
            skillUlt: inputState.skillUlt,
            attack: inputState.attack,
            switchTarget: switchPending,
          },
          onTeamEvent,
        );
        switchPending = false; // 切目标为帧信号, 下发后复位

        // 队伍比分 + 倒计时
        hud2.updateScores(net.teamScores);
        const rem = net.timeLeft;
        if (!timerText.destroyed) {
          const m = Math.floor(rem / 60);
          const s = Math.floor(rem % 60);
          timerText.text = `${m}:${s.toString().padStart(2, '0')}`;
          if (timerText.style) timerText.style.fill = rem < 60 ? Theme.color.danger.pixi : Theme.color.textSecondary.pixi;
        }

        // 结算 (服务器快照携带队伍胜者) — v0.86.0: 有胜负先播终结演出 (冻结/慢放/定格/回位) 再结算
        if (net.teamWinner && !matchEnded) {
          if (net.teamWinner === 'draw') {
            showResult2v2FromNet();
            currentLoop?.stop();
          } else if (!finisher) {
            const myTeam2: 'blue' | 'red' = net.meIndex < 2 ? 'blue' : 'red';
            const winTeam: 'blue' | 'red' = net.teamWinner === 'red' ? 'red' : 'blue';
            const winHeroIdx = winTeam === 'blue' ? 0 : 2;
            const winHero = (winTeam === 'blue' ? teamHeroes[0] : teamHeroes[2])!;
            playFinisher({
              won: net.teamWinner === myTeam2,
              killerPos: { x: winHero.pos.x, y: winHero.pos.y },
              killerKey: (NAME_TO_HERO_ID[net.teamHeroNames[winHeroIdx]] ?? 'wuxiaojun') as HeroId,
              baseZoom: camera.zoom, zoomMul: 1.15,
              heroNames: net.teamHeroNames, winTeam,
              onDone: () => { showResult2v2FromNet(); currentLoop?.stop(); },
            });
          }
          return;
        }
        input.clearTriggers();
      },
    },
    (alpha) => {
      // 4 英雄渲染 (2v2 全量快照硬切, 无延迟插值)
      teamHeroes.forEach((h, i) => {
        const p = h.prevPos.x + (h.pos.x - h.prevPos.x) * alpha;
        const q = h.prevPos.y + (h.pos.y - h.prevPos.y) * alpha;
        renderers[i].update({ x: p, y: q });
      });
      effectRenderer.update(1 / 60);
      syncPickupLayer(pickupLayer, net.pickups);
      hud2.statuses.forEach((st) => st.update());
      hudButtons.update();
      if (finisher) finisherCamera(camera);
      else camera.follow(myHero.pos);
      camera.update(gameApp.screen);
      camera.applyToWorld(gameApp.world);
      // 击杀 toast + 飘字 + 操作提示 (v0.80.0 共享系统 update)
      toasts.update();
      popups.update();
      hint.update();
    },
    (err) => {
      if (!frameErrShown) {
        frameErrShown = true;
        const e = err as Error;
        const st = (e?.stack?.split('\n')[1] ?? '').trim();
        toast(`运行异常: ${e?.message ?? String(err)}${st ? ' @' + st.slice(-40) : ''}`);
      }
    },
  );

  currentLoop = loop;
  // v0.72.8: 在线也统一独立 rAF 双循环 (与单机同结构, 高刷屏更稳)
  loop.start();
}

async function startMatch(playerHeroId: HeroId, mapId: MapId = 'standard', mode: 'ai' | 'online' = 'ai', startInfo?: NetMatchStart) {
  cleanupMatch();
  getIntroBgm()?.stop(); // 真正进入对局: 停止开场背景音乐 (此前延续至大厅)

  // 全局安全区: 所有 HUD 元素 (血条/比分/按钮) 向屏幕中心内移，避开刘海屏/圆角
  const safe = Number(localStorage.getItem('yjh-safe-offset')) || 0;

  // 2+3. 地图 + 摄像机 + 特效/血包层 (v0.80.0 共享 createMatchScene)
  const { mapDef, camera, effectRenderer, pickupLayer } = createMatchScene(mapId);

  // 4. 英雄 — 玩家(蓝方)渲染镜像 + 对局驱动
  //    AI 模式: TS 本地模拟 (敌方由核心随机, 回读确定), 自己固定蓝方
  //    在线模式: 服务器权威 (敌方英雄/地图由 MatchStart 下发)
  // v0.61.0-beta18: 在线按自身槽位设置镜像 team/出生点 — 此前写死 playerHero=blue/enemyHero=red,
  //   红方玩家(加入者)把自己的红方英雄渲染成蓝色、出生/入场在蓝方点 → 两台设备画面一致 + 入场后位置跳变卡顿
  const myBlue = mode === 'online' ? onlineMyIndex === 0 : true;
  const playerHero = new Hero(
    HEROES[playerHeroId],
    myBlue ? 'blue' : 'red',
    myBlue ? mapDef.blueSpawn : mapDef.redSpawn,
  );
  let sim: SimDriver;
  let enemyHero: Hero;
  if (mode === 'online') {
    const net = currentNetMatch;
    if (!net || !startInfo) {
      toast('未连接服务器');
      showOverlay('lobby', true);
      setLobbyMode('multi');
      return;
    }
    enemyHero = new Hero(
      HEROES[startInfo.enemyHeroId],
      myBlue ? 'red' : 'blue',
      myBlue ? mapDef.redSpawn : mapDef.blueSpawn,
    );
    net.setPlayer(playerHero);
    net.bindEnemy(enemyHero);
    sim = net;
  } else {
    // AI 模式: TS 本地模拟 (v0.73 还原 60 版 node 架构手感 — Hero.tick + SkillExecutor + SimpleAI 主线程直接推进,
    // 零 wasm 跨边界开销, 与 60 版单机完全一致的手感链路; 单机/在线渲染层共用 SimDriver 事件契约)
    // 训练营 (ADR-0008): pendingTraining 非空 → 纯单机训练营 (木桩/AI 陪练, killToWin 参数化, 我方无限冷却)
    activeTrainingCamp = pendingTraining !== null;
    const training = pendingTraining;
    const tsMatch = new TSMatch(
      {
        playerId: playerHeroId,
        mapId,
        difficulty: training ? training.difficulty : readAIDifficulty(),
        ...(training
          ? {
              trainingCamp: true,
              trainingDummy: training.dummy,
              enemyHeroId: training.enemyHeroId,
              trainingKillGoal: training.killGoal,
              trainingInfiniteCooldown: true,
            }
          : {}),
      },
      playerHero,
    );
    enemyHero = tsMatch.enemy;
    sim = tsMatch;
    // HUD 一键结束 (训练营常驻; onclick 赋值防跨对局重复绑定)
    const endBtn = document.getElementById('btn-training-end');
    if (endBtn) {
      endBtn.classList.toggle('hidden', !activeTrainingCamp);
      endBtn.onclick = () => {
        if (!activeTrainingCamp || finisher) return;
        playFinisher({
          won: true,
          killerPos: { x: playerHero.pos.x, y: playerHero.pos.y },
          killerKey: playerHeroId,
          baseZoom: camera.zoom, zoomMul: 1.25,
          onDone: () => showResult(),
        });
      };
    }
  }

  // 入场动画: 英雄从场外冲刺进场 (入场期间战斗冻结)
  const INTRO_RUN = 1.0;     // 冲刺时长 (秒)
  const INTRO_COUNT = 1.2;   // 倒计时起始时刻
  const INTRO_END = 3.1;     // 入场总时长 (秒)
  // v0.61.0-beta18: 入场方向按自身槽位 (红方玩家从右侧进场到红方出生点)
  const selfSpawn = myBlue ? mapDef.blueSpawn : mapDef.redSpawn;
  const foeSpawn = myBlue ? mapDef.redSpawn : mapDef.blueSpawn;
  const enterBlue = { x: selfSpawn.x + (myBlue ? -300 : 300), y: selfSpawn.y };
  const enterRed = { x: foeSpawn.x + (myBlue ? 300 : -300), y: foeSpawn.y };
  playerHero.pos.x = enterBlue.x; playerHero.pos.y = enterBlue.y;
  playerHero.prevPos.x = enterBlue.x; playerHero.prevPos.y = enterBlue.y;
  enemyHero.pos.x = enterRed.x; enemyHero.pos.y = enterRed.y;
  enemyHero.prevPos.x = enterRed.x; enemyHero.prevPos.y = enterRed.y;

  // 5. 渲染
  const playerRenderer = new HeroRenderer(playerHero, true);
  playerRenderer.container.zIndex = 100;
  gameApp.world.addChild(playerRenderer.container);

  const enemyRenderer = new HeroRenderer(enemyHero, false);
  enemyRenderer.container.zIndex = 99;
  gameApp.world.addChild(enemyRenderer.container);

  // 特效/血包层已在 createMatchScene 创建 (v0.80.0)
  camera.snapTo(selfSpawn);

  // 6. 打击感反馈 (手感大于天: 飘字/白闪/震动/顿帧/音效一体; 由事件驱动)
  // 伤害飘字 (v0.80.0 共享 createPopupSystem)
  const popups = createPopupSystem();
  let hitStop = 0; // 命中顿帧剩余时间 (打击感: 短暂冻结模拟推进)

  /** WASM 事件消费: 技能特效/飘字/普攻/血包/击杀 */
  const onWasmEvent = (e: WasmEvent): void => {
    switch (e.type) {
      case 'skill': {
        const eff = toRenderEffect(e);
        if (eff) effectRenderer.emit(eff);
        break;
      }
      case 'attack': {
        sound.play('attack');
        // v0.63 打击特效: 出手斩击线 — 沿攻击者 facing 方向一道硬边刀光
        if (e.side === 'player') {
          effectRenderer.emitSlash(playerHero.pos.x, playerHero.pos.y, playerHero.facing, false);
        } else {
          effectRenderer.emitSlash(enemyHero.pos.x, enemyHero.pos.y, enemyHero.facing, false);
        }
        break;
      }
      case 'popup': {
        if (!e.pos) return;
        const team = e.team ?? 'blue';
        if (e.heal) {
          popups.spawn(e.pos.x, e.pos.y - 30, e.dmg ?? 0, 0x40ff60, false, true);
        } else if (e.kind === 'dot') {
          // v0.53.6: 灼烧只弹伤害数字, 不触发命中反馈
          if ((e.dmg ?? 0) <= 0) return;
          popups.spawn(e.pos.x, e.pos.y, e.dmg!, team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, false);
        } else {
          const dmg = e.dmg ?? 0;
          if (dmg <= 0) return;
          const big = dmg >= 70; // 技能/强化普攻: 更重的反馈
          popups.spawn(e.pos.x, e.pos.y, dmg, team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, big);
          const renderer = team === 'blue' ? playerRenderer : enemyRenderer;
          renderer.flash(); // 受击白闪
          // v0.63 打击特效: 受击位移 + 命中星芒 — 攻击方向 = 攻击者(对方)指向受击者
          const attacker = team === 'blue' ? enemyHero : playerHero;
          const victim = team === 'blue' ? playerHero : enemyHero;
          let dirX = 1;
          let dirY = 0;
          const ddx = victim.pos.x - attacker.pos.x;
          const ddy = victim.pos.y - attacker.pos.y;
          const dDist = Math.hypot(ddx, ddy);
          if (dDist > 1) {
            dirX = ddx / dDist;
            dirY = ddy / dDist;
          }
          renderer.hitPush(dirX, dirY, big); // 受击位移 (纯渲染偏移, 不动逻辑位置)
          effectRenderer.emitHitSpark(e.pos.x, e.pos.y, big, dirX, dirY); // 命中爆点星芒
          sound.play('hit'); // 重低音受击
          camera.shake(big ? 6 : 3, big ? 0.14 : 0.1); // 镜头震动
          // v0.61.0-beta17: 在线模式禁用命中顿帧 — 冻结 tick = input 停发 + 快照不同步,
          // 服务器位置照旧推进, 恢复瞬间硬切位置 → 正是"我一有动作就顿挫/延迟飙高"的根源
          if (mode !== 'online') hitStop = Math.max(hitStop, big ? 0.06 : 0.035); // 命中顿帧 (仅单机, 手感保留)
        }
        break;
      }
      case 'pickup': {
        sound.play('skill');
        break;
      }
      case 'kill': {
        sound.play('kill');
        if (e.killerSide === 'player') {
          toasts.spawn(`击杀了 ${e.victimName}！`, Theme.color.score.pixi);
        } else {
          toasts.spawn(`你被 ${e.killerName} 击败了`, Theme.color.danger.pixi);
        }
        break;
      }
    }
  };

  // 7. HUD — 移动端优先
  // 顶部双方英雄状态栏
  const playerStatus = createHeroStatus(playerHero, true);
  const enemyStatus = createHeroStatus(enemyHero, false);
  gameApp.hud.addChild(playerStatus.container);
  gameApp.hud.addChild(enemyStatus.container);

  // 顶部中间比分 (先杀 3 次获胜)
  const scoreText = new Text({
    text: '0 : 0',
    style: { fontFamily: uiFontFamily(), fontSize: 20, fill: 0xffffff, fontWeight: 'bold' },
  });
  scoreText.anchor.set(0.5);
  scoreText.x = gameApp.screen.width / 2;
  scoreText.y = 16;
  gameApp.hud.addChild(scoreText);

  // 顶部中间倒计时 (5 分钟限制)
  const timerText = new Text({
    text: '5:00',
    style: { fontFamily: 'Fira Code, monospace', fontSize: 16, fill: Theme.color.textSecondary.pixi },
  });
  timerText.anchor.set(0.5);
  timerText.x = gameApp.screen.width / 2;
  timerText.y = 40;
  gameApp.hud.addChild(timerText);

  // 入场动画 UI: 对阵横幅 + 倒计时 (动画结束后销毁)
  const vsText = new Text({
    text: `${playerHero.def.name}  VS  ${enemyHero.def.name}`,
    style: { fontFamily: uiFontFamily(), fontSize: 34, fill: 0xffffff, fontWeight: 'bold' },
  });
  vsText.anchor.set(0.5);
  vsText.x = gameApp.screen.width / 2;
  vsText.y = gameApp.screen.height / 2 - 30;
  vsText.zIndex = 500;
  vsText.alpha = 0;
  gameApp.hud.addChild(vsText);

  const countText = new Text({
    text: '',
    style: { fontFamily: uiFontFamily(), fontSize: 96, fill: Theme.color.score.pixi, fontWeight: 'bold' },
  });
  countText.anchor.set(0.5);
  countText.x = gameApp.screen.width / 2;
  countText.y = gameApp.screen.height / 2 + 20;
  countText.zIndex = 500;
  countText.alpha = 0;
  gameApp.hud.addChild(countText);

  // 手机版操作按钮
  const hudButtons = new HudButtons(playerHero, input, gameApp);
  gameApp.hud.addChild(hudButtons.container);
  lastHud = hudButtons;

  // 固定摇杆: 每局开始重新挂载常驻显示 (cleanupMatch 会清空 HUD 层并销毁摇杆图形)
  if (IS_TOUCH) input.ensureJoystickVisible();

  // 游戏内设置: 暂停对局打开设置面板 (返回时恢复)
  hudButtons.onSettings = () => {
    settingsReturnTo = 'match';
    setNavTab('settings');
    currentLoop?.stop();
    currentNetMatch?.startHeartbeat(); // 设置暂停期间保活, 避免服务器 6s 判掉线
    showOverlay('settings', true);
  };
  // 游戏内退出: 结束对局回大厅
  hudButtons.onExit = () => {
    showOverlay('settings', false);
    showOverlay('match-result', false);
    showOverlay('hero-select', false);
    cleanupMatch();
    if (mode === 'online') {
      // 在线: 断开会话回首页 (保持多人在线选中)
      currentNetMatch?.destroy();
      currentNetMatch = null;
      showOverlay('lobby', true);
      setLobbyMode('multi');
    } else {
      showOverlay('lobby', true);
    }
  };

  // 操作提示 (v0.80.0 共享 createHintTip)
  const hint = createHintTip('左手摇杆移动 · 右手按钮技能');

  // 8. 击杀提示 (v0.80.0 共享 createToastSystem)
  const toasts = createToastSystem(64 + safe);

  // 9. 游戏循环
  let introTimer = 0;
  let introElapsed = false;
  let lastCd = 0;          // 入场倒计时当前数字 (音效用)
  let introGoPlayed = false;
  let frameErrShown = false; // 帧异常 toast 只提示一次

  const loop = new FixedTimestepLoop(
    {
      tick: (dt) => {
        // 终结演出 (决胜击杀): 冻结/慢放/定格/回位, 输入全屏蔽; 演出结束回调进结算
        if (finisherTick(dt, () => sim.step(dt * FINISHER_TIME_SCALE, ZERO_INPUT, onWasmEvent))) return;
        // 命中顿帧 (打击感): 短暂冻结模拟推进 (特效/飘字由渲染线程继续), 输入暂缓
        if (hitStop > 0) {
          hitStop -= dt;
          input.clearTriggers();
          return;
        }
        // 入场动画: 英雄冲刺进场 + 战斗冻结 (不响应输入/AI/技能)
        introTimer += dt;
        if (introTimer < INTRO_END) {
          const p = Math.min(1, introTimer / INTRO_RUN);
          const e = 1 - (1 - p) * (1 - p); // easeOutQuad 冲刺感
          playerHero.pos.x = enterBlue.x + (selfSpawn.x - enterBlue.x) * e;
          playerHero.pos.y = enterBlue.y + (selfSpawn.y - enterBlue.y) * e;
          playerHero.prevPos.x = playerHero.pos.x;
          playerHero.prevPos.y = playerHero.pos.y;
          enemyHero.pos.x = enterRed.x + (foeSpawn.x - enterRed.x) * e;
          enemyHero.pos.y = enterRed.y + (foeSpawn.y - enterRed.y) * e;
          enemyHero.prevPos.x = enemyHero.pos.x;
          enemyHero.prevPos.y = enemyHero.pos.y;
          // 倒计时音效
          if (introTimer >= INTRO_COUNT && introTimer < INTRO_END - 0.4) {
            const n = 3 - Math.floor((introTimer - INTRO_COUNT) / 0.5);
            if (n >= 1 && n !== lastCd) {
              lastCd = n;
              sound.play('countdown');
            }
          }
          input.clearTriggers();
          return;
        }
        if (!introGoPlayed) {
          introGoPlayed = true;
          sound.play('go');
          // 在线: 开局位置诊断 (方便定位"同位置出生"问题)
          if (mode === 'online') {
            console.info('[在线] 开局 pos', {
              player: { x: playerHero.pos.x, y: playerHero.pos.y },
              enemy: { x: enemyHero.pos.x, y: enemyHero.pos.y },
            });
          }
        }

        const polled = input.poll();
        Object.assign(inputState, polled);

        // 对局驱动: 输入 → step → 事件消费 (AI=TS 模拟 / 在线=服务器)
        sim.step(
          dt,
          {
            moveX: inputState.moveX,
            moveY: inputState.moveY,
            skill1: inputState.skill1,
            skill2: inputState.skill2,
            skillUlt: inputState.skillUlt,
            attack: inputState.attack,
          },
          onWasmEvent,
        );

        // 比分与倒计时 (每帧从快照刷新; 对象可能已随 cleanupMatch 销毁, 判空防异常)
        if (!scoreText.destroyed) {
          scoreText.text = `${sim.playerKills} : ${sim.enemyKills}`;
        }
        const rem = sim.timeLeft;
        if (!timerText.destroyed) {
          const m = Math.floor(rem / 60);
          const s = Math.floor(rem % 60);
          timerText.text = `${m}:${s.toString().padStart(2, '0')}`;
          if (timerText.style) {
            timerText.style.fill = rem < 60 ? Theme.color.danger.pixi : Theme.color.textSecondary.pixi;
          }
        }

        // 训练营 (ADR-0008): 达到练习目标 (killToWin) → 终结演出 → 训练统计结算 (无胜负语义; sim.winner 恒 null)
        if (activeTrainingCamp && !finisher && (sim as TSMatch).trainingGoalReached) {
          playFinisher({
            won: true,
            killerPos: { x: playerHero.pos.x, y: playerHero.pos.y },
            killerKey: playerHeroId,
            baseZoom: camera.zoom, zoomMul: 1.25,
            onDone: () => showResult(),
          });
        }
        // 出现胜者 → 停循环 + 弹出结算界面
        // v0.84.0 修复: 此前 input.clearTriggers/return 残留在此 if 块内, 每帧提前返回,
        // 导致胜负判定永不执行 — 单机 3:0 不结算 (v0.77.0 删 16s 兜底块时的回归)
        // v0.86.0: 平局直接结算; 有胜负先播终结演出 (~4s) 结束再结算
        if (sim.winner) {
          if (sim.winner === 'draw') {
            showResult();
          } else if (!finisher) {
            const won = sim.winner === 'player';
            playFinisher({
              won,
              killerPos: { x: won ? playerHero.pos.x : enemyHero.pos.x, y: won ? playerHero.pos.y : enemyHero.pos.y },
              killerKey: won ? playerHeroId : (sim as unknown as { enemyHeroId: HeroId }).enemyHeroId,
              baseZoom: camera.zoom, zoomMul: 1.25,
              onDone: () => showResult(),
            });
          }
        }

        input.clearTriggers();
      },
    },
    (alpha) => {
      // 入场动画 UI: 对阵横幅淡入淡出 + 3-2-1 倒计时 + 开始!
      if (introTimer < INTRO_END) {
        vsText.x = gameApp.screen.width / 2;
        vsText.y = gameApp.screen.height / 2 - 30;
        countText.x = gameApp.screen.width / 2;
        countText.y = gameApp.screen.height / 2 + 20;

        if (introTimer < INTRO_COUNT) {
          // VS 横幅: 淡入 0.3s, 结束前 0.25s 淡出
          const fadeIn = Math.min(1, introTimer / 0.3);
          const fadeOut = introTimer > INTRO_COUNT - 0.25 ? (INTRO_COUNT - introTimer) / 0.25 : 1;
          vsText.alpha = Math.max(0, fadeIn * fadeOut);
          countText.alpha = 0;
        } else if (introTimer < INTRO_END - 0.4) {
          // 3-2-1 倒计时 (每 0.5s 一个数字, 轻微缩放)
          vsText.alpha = 0;
          const n = 3 - Math.floor((introTimer - INTRO_COUNT) / 0.5);
          if (n >= 1) {
            countText.text = String(n);
            const phase = (introTimer - INTRO_COUNT) % 0.5;
            countText.scale.set(1.3 - 0.3 * (phase / 0.5));
            countText.alpha = 1;
          }
        } else {
          // 开始!
          vsText.alpha = 0;
          countText.text = '开始！';
          const t = (introTimer - (INTRO_END - 0.4)) / 0.4;
          countText.scale.set(1 + t * 0.4);
          countText.alpha = Math.max(0, 1 - t);
        }
      } else if (!introElapsed) {
        vsText.destroy();
        countText.destroy();
        introElapsed = true;
      }

      // 插值位置 (在线: 快照到达时间插值抵消网络抖动; 单机: tick 间 alpha 插值; 入场动画期间用本地 pos)
      // 注意: 必须通过 interp.renderInterp() 调用以保留 this 绑定, 解构调用会丢失 this 抛异常
      const interp = sim as { renderInterp?: (h: Hero) => { x: number; y: number } };
      // v0.61.0-beta29: hasInterp 条件修正 — 入场动画期间用本地 pos (prevPos/pos 由入场脚本驱动),
      // 入场后 (introElapsed) 在线模式必须继续走 renderInterp 的快照延迟插值 (snapBuf + INTERP_LAG),
      // 否则退回本地 alpha 插值: 在线下 syncHero 每帧重置 prevPos + 快照 30Hz 跳变 → 渲染位置每 33ms 跳一次 = 抽搐
      const hasInterp = introElapsed && !!interp.renderInterp;
      const pi = hasInterp ? interp.renderInterp!(playerHero) : null;
      const pe = hasInterp ? interp.renderInterp!(enemyHero) : null;
      const px = pi ? pi.x : playerHero.prevPos.x + (playerHero.pos.x - playerHero.prevPos.x) * alpha;
      const py = pi ? pi.y : playerHero.prevPos.y + (playerHero.pos.y - playerHero.prevPos.y) * alpha;
      const ex = pe ? pe.x : enemyHero.prevPos.x + (enemyHero.pos.x - enemyHero.prevPos.x) * alpha;
      const ey = pe ? pe.y : enemyHero.prevPos.y + (enemyHero.pos.y - enemyHero.prevPos.y) * alpha;

      playerRenderer.update({ x: px, y: py });
      enemyRenderer.update({ x: ex, y: ey });

      // 技能特效更新
      effectRenderer.update(1 / 60);

      // 血包地面图标同步 (数据源: 驱动快照)
      syncPickupLayer(pickupLayer, sim.pickups);

      // 顶部状态栏 (受全局安全区影响: 靠边元素内移)
      playerStatus.container.x = 10 + safe;
      playerStatus.container.y = 10 + safe;
      playerStatus.update();
      enemyStatus.container.x = gameApp.screen.width - 150 - safe;
      enemyStatus.container.y = 10 + safe;
      enemyStatus.update();

      // 比分保持居中 (安全区使其下移，避开顶部刘海)
      scoreText.x = gameApp.screen.width / 2;
      scoreText.y = 16 + safe;

      // 击杀提示 + 伤害飘字 + 操作提示 (v0.80.0 共享系统 update)
      toasts.update();
      popups.update();

      // 手机操作按钮冷却更新
      hudButtons.update();
      hint.update();

      // 摄像机跟随玩家 (终结演出期间: 推近锁定击杀者 / 回位)
      if (finisher) finisherCamera(camera);
      else camera.follow({ x: px, y: py });
      camera.update(gameApp.screen);
      camera.applyToWorld(gameApp.world);
    },
    // 帧异常可见提示 (显示完整 message + 首个堆栈位置, 只弹一次)
    (err) => {
      if (!frameErrShown) {
        frameErrShown = true;
        const e = err as Error;
        const st = (e?.stack?.split('\n')[1] ?? '').trim();
        toast(`运行异常: ${e?.message ?? String(err)}${st ? ' @' + st.slice(-40) : ''}`);
      }
    },
  );

  // 10. 胜负结算: 出现胜者后停止循环并弹出结算界面 (瓦风全屏: 左立绘 + 右信息, 三态 胜主题/败暗/平中性)
  const showResult = (): void => {
    resumeLobbyBgm(); // v0.87.0: 结算界面接入大厅音乐 (fadeToLobby 已停时从头重播)
    currentLoop?.stop();
    matchEnded = true; // v0.66: 结算后对方离开不再弹掉线遮罩 (防卡死)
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
    const enemyHeroId = (sim as unknown as { enemyHeroId: HeroId }).enemyHeroId;
    render1v1Vs(playerHeroId, enemyHeroId, sim.playerKills, sim.enemyKills, isDraw ? 'draw' : won ? 'win' : 'lose');
    render1v1Hero(isDraw ? playerHeroId : won ? playerHeroId : enemyHeroId);
    playResultAnim();
    showOverlay('match-result', true);
  };

  currentLoop = loop;
  // v0.72.8: 统一独立 rAF 双循环 — 单机与在线同结构 (v0.60 node 版机制, 高刷屏手机走路/移动最稳)
  loop.start();
}

main().catch((err) => {
  console.error('启动失败:', err);
  const status = document.getElementById('load-status');
  if (status) status.textContent = '启动失败，请刷新重试';
});
