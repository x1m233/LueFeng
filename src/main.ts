// 掠锋 — 入口
// 工单#4+#5: 英雄实体 + 战斗系统
// 工单#10: 对局流程 — 选人 → 先杀 3 次获胜 → 结算


import { Text } from 'pixi.js';
import { GameApp } from '@engine/GameApp';
import { InputManager, createEmptyInput } from '@engine/Input';
import { FixedTimestepLoop } from '@core/GameLoop';
import { checkVersionAndRefresh } from '@core/versionCheck';
import type { MapId } from '@core/MapDef';
import { Hero } from '@core/Hero';
import { HeroRenderer } from '@engine/HeroRenderer';
import { HudButtons } from '@engine/HudButtons';
import { HEROES } from '@config/heroes';
import { sound } from '@engine/SoundManager';
import { TSMatch } from '@core/TSMatch';
import { toRenderEffect, type WasmEvent, type WasmInput } from '@core/SimTypes';
import type { HeroId } from '@core/types';
import type { NetMatchStart } from '@net/NetMatch';
import { Theme, applyThemeToDOM } from '@ui/theme/Theme';
import { mountIntro, initIntro, playIntro, getIntroBgm } from '@ui/intro';
import { initLobbyBg } from '@ui/lobbyBg';
import { initHeroSelect, hideSkillPop } from '@ui/heroSelect';
import { initMapSelect } from '@ui/mapSelect';
import { enterFullscreenLandscape, fullscreenSupported, showIosFullscreenTip } from '@ui/fullscreen';
// ===== main.ts 拆分 (v0.90.0): 按域搬移到 src/ui/** (行为零变化重构) =====
import {
  playFinisher, finisherTick, finisherCamera, showResult2v2, showResult1v1,
  isFinisherActive, NAME_TO_HERO_ID, FINISHER_TIME_SCALE, ZERO_INPUT,
  matchEnded, setMatchEnded, setCurrentMatchCamera, setCurrentTeamHeroes,
} from './ui/result';
import {
  setupLobby, setupOnlinePanel, initOldMatchPanelAnchor, showOverlay,
  setLobbyMode, updatePlayBtn, setOnlineMatching, setOnlineAction,
  onlineAction, onlineSize, currentNetMatch, setCurrentNetMatch,
  onlineMyIndex, setOnlineMyIndex, setSettingsReturnTo,
  setNavTab, readAIDifficulty, hideOnlinePanels,
  disconnectOnline, connectOnline, showMatchingPanel, startOnlineMatch,
} from './ui/lobby';
import { setupSettings } from './ui/settings';
import { setupTrainingCamp, pendingTraining, activeTrainingCamp, setActiveTrainingCamp } from './ui/training';
import { initWatermark, finishLoading, setLdPctTimer } from './ui/watermark';
import { createHeroStatus, build2v2Hud, uiFontFamily } from './ui/heroStatus';
export { build2v2Hud };
import { createPopupSystem, createToastSystem, createHintTip } from './ui/feedback';
import { createLayoutEditor } from './ui/layoutEditor';
export { createLayoutEditor };
import { cleanupMatch, createMatchScene, syncPickupLayer } from './ui/matchScene';
import { HERO_COLOR } from './engine/EffectRenderer';
import { CampaignSim, type CampaignEvent, type CampaignBattleDef } from './core/CampaignSim';
import { buildCampaignHud } from './ui/campaignHud';
import { initCampaignUI, showCampaignResult, endCampaignBattle, openMap, type CampaignAllyResult } from './ui/campaign';

/** 触屏设备检测 (手机/平板) */
export const IS_TOUCH = typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** 全局共享: 引擎 + 输入 (对局重开时复用，不重建) */
export let gameApp: GameApp;
const inputState = createEmptyInput();
let lastFootstepAt = 0; // 脚步声节流 (移动中每 ~0.35s 一脚)
const FOOTSTEP_GAP = 350;
let lastSkillSfx = { id: '', at: 0 }; // 技能音效同帧去重 (一技能多特效只播一次)
export let input: InputManager;
export let currentLoop: FixedTimestepLoop | null = null;
export function setCurrentLoop(v: FixedTimestepLoop | null): void { currentLoop = v; }
/** 当前对局的 HUD 按钮 (退出/清理时释放监听) */
export let lastHud: HudButtons | null = null;
export function setLastHud(v: HudButtons | null): void { lastHud = v; }
let pendingHeroId: HeroId | null = null;

