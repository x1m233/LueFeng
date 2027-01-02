// 掠锋 — 入口
// 工单#4+#5: 英雄实体 + 战斗系统
// 工单#10: 对局流程 — 选人 → 先杀 3 次获胜 → 结算
// 工单 AI-01 20260813: index.html 内联 CSS 拆分 — 按域引入, 顺序与原 <style> 级联一致 (base 最先)
import './ui/base.css';
import './ui/overlay.css';
import './ui/mapSelect.css';
import './ui/heroSelect.css';
import './ui/result.css';
import './ui/lobby.css';
import './ui/settings.css';
import './ui/account.css';
import './ui/matchHud.css';
import './ui/training.css';
import './ui/profile.css'; // 个人中心 (旧个人主页样式, v1.2.8 由 pcenter.css 替代, 保留 base)
import './ui/pcenter.css'; // 个人中心 (v1.2.8 重置): 左侧菜单 + 仪表盘
import './ui/friends.css'; // 好友面板 (v1.2.5)
import './ui/unify.css'; // UI 统一层 (v1.3.41): 页面外壳/侧栏/卡片/语义色 token + 商城重构
import './ui/v14.css'; // 掠锋 1.4.0-beta 混搭版 UI 皮肤: 大厅/选人初版 1.4 设计, HUD/结算/设置沿用原版

import { GameApp } from '@engine/GameApp';
import { InputManager } from '@engine/Input';
import { FixedTimestepLoop } from '@core/GameLoop';
import { checkVersionAndRefresh } from '@core/versionCheck';
import type { MapId } from '@core/MapDef';
import type { WasmEvent, WasmInput } from '@core/SimTypes';
import type { HeroId } from '@core/types';
import type { NetMatchStart } from '@net/NetMatch';
import { applyThemeToDOM } from '@ui/theme/Theme';
import { sound } from '@engine/SoundManager';
import { HEROES } from '@config/heroes';
import { mountIntro, initIntro, playIntro, getIntroBgm, setIntroExitToLobby } from '@ui/intro';
import { initLobbyBg } from '@ui/lobbyBg';
import { initHeroSelect, hideSkillPop } from '@ui/heroSelect';
import { initMapSelect } from '@ui/mapSelect';
import { enterFullscreenLandscape, fullscreenSupported, showIosFullscreenTip } from '@ui/fullscreen';
// ===== main.ts 拆分 (v0.90.0): 按域搬移到 src/ui/** (行为零变化重构) =====
// ===== main.ts 二次拆分 (AI-01 20260813): 对局装配 → matchSetup, 循环 → matchLoop =====
import { setMatchEnded } from './ui/result';
import {
  setupLobby, setupOnlinePanel, initOldMatchPanelAnchor, showOverlay,
  setLobbyMode, updatePlayBtn, setOnlineMatching, setOnlineAction,
  onlineAction, onlineSize, currentNetMatch, setCurrentNetMatch,
  setOnlineMyIndex, hideOnlinePanels,
  disconnectOnline, connectOnline, showMatchingPanel, startOnlineMatch,
} from './ui/lobby';
import { setupSettings, initAccountSection, openAccountDialog } from './ui/settings';
import { isLoggedIn } from './ui/account';
import { setupPCenter } from './ui/pcenter'; // 个人中心 (v1.2.8 重置): 菜单 + 三页仪表盘
import { setupFriends } from './ui/friends'; // 好友面板 (v1.2.5)
import { setupTrainingCamp } from './ui/training';
import { initWatermark, finishLoading, setLdPctTimer } from './ui/watermark';
import { build2v2Hud } from './ui/heroStatus';
export { build2v2Hud };
import { createLayoutEditor } from './ui/layoutEditor';
export { createLayoutEditor };
import { cleanupMatch } from './ui/matchScene';
import { createMatchEnv1v1, createMatchEnv2v2 } from './ui/matchSetup';
import { setupP2pEntry } from './ui/p2p';
import { createMatchLoop1v1, createMatchLoop2v2 } from './ui/matchLoop';