import {
  toast, enterFullscreen, applyFontSelection, applyGlassSelection, FONT_KEY, GLASS_KEY,
} from './ui/misc';
export {
  toast, enterFullscreen, applyFontSelection, applyGlassSelection, FONT_KEY, GLASS_KEY,
};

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
    setLdPctTimer(window.setInterval(() => {
      n = Math.min(88, n + 2 + Math.random() * 3);
      ldPctEl.textContent = Math.floor(n) + '%';
    }, 120));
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
            setOnlineAction(null);
            setOnlineMatching(true); // 进队列即视为匹配中 (PLAY 大按钮切为「取消匹配」, 不等服务器 queueing 确认)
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
  initCampaignUI(startCampaign); // v0.95 战役模式 (AI-1): 入口/节点地图/对白接线
  initLobbyBg(); // 大厅背景灯明暗闪烁 (lobby-bg demo 实装: 蓝灯呼吸 + 粒子, 只渲染不改判定)
  setupOnlinePanel();
  setupSettings();
  initOldMatchPanelAnchor(); // v0.69.8: 旧版匹配面板跟随 PLAY 区尺寸自动重锚 (切版本/缩放/标题字号)

  // 4. 再来一局 / 返回大厅 (每一层界面都有退出路径)
  document.getElementById('btn-rematch')?.addEventListener('click', () => {
    enterFullscreen();
    setMatchEnded(false);
    showOverlay('match-result', false);
    if (currentNetMatch) {
      // 在线: 断开旧会话回首页 (保持多人在线选中), 重新连接
      disconnectOnline();
      setOnlineMyIndex(0);
      showOverlay('lobby', true);
      setLobbyMode('multi');
      void connectOnline();
    } else {
      showOverlay('hero-select', true);
    }
  });
  document.getElementById('btn-result-home')?.addEventListener('click', () => {
    setMatchEnded(false);
    currentNetMatch?.destroy();
    setCurrentNetMatch(null);
    showOverlay('match-result', false);
    showOverlay('lobby', true);
    // v0.94.6-fix: 对局结束回大厅必须清匹配状态 (否则显示还在匹配/取消匹配)
    setOnlineMatching(false);
    setOnlineAction(null);
    updatePlayBtn();
    hideOnlinePanels();
  });
  document.getElementById('btn-select-back')?.addEventListener('click', () => {
    hideSkillPop();
    const fromOnline = onlineAction !== null;
    setOnlineAction(null);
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
/** 伤害飘字系统 (世界层上飘 + 淡入淡出; 还原 60 版: 每帧 new Text, 无对象池) */
/** 血包层上一帧数据快照 (脏检查: 未变化则跳过重建, 避免每帧销毁/创建 Graphics 拖垮主线程) */
/** 对局驱动统一接口: AI=WasmMatch (wasm 核心) / 在线=NetMatch (服务器快照) */
export interface SimDriver {
  step(dt: number, input: WasmInput, onEvent: (e: WasmEvent) => void): void;
  playerKills: number;
  enemyKills: number;
  timeLeft: number;
  winner: 'player' | 'enemy' | 'draw' | null;
  pickups: { x: number; y: number; isSuper: boolean }[];
}

/** 2v2 在线对局渲染 (工单 2V2 客户端接入) — 服务器权威 4 英雄全量快照, 独立于 1v1 startMatch
 *  数据源: NetMatch.snap2v2 (heroes[4] + me + teamScores + totalDamage), 事件全量下发不翻转 */
export async function startMatch2v2(mapId: MapId, info: NetMatchStart): Promise<void> {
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
  setCurrentMatchCamera(camera);
  setCurrentTeamHeroes(teamHeroes);
  const myHero = teamHeroes[meIndex];

  // 3. 渲染: 自己醒目, 队友/敌人常规
  const renderers = teamHeroes.map((h, i) => {
    const r = new HeroRenderer(h, i === meIndex);
    r.container.zIndex = i === meIndex ? 100 : 99 - i;
    gameApp.world.addChild(r.container);
    return r;
  });

  // 3.5 召唤物渲染 (刘泽中幻术 v0.95.0): 快照 → 镜像池 + renderer 池 (对齐 net.summonSnaps)
  const summonMirrors: Hero[] = [];
  const summonRenders: HeroRenderer[] = [];

  // 特效/血包层已在 createMatchScene 创建 (v0.80.0)
  camera.snapTo(myHero.pos);

  // 4. 飘字 (v0.80.0 共享 createPopupSystem)
  const popups = createPopupSystem();

  // 5. 2v2 事件消费 (全量视角不翻转; kill 按名字归位)
  const onTeamEvent = (e: WasmEvent): void => {
    switch (e.type) {
      case 'skill': {
        const eff = toRenderEffect(e);
        if (eff) {
          effectRenderer.emit(eff);
          // 技能专属音效: 同帧同 skillId 去重 (如 wj-ult 的 wave+burn 只播一次)
          if (eff.skillId) {
            const now = performance.now();
            if (!(eff.skillId === lastSkillSfx.id && now - lastSkillSfx.at < 120)) {
              lastSkillSfx = { id: eff.skillId, at: now };
              sound.playSkill(eff.skillId);
            }
          }
        }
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
            // v0.93.0 2v2 对齐 1v1: 命中星芒 + 受击音 + 镜头震动 (在线不顿帧)
            effectRenderer.emitHitSpark(e.pos.x, e.pos.y, dmg >= 70, 1, 0);
            sound.play('hit');
            camera.shake(dmg >= 70 ? 6 : 3, dmg >= 70 ? 0.14 : 0.1);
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
        // v0.93.0 击杀视觉特效: 爆点大星芒 + 十字闪光 (victim 位置, 英雄色)
        const victim2 = teamHeroes.find((h) => h.def.name === e.victimName);
        if (victim2) {
          const vcol = HERO_COLOR[victim2.id] ?? 0xffffff;
          effectRenderer.emitHitSpark(victim2.pos.x, victim2.pos.y, true, 1, 0);
          effectRenderer.emitSlash(victim2.pos.x, victim2.pos.y, 0, true, vcol);
          effectRenderer.emitSlash(victim2.pos.x, victim2.pos.y, Math.PI / 2, true, vcol);
        }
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
    setSettingsReturnTo('match');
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
    setCurrentNetMatch(null);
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
        // 微弱脚步声: 仅玩家自身移动, 节流 0.35s (2v2)
        const fNow = performance.now();
        if ((inputState.moveX !== 0 || inputState.moveY !== 0) && fNow - lastFootstepAt > FOOTSTEP_GAP) {
          lastFootstepAt = fNow;
          sound.play('footstep');
        }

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
          } else if (!isFinisherActive()) {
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
    (_alpha) => {
      // 4 英雄渲染 (v0.94.5-fix: 走 NetMatch.renderInterp 快照缓冲插值, 消除走路 PPT)
      teamHeroes.forEach((h, i) => {
        const ip = net.renderInterp(h);
        renderers[i].update({ x: ip.x, y: ip.y });
      });
      // 召唤物渲染 (刘泽中幻术 v0.95.0): 对齐快照 (镜像位置/血量/状态 + renderer; 假身半透明)
      const snaps = net.summonSnaps;
      while (summonMirrors.length < snaps.length) {
        const snap = snaps[summonMirrors.length];
        const m = new Hero(HEROES[(snap.id as HeroId)] ?? HEROES.wuxiaojun, snap.team ?? 'red', { x: snap.pos.x, y: snap.pos.y });
        summonMirrors.push(m);
      }
      while (summonMirrors.length > snaps.length) summonMirrors.pop();
      while (summonRenders.length < summonMirrors.length) {
        const r = new HeroRenderer(summonMirrors[summonRenders.length], false);
        r.container.zIndex = 98;
        gameApp.world.addChild(r.container);
        summonRenders.push(r);
      }
      while (summonRenders.length > summonMirrors.length) {
        summonRenders.pop()!.container.destroy({ children: true });
      }
      for (let i = 0; i < summonMirrors.length; i++) {
        const s = snaps[i];
        const m = summonMirrors[i];
        m.pos.x = s.pos.x; m.pos.y = s.pos.y;
        m.facing = s.facing;
        m.hp = s.hp;
        summonRenders[i].container.alpha = s.kind === 'decoy' ? 0.5 : 1;
        summonRenders[i].update(m.pos);
      }
      effectRenderer.update(1 / 60);
      syncPickupLayer(pickupLayer, net.pickups);
      hud2.statuses.forEach((st) => st.update());
      hudButtons.update();
      if (isFinisherActive()) finisherCamera(camera);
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

  setCurrentLoop(loop);
  // v0.72.8: 在线也统一独立 rAF 双循环 (与单机同结构, 高刷屏更稳)
  loop.start();
}

/**
 * 战役战斗 (v0.95 AI-1): 本地 CampaignSim 小队 + 波次/Boss + 长按轮盘切换 + 战役 HUD/结算
 * 仿 startMatch 单机骨架: createMatchScene + FixedTimestepLoop + 事件消费; 零在线改动
 */
export function startCampaign(battle: CampaignBattleDef, nodeId: string): void {
  cleanupMatch();
  getIntroBgm()?.stop();
  // v0.96.1-fix: 对局全屏切换 — 隐藏大厅/节点地图 overlay + topbar (此前漏切, 大厅露着盖住对局)
  showOverlay('lobby', false);
  showOverlay('campaign-map', false);
  showOverlay('campaign-menu', false);
  document.getElementById('topbar')?.classList.add('hidden');

  const { camera, effectRenderer } = createMatchScene(battle.mapId);
  const campaign = new CampaignSim(battle);
  const popups = createPopupSystem();
  const hud = buildCampaignHud(gameApp, campaign);
  gameApp.hud.addChild(hud.container);

  // v0.96.2-fix: 战役战斗操作按钮 (摇杆 + 普攻 + 技能1/2/大招) — 此前只有切换轮盘, 打不了怪
  let hudButtons = new HudButtons(campaign.allies[0], input, gameApp);
  gameApp.hud.addChild(hudButtons.container);
  lastHud = hudButtons;
  if (IS_TOUCH) input.ensureJoystickVisible();

  // 渲染镜像: allies 固定 + enemies 每波动态重建
  const heroRenders = new Map<object, HeroRenderer>();
  const allyRenders = campaign.allies.map((h) => {
    const r = new HeroRenderer(h, true);
    gameApp.world.addChild(r.container);
    heroRenders.set(h, r);
    return r;
  });
  let enemyRenders: HeroRenderer[] = [];
  const syncEnemies = (): void => {
    if (enemyRenders.length === campaign.enemies.length) return;
    for (const r of enemyRenders) {
      r.container.destroy();
      heroRenders.delete(r);
    }
    enemyRenders = campaign.enemies.map((h) => {
      const r = new HeroRenderer(h, false);
      gameApp.world.addChild(r.container);
      heroRenders.set(h, r);
      return r;
    });
  };
  syncEnemies();

  let elapsed = 0;
  // 开局默认显示「波 1 / N」(CampaignSim 构造已生成第 1 波, 不额外发 wave-start 事件)
  hud.onWaveStart(0, battle.waves.length);

  /** 战役事件消费 (NetEvent 战斗事件 + wave-start/boss-rage/switch) */
  const consumeCampaignEvent = (e: CampaignEvent): void => {
    switch (e.type) {
      case 'wave-start':
        hud.onWaveStart(e.wave, e.total);
        break;
      case 'boss-rage':
        hud.onBossRage();
        toast('暗影统帅进入狂暴状态！');
        break;
      case 'switch':
        toast(`切换操控：${e.toName}`);
        // v0.96.2-fix: 切换操控 → 重建操作按钮绑定新英雄 (技能/大招跟随)
        hudButtons.destroy();
        gameApp.hud.removeChild(hudButtons.container);
        hudButtons = new HudButtons(campaign.allies[campaign.activeAllyIndex] ?? campaign.allies[0], input, gameApp);
        gameApp.hud.addChild(hudButtons.container);
        lastHud = hudButtons;
        break;
      case 'attack':
        sound.play('attack');
        break;
      case 'skill': {
        const eff = toRenderEffect(e);
        if (eff) {
          effectRenderer.emit(eff);
          if (eff.skillId) {
            const now = performance.now();
            if (!(eff.skillId === lastSkillSfx.id && now - lastSkillSfx.at < 120)) {
              lastSkillSfx = { id: eff.skillId, at: now };
              sound.playSkill(eff.skillId);
            }
          }
        }
        break;
      }
      case 'pickup':
        sound.play('skill');
        break;
      case 'popup': {
        if (!e.pos) break;
        if (e.heal) {
          popups.spawn(e.pos.x, e.pos.y - 30, e.dmg ?? 0, 0x40ff60, false, true);
          break;
        }
        const dmg = e.dmg ?? 0;
        if (dmg <= 0) break;
        const big = dmg >= 70;
        popups.spawn(e.pos.x, e.pos.y, dmg, e.team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, big);
        // 受击反馈: 就近英雄白闪 + 命中星芒 + 震动 (顿帧由 CampaignSim 内部 hitStop)
        let best: HeroRenderer | null = null;
        let bestD = Infinity;
        for (const r of heroRenders.values()) {
          const d = Math.hypot(r.container.x - e.pos.x, r.container.y - e.pos.y);
          if (d < bestD) {
            bestD = d;
            best = r;
          }
        }
        best?.flash();
        effectRenderer.emitHitSpark(e.pos.x, e.pos.y, big, 1, 0);
        sound.play('hit');
        camera.shake(big ? 6 : 3, big ? 0.14 : 0.1);
        break;
      }
      case 'kill': {
        sound.play('kill');
        // 击杀视觉: victim 位置按名字匹配
        const victim = campaign.allHeroes.find((h) => h.def.name === e.victimName);
        if (victim) {
          const vcol = HERO_COLOR[victim.id] ?? 0xffffff;
          effectRenderer.emitHitSpark(victim.pos.x, victim.pos.y, true, 1, 0);
          effectRenderer.emitSlash(victim.pos.x, victim.pos.y, 0, true, vcol);
          effectRenderer.emitSlash(victim.pos.x, victim.pos.y, Math.PI / 2, true, vcol);
        }
        const killerIsAlly = campaign.allies.some((h) => h.def.name === e.killerName);
        if (killerIsAlly) {
          toasts.spawn(`击杀了 ${e.victimName}！`, Theme.color.score.pixi);
        } else {
          toasts.spawn(`${e.killerName} 击杀了 ${e.victimName}`, Theme.color.textSecondary.pixi);
        }
        break;
      }
    }
  };

  const toasts = createToastSystem(42);

  const loop = new FixedTimestepLoop({
    tick: (dt) => {
      const polled = input.poll();
      Object.assign(inputState, polled);

      const dir = hud.consumeSwitchDirection();
      campaign.step(
        dt,
        {
          moveX: inputState.moveX,
          moveY: inputState.moveY,
          skill1: inputState.skill1,
          skill2: inputState.skill2,
          skillUlt: inputState.skillUlt,
          attack: inputState.attack,
          switchTarget: false,
        },
        { direction: dir },
      );

      // 事件消费
      for (const e of campaign.events) consumeCampaignEvent(e);

      // 渲染同步
      syncEnemies();
      const active = campaign.allies[campaign.activeAllyIndex];
      if (active) camera.follow(active.pos);
      camera.update(gameApp.screen);
      camera.applyToWorld(gameApp.world);
      for (let i = 0; i < allyRenders.length; i++) allyRenders[i].update(campaign.allies[i].pos);
      for (let i = 0; i < enemyRenders.length; i++) enemyRenders[i].update(campaign.enemies[i].pos);
      effectRenderer.update(dt);
      hud.update(dt, campaign);
      popups.update();
      toasts.update();
      elapsed += dt;

      // 战役胜负 → 结算
      if (campaign.done) {
        currentLoop?.stop();
        hud.teardown();
        hudButtons.destroy(); // v0.96.2-fix: 结束清操作按钮监听
        const victory = campaign.result === 'victory';
        endCampaignBattle(nodeId, victory);
        const allyRes: CampaignAllyResult[] = campaign.allies.map((h) => ({ name: h.def.name, alive: h.state === 'alive' }));
        showCampaignResult(
          victory,
          allyRes,
          elapsed,
          () => startCampaign(battle, nodeId), // 再来一局: 重打当前节点
          () => {
            // 返回: 打开节点地图
            cleanupMatch();
            openMap();
          },
        );
        return;
      }
      input.clearTriggers();
    },
  },
  () => {
    /* 渲染已并入 tick, onRender 空实现 */
  },
  );
  currentLoop = loop;
  loop.start();
}

export async function startMatch(playerHeroId: HeroId, mapId: MapId = 'standard', mode: 'ai' | 'online' = 'ai', startInfo?: NetMatchStart) {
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
    setActiveTrainingCamp(pendingTraining !== null);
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
        if (!activeTrainingCamp || isFinisherActive()) return;
        playFinisher({
          won: true,
          killerPos: { x: playerHero.pos.x, y: playerHero.pos.y },
          killerKey: playerHeroId,
          baseZoom: camera.zoom, zoomMul: 1.25,
          onDone: () => showResult1v1(sim, playerHeroId),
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

  // 召唤物渲染 (刘泽中幻术 v0.95.0): 分身/假身 — 单机=sim 召唤物实体 / 在线=快照镜像 (假身半透明幻影感)
  const summonRenders = new Map<Hero, HeroRenderer>();
  const summonMirrors: Hero[] = []; // 在线 1v1: 快照 → 镜像池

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
        if (eff) {
          effectRenderer.emit(eff);
          // 技能专属音效: 同帧同 skillId 去重 (如 wj-ult 的 wave+burn 只播一次)
          if (eff.skillId) {
            const now = performance.now();
            if (!(eff.skillId === lastSkillSfx.id && now - lastSkillSfx.at < 120)) {
              lastSkillSfx = { id: eff.skillId, at: now };
              sound.playSkill(eff.skillId);
            }
          }
        }
        break;
      }
      case 'attack': {
        sound.play('attack');
        // v0.63 打击特效: 出手斩击线 — 沿攻击者 facing 方向一道硬边刀光 (v0.93.0 英雄专属色)
        if (e.side === 'player') {
          const col = HERO_COLOR[playerHero.id] ?? 0xffffff;
          effectRenderer.emitSlash(playerHero.pos.x, playerHero.pos.y, playerHero.facing, false, col);
          // v0.93.0 强化普攻 (wj-s2 瞬锋淬势): 火刃斩特效 + 专属音效
          if (e.empowered) {
            effectRenderer.emit({ type: 'slash', pos: { x: playerHero.pos.x, y: playerHero.pos.y }, color: 0xff6a00, team: 'blue', duration: 0.3, skillId: 'wj-s2' });
            sound.playSkill('wj-s2');
          }
        } else {
          const col = HERO_COLOR[enemyHero.id] ?? 0xffffff;
          effectRenderer.emitSlash(enemyHero.pos.x, enemyHero.pos.y, enemyHero.facing, false, col);
          if (e.empowered) {
            effectRenderer.emit({ type: 'slash', pos: { x: enemyHero.pos.x, y: enemyHero.pos.y }, color: 0xff6a00, team: 'red', duration: 0.3, skillId: 'wj-s2' });
            sound.playSkill('wj-s2');
          }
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
        // v0.93.0 击杀视觉特效: 爆点大星芒 + 十字闪光 (victim 位置, 英雄色)
        const vp = e.killerSide === 'player' ? enemyHero : playerHero;
        const vcol = HERO_COLOR[vp.id] ?? 0xffffff;
        effectRenderer.emitHitSpark(vp.pos.x, vp.pos.y, true, 1, 0);
        effectRenderer.emitSlash(vp.pos.x, vp.pos.y, 0, true, vcol);
        effectRenderer.emitSlash(vp.pos.x, vp.pos.y, Math.PI / 2, true, vcol);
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
    setSettingsReturnTo('match');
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
      setCurrentNetMatch(null);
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
        // 微弱脚步声: 仅玩家自身移动, 节流 0.35s (1v1)
        const fNow = performance.now();
        if ((inputState.moveX !== 0 || inputState.moveY !== 0) && fNow - lastFootstepAt > FOOTSTEP_GAP) {
          lastFootstepAt = fNow;
          sound.play('footstep');
        }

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
        if (activeTrainingCamp && !isFinisherActive() && (sim as TSMatch).trainingGoalReached) {
          playFinisher({
            won: true,
            killerPos: { x: playerHero.pos.x, y: playerHero.pos.y },
            killerKey: playerHeroId,
            baseZoom: camera.zoom, zoomMul: 1.25,
            onDone: () => showResult1v1(sim, playerHeroId),
          });
        }
        // 出现胜者 → 停循环 + 弹出结算界面
        // v0.84.0 修复: 此前 input.clearTriggers/return 残留在此 if 块内, 每帧提前返回,
        // 导致胜负判定永不执行 — 单机 3:0 不结算 (v0.77.0 删 16s 兜底块时的回归)
        // v0.86.0: 平局直接结算; 有胜负先播终结演出 (~4s) 结束再结算
        if (sim.winner) {
          if (sim.winner === 'draw') {
            showResult1v1(sim, playerHeroId);
          } else if (!isFinisherActive()) {
            const won = sim.winner === 'player';
            playFinisher({
              won,
              killerPos: { x: won ? playerHero.pos.x : enemyHero.pos.x, y: won ? playerHero.pos.y : enemyHero.pos.y },
              killerKey: won ? playerHeroId : (sim as unknown as { enemyHeroId: HeroId }).enemyHeroId,
              baseZoom: camera.zoom, zoomMul: 1.25,
              onDone: () => showResult1v1(sim, playerHeroId),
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

      // 召唤物渲染 (刘泽中幻术 v0.95.0): 单机=sim 召唤物实体 / 在线=net.summonSnaps 快照镜像 (假身半透明)
      if (mode === 'online') {
        const snaps = currentNetMatch?.summonSnaps ?? [];
        while (summonMirrors.length < snaps.length) {
          const snap = snaps[summonMirrors.length];
          const m = new Hero(HEROES[(snap.id as HeroId)] ?? HEROES.wuxiaojun, snap.team ?? 'red', { x: snap.pos.x, y: snap.pos.y });
          summonMirrors.push(m);
        }
        while (summonMirrors.length > snaps.length) summonMirrors.pop();
        for (let i = 0; i < summonMirrors.length; i++) {
          const s = snaps[i];
          const m = summonMirrors[i];
          m.pos.x = s.pos.x; m.pos.y = s.pos.y;
          m.facing = s.facing;
          m.hp = s.hp;
          let r = summonRenders.get(m);
          if (!r) {
            r = new HeroRenderer(m, false);
            r.container.zIndex = 98;
            gameApp.world.addChild(r.container);
            summonRenders.set(m, r);
          }
          r.container.alpha = s.kind === 'decoy' ? 0.5 : 1;
          r.update(m.pos);
        }
        for (const [m, r] of summonRenders) {
          if (!summonMirrors.includes(m)) {
            r.container.destroy({ children: true });
            summonRenders.delete(m);
          }
        }
      } else {
        const simSummons = (sim as unknown as { summons?: { list: { hero: Hero; kind: string }[] } }).summons?.list ?? [];
        for (const s of simSummons) {
          let r = summonRenders.get(s.hero);
          if (!r) {
            r = new HeroRenderer(s.hero, false);
            r.container.zIndex = 98;
            gameApp.world.addChild(r.container);
            summonRenders.set(s.hero, r);
          }
          r.container.alpha = s.kind === 'decoy' ? 0.5 : 1;
          r.update(s.hero.pos);
        }
        for (const [h, r] of summonRenders) {
          if (!simSummons.some((s) => s.hero === h)) {
            r.container.destroy({ children: true });
            summonRenders.delete(h);
          }
        }
      }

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
      if (isFinisherActive()) finisherCamera(camera);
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

  // 10. 胜负结算: 出现胜者后停止循环并弹出结算界面 (原创风格全屏: 左立绘 + 右信息, 三态 胜主题/败暗/平中性)
  setCurrentLoop(loop);
  // v0.72.8: 统一独立 rAF 双循环 — 单机与在线同结构 (v0.60 node 版机制, 高刷屏手机走路/移动最稳)
  loop.start();
}

main().catch((err) => {
  console.error('启动失败:', err);
  const status = document.getElementById('load-status');
  if (status) status.textContent = '启动失败，请刷新重试';
});