/** 触屏设备检测 (手机/平板) */
export const IS_TOUCH = typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** 全局共享: 引擎 + 输入 (对局重开时复用，不重建) */
export let gameApp: GameApp;
export let input: InputManager;
export let currentLoop: FixedTimestepLoop | null = null;
export function setCurrentLoop(v: FixedTimestepLoop | null): void { currentLoop = v; }
/** 当前对局的 HUD 按钮 (退出/清理时释放监听) */
export let lastHud: import('@engine/HudButtons').HudButtons | null = null;
export function setLastHud(v: import('@engine/HudButtons').HudButtons | null): void { lastHud = v; }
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
  initLobbyBg(); // 大厅背景灯明暗闪烁 (lobby-bg demo 实装: 蓝灯呼吸 + 粒子, 只渲染不改判定)
  setupOnlinePanel();
  setupSettings();
  setupP2pEntry(); // v1.3 局域网对战 (P2P WebRTC): 大厅入口 + 离线补报
  initAccountSection(); // v1.0.0 账号区块: 设置页账号 + 登录/注册面板 + 顶栏角标 (工单 B)
  setupPCenter(); // 个人中心 (v1.2.8 重置): 入口 + 菜单 + 三页仪表盘 + 账号操作
  setupFriends(); // 好友面板 (v1.2.5): tab 绑定
  // v1.1.0: 上线自动连接在线服务器 (免手动点「在线」/PLAY; 幂等, 断线后需手动重连)
  void connectOnline().catch(() => { /* 自动连接失败: 状态栏显示未连接, 可手动重试 */ });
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
    getIntroBgm()?.stop(); // 进大厅即停开场音乐
    setIntroExitToLobby(true); // 抑制随后的 resumeLobbyBgm 重播(否则进大厅音乐又被 fadeToLobby 续播)
    // v1.3 上线全员注册 + v1.2.17 登录/注册并存: 未登录(无账号) → 先过全屏着陆页 (默认登录, 可切注册)
    if (!isLoggedIn()) {
      openAccountDialog('login');
      // 登录/注册成功后由 submitAccount 跳转大厅 (见 enterLobbyIfLegal)
      return;
    }
    showOverlay('lobby', true);
  });
}

/** 进入大厅前的合法门禁 (v1.3 全员注册 + v1.2.17 登录/注册并存): 仅已登录用户可进; 未登录打开全屏着陆页 */
export function enterLobbyIfLegal(): void {
  if (!isLoggedIn()) { openAccountDialog('login'); return; }
  showOverlay('lobby', true);
}

/** 清理上一局的所有渲染对象与循环 */
/** 对局驱动统一接口: AI=TSMatch (TS 核心) / 在线=NetMatch (服务器快照) */
export interface SimDriver {
  step(dt: number, input: WasmInput, onEvent: (e: WasmEvent) => void): void;
  playerKills: number;
  enemyKills: number;
  timeLeft: number;
  winner: 'player' | 'enemy' | 'draw' | null;
  pickups: { x: number; y: number; isSuper: boolean }[];
  /** 1v1 敌方英雄 id (结算/终结演出立绘; v0.99.1 入接口 — 此前用强转读不存在的字段致崩溃) */
  enemyHeroId: HeroId;
  /** 双方昵称 (VS 对阵展示; 在线=服务器下发, 单机=本机昵称+AI 对手; 缺省时回落英雄名) */
  playerName?: string;
  enemyName?: string;
}

/** 2v2 在线对局渲染 (工单 2V2 客户端接入) — 服务器权威 4 英雄全量快照, 独立于 1v1 startMatch
 *  数据源: NetMatch.snap2v2 (heroes[4] + me + teamScores + totalDamage), 事件全量下发不翻转
 *  装配/循环已拆分至 matchSetup/matchLoop (AI-01 20260813) */
export async function startMatch2v2(mapId: MapId, info: NetMatchStart): Promise<void> {
  cleanupMatch();
  getIntroBgm()?.stop(); // 真正进入对局: 停止开场背景音乐 (此前延续至大厅)
  const env = createMatchEnv2v2(mapId, info);
  if (!env) return; // 2v2 信息缺失已在装配内 toast 回大厅
  const loop = createMatchLoop2v2(env);
  setCurrentLoop(loop);
  // v0.72.8: 在线也统一独立 rAF 双循环 (与单机同结构, 高刷屏更稳)
  loop.start();
}

export async function startMatch(playerHeroId: HeroId, mapId: MapId = 'standard', mode: 'ai' | 'online' = 'ai', startInfo?: NetMatchStart) {
  cleanupMatch();
  getIntroBgm()?.stop(); // 真正进入对局: 停止开场背景音乐 (此前延续至大厅)
  const env = createMatchEnv1v1(playerHeroId, mapId, mode, startInfo);
  if (!env) return; // 在线未连接已在装配内 toast 回大厅
  const loop = createMatchLoop1v1(env);
  // 10. 胜负结算: 出现胜者后循环内自动停并弹出结算界面 (装配 matchSetup / 回调 matchLoop)
  setCurrentLoop(loop);
  // v0.72.8: 统一独立 rAF 双循环 — 单机与在线同结构 (v0.60 node 版机制, 高刷屏手机走路/移动最稳)
  loop.start();
}

main().catch((err) => {
  console.error('启动失败:', err);
  const status = document.getElementById('load-status');
  if (status) status.textContent = '启动失败，请刷新重试';
});
