// 掠锋 — 对局装配 (AI-01 工单: main.ts 二次拆分 20260813)
// 自 src/main.ts 纯搬移 startMatch/startMatch2v2 的装配段落, 行为零变化 — 禁止顺手重构
// 职责: 场景/英雄/驱动/渲染/反馈/HUD 的创建与绑定; 循环回调见 matchLoop.ts
import { Text } from 'pixi.js';
import type { MapId } from '@core/MapDef';
import type { MapDef } from '@core/MapDef';
import { Hero } from '@core/Hero';
import { HeroRenderer } from '@engine/HeroRenderer';
import { HudButtons } from '@engine/HudButtons';
import { HEROES } from '@config/heroes';
import { sound } from '@engine/SoundManager';
import { TSMatch } from '@core/TSMatch';
import { toRenderEffect, type WasmEvent } from '@core/SimTypes';
import { createEmptyInput } from '@engine/Input';
import type { HeroId } from '@core/types';
import type { NetMatchStart } from '@net/NetMatch';
import { Theme } from '@ui/theme/Theme';
import { FONT, FS } from '@ui/theme/typography';
import { createMatchScene, cleanupMatch } from './matchScene';
import { createHeroStatus, build2v2Hud, uiFontFamily } from './heroStatus';
import { createPopupSystem, createToastSystem, createHintTip } from './feedback';
import { HERO_COLOR } from '../engine/EffectRenderer';
import {
  playFinisher, showResult2v2, showResult1v1, isFinisherActive,
  matchEnded, setCurrentMatchCamera, setCurrentTeamHeroes,
} from './result';
import {
  onlineMyIndex, currentNetMatch, setCurrentNetMatch, showOverlay,
  setLobbyMode, setSettingsReturnTo, setNavTab, readAIDifficulty,
} from './lobby';
import { pendingTraining, setActiveTrainingCamp, activeTrainingCamp } from './training';
import { toast } from './misc';
import { gameApp, input, currentLoop, setLastHud, IS_TOUCH, type SimDriver } from '../main';

// ===== 对局共享状态 (自 main.ts 模块级纯搬移: 跨对局单例) =====
export const inputState = createEmptyInput();
let lastFootstepAt = 0; // 脚步声节流 (移动中每 ~0.35s 一脚)
export const FOOTSTEP_GAP = 350;
/** 脚步声节流: tick 内更新 (import 绑定只读, 经 setter 写) */
export function bumpFootstepAt(now: number): void { lastFootstepAt = now; }
export function getLastFootstepAt(): number { return lastFootstepAt; }
export let lastSkillSfx = { id: '', at: 0 }; // 技能音效同帧去重 (一技能多特效只播一次)

/** 1v1 对局上下文: 原 startMatch 闭包变量的聚合 (tick/事件/渲染共享可变状态) */
export interface MatchEnv1v1 {
  playerHeroId: HeroId;
  mapId: MapId;
  mode: 'ai' | 'online';
  safe: number;
  mapDef: MapDef;
  camera: import('@engine/Camera').Camera;
  effectRenderer: import('@engine/EffectRenderer').EffectRenderer;
  pickupLayer: import('pixi.js').Container;
  myBlue: boolean;
  playerHero: Hero;
  enemyHero: Hero;
  sim: SimDriver;
  playerRenderer: HeroRenderer;
  enemyRenderer: HeroRenderer;
  summonRenders: Map<Hero, HeroRenderer>;
  summonMirrors: Hero[];
  popups: ReturnType<typeof createPopupSystem>;
  hitStop: number;
  onWasmEvent: (e: WasmEvent) => void;
  playerStatus: ReturnType<typeof createHeroStatus>;
  enemyStatus: ReturnType<typeof createHeroStatus>;
  scoreText: Text;
  timerText: Text;
  vsText: Text;
  countText: Text;
  hudButtons: HudButtons;
  hint: ReturnType<typeof createHintTip>;
  toasts: ReturnType<typeof createToastSystem>;
  // 入场动画状态 (tick/render 共享)
  INTRO_RUN: number;
  INTRO_COUNT: number;
  INTRO_END: number;
  selfSpawn: { x: number; y: number };
  foeSpawn: { x: number; y: number };
  enterBlue: { x: number; y: number };
  enterRed: { x: number; y: number };
  introTimer: number;
  introElapsed: boolean;
  lastCd: number;
  introGoPlayed: boolean;
  frameErrShown: boolean;
  /** v1.3.42: 倒计时文字低血量红色状态缓存 (避免每 tick 重复写 Text style) */
  _timerLow?: boolean;
}

/** 2v2 对局上下文: 原 startMatch2v2 闭包变量的聚合 */
export interface MatchEnv2v2 {
  mapId: MapId;
  info: NetMatchStart;
  net: import('@net/NetMatch').NetMatch;
  meIndex: number;
  myTeam: 'blue' | 'red';
  mapDef: MapDef;
  camera: import('@engine/Camera').Camera;
  effectRenderer: import('@engine/EffectRenderer').EffectRenderer;
  pickupLayer: import('pixi.js').Container;
  teamHeroes: Hero[];
  myHero: Hero;
  renderers: HeroRenderer[];
  summonMirrors: Hero[];
  summonRenders: HeroRenderer[];
  popups: ReturnType<typeof createPopupSystem>;
  onTeamEvent: (e: WasmEvent) => void;
  hud2: ReturnType<typeof build2v2Hud>;
  hudButtons: HudButtons;
  timerText: Text;
  toasts: ReturnType<typeof createToastSystem>;
  hint: ReturnType<typeof createHintTip>;
  switchPending: boolean;
  frameErrShown: boolean;
  showResult2v2FromNet: () => void;
}

// ===== 1v1 装配 (原 startMatch 段落, 每函数 ≤150 行) =====

/** 地图 + 摄像机 + 特效/血包层 (v0.80.0 共享 createMatchScene) */
export function setupMatchScene(mapId: MapId): {
  mapDef: MapDef;
  camera: import('@engine/Camera').Camera;
  effectRenderer: import('@engine/EffectRenderer').EffectRenderer;
  pickupLayer: import('pixi.js').Container;
} {
  return createMatchScene(mapId);
}

/** 英雄 — 玩家(蓝方)渲染镜像 + 对局驱动 (AI/在线/训练营 三分支) */
export function setupPlayerHeroAndSim(
  playerHeroId: HeroId,
  mapId: MapId,
  mode: 'ai' | 'online',
  startInfo: NetMatchStart | undefined,
  mapDef: MapDef,
  camera: import('@engine/Camera').Camera,
): { myBlue: boolean; playerHero: Hero; enemyHero: Hero; sim: SimDriver } | null {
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
      return null;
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
    // v0.99.2: 单机昵称 (本机 localStorage 昵称; 敌方固定 AI 对手 — 训练营同样生效)
    (sim as SimDriver).playerName = localStorage.getItem('yjh-player-name') || '新玩家';
    (sim as SimDriver).enemyName = 'AI 对手';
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
  return { myBlue, playerHero, enemyHero, sim };
}

/** 入场动画: 英雄从场外冲刺进场 (入场期间战斗冻结); 返回入场常量与初始位置 */
export function setupIntroParams(
  myBlue: boolean,
  mapDef: MapDef,
  playerHero: Hero,
  enemyHero: Hero,
): {
  INTRO_RUN: number; INTRO_COUNT: number; INTRO_END: number;
  selfSpawn: { x: number; y: number }; foeSpawn: { x: number; y: number };
  enterBlue: { x: number; y: number }; enterRed: { x: number; y: number };
} {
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
  return { INTRO_RUN, INTRO_COUNT, INTRO_END, selfSpawn, foeSpawn, enterBlue, enterRed };
}

/** 渲染镜像: 玩家 z100 / 敌方 z99 + 召唤物池 (刘泽中幻术 v0.95.0) */
export function setupRenderers1v1(
  playerHero: Hero,
  enemyHero: Hero,
  camera: import('@engine/Camera').Camera,
  selfSpawn: { x: number; y: number },
): {
  playerRenderer: HeroRenderer;
  enemyRenderer: HeroRenderer;
  summonRenders: Map<Hero, HeroRenderer>;
  summonMirrors: Hero[];
} {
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
  return { playerRenderer, enemyRenderer, summonRenders, summonMirrors };
}

/** 打击感反馈 (手感大于天: 飘字/白闪/震动/顿帧/音效一体; 由事件驱动) — 写入 env */
export function setupFeedback1v1(env: MatchEnv1v1): void {
  // 伤害飘字 (v0.80.0 共享 createPopupSystem)
  env.popups = createPopupSystem();
  env.hitStop = 0; // 命中顿帧剩余时间 (打击感: 短暂冻结模拟推进)

  /** WASM 事件消费: 技能特效/飘字/普攻/血包/击杀 */
  env.onWasmEvent = (e: WasmEvent): void => {
    switch (e.type) {
      case 'skill': {
        const eff = toRenderEffect(e);
        if (eff) {
          env.effectRenderer.emit(eff);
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
          const col = HERO_COLOR[env.playerHero.id] ?? 0xffffff;
          env.effectRenderer.emitSlash(env.playerHero.pos.x, env.playerHero.pos.y, env.playerHero.facing, false, col);
          // v0.93.0 强化普攻 (wj-s2 瞬锋淬势): 火刃斩特效 + 专属音效
          if (e.empowered) {
            env.effectRenderer.emit({ type: 'slash', pos: { x: env.playerHero.pos.x, y: env.playerHero.pos.y }, color: 0xff6a00, team: 'blue', duration: 0.3, skillId: 'wj-s2' });
            sound.playSkill('wj-s2');
          }
        } else {
          const col = HERO_COLOR[env.enemyHero.id] ?? 0xffffff;
          env.effectRenderer.emitSlash(env.enemyHero.pos.x, env.enemyHero.pos.y, env.enemyHero.facing, false, col);
          if (e.empowered) {
            env.effectRenderer.emit({ type: 'slash', pos: { x: env.enemyHero.pos.x, y: env.enemyHero.pos.y }, color: 0xff6a00, team: 'red', duration: 0.3, skillId: 'wj-s2' });
            sound.playSkill('wj-s2');
          }
        }
        break;
      }
      case 'popup': {
        if (!e.pos) return;
        const team = e.team ?? 'blue';
        if (e.heal) {
          env.popups.spawn(e.pos.x, e.pos.y - 30, e.dmg ?? 0, 0x40ff60, false, true);
        } else if (e.kind === 'dot') {
          // v0.53.6: 灼烧只弹伤害数字, 不触发命中反馈
          if ((e.dmg ?? 0) <= 0) return;
          env.popups.spawn(e.pos.x, e.pos.y, e.dmg!, team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, false);
        } else {
          const dmg = e.dmg ?? 0;
          if (dmg <= 0) return;
          const big = dmg >= 70; // 技能/强化普攻: 更重的反馈
          env.popups.spawn(e.pos.x, e.pos.y, dmg, team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, big);
          const renderer = team === 'blue' ? env.playerRenderer : env.enemyRenderer;
          renderer.flash(); // 受击白闪
          // v0.63 打击特效: 受击位移 + 命中星芒 — 攻击方向 = 攻击者(对方)指向受击者
          const attacker = team === 'blue' ? env.enemyHero : env.playerHero;
          const victim = team === 'blue' ? env.playerHero : env.enemyHero;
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
          env.effectRenderer.emitHitSpark(e.pos.x, e.pos.y, big, dirX, dirY); // 命中爆点星芒
          sound.play('hit'); // 重低音受击
          env.camera.shake(big ? 6 : 3, big ? 0.14 : 0.1); // 镜头震动
          // v0.61.0-beta17: 在线模式禁用命中顿帧 — 冻结 tick = input 停发 + 快照不同步,
          // 服务器位置照旧推进, 恢复瞬间硬切位置 → 正是"我一有动作就顿挫/延迟飙高"的根源
          if (env.mode !== 'online') env.hitStop = Math.max(env.hitStop, big ? 0.06 : 0.035); // 命中顿帧 (仅单机, 手感保留)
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
        const vp = e.killerSide === 'player' ? env.enemyHero : env.playerHero;
        const vcol = HERO_COLOR[vp.id] ?? 0xffffff;
        env.effectRenderer.emitHitSpark(vp.pos.x, vp.pos.y, true, 1, 0);
        env.effectRenderer.emitSlash(vp.pos.x, vp.pos.y, 0, true, vcol);
        env.effectRenderer.emitSlash(vp.pos.x, vp.pos.y, Math.PI / 2, true, vcol);
        if (e.killerSide === 'player') {
          env.toasts.spawn(`击杀了 ${e.victimName}！`, Theme.color.score.pixi);
        } else {
          env.toasts.spawn(`你被 ${e.killerName} 击败了`, Theme.color.danger.pixi);
        }
        break;
      }
    }
  };
}

/** HUD — 移动端优先 (状态栏/比分/倒计时/入场横幅/操作按钮/提示); 写入 env */
export function setupHud1v1(env: MatchEnv1v1): void {
  // 顶部双方英雄状态栏
  env.playerStatus = createHeroStatus(env.playerHero, true);
  env.enemyStatus = createHeroStatus(env.enemyHero, false);
  gameApp.hud.addChild(env.playerStatus.container);
  gameApp.hud.addChild(env.enemyStatus.container);

  // 顶部中间比分 (先杀 killToWin 次获胜) — v1.3.12 巨号等宽; v1.3.24 重排: 倒计时小字在上方, 比分居中, 目标在下 (分层清晰)
  env.scoreText = new Text({
    text: '0 : 0',
    style: { fontFamily: FONT.data, fontSize: FS.h2, fill: 0xffffff, fontWeight: 'bold' },
  });
  env.scoreText.anchor.set(0.5);
  env.scoreText.x = gameApp.screen.width / 2;
  env.scoreText.y = 22 + env.safe;
  gameApp.hud.addChild(env.scoreText);

  // 得分目标小标 (先 killToWin 杀; 训练营 killToWin 为极大值 → 隐藏, 由训练统计展示练习目标)
  const goalKill = (env.sim as { killToWin?: number }).killToWin;
  const showGoal = typeof goalKill === 'number' && goalKill <= 100;
  const goalTxt = new Text({
    text: `先 ${showGoal ? goalKill : 3} 杀`,
    style: { fontFamily: FONT.label, fontSize: 12, fill: Theme.color.score.pixi, fontWeight: 'bold' },
  });
  goalTxt.anchor.set(0.5);
  goalTxt.x = gameApp.screen.width / 2;
  goalTxt.y = 46 + env.safe;
  if (!showGoal) goalTxt.visible = false;
  gameApp.hud.addChild(goalTxt);

  // 倒计时 (5 分钟限制) — 移到比分正上方小字, 作次级信息 (不挤比分; v1.3.24)
  env.timerText = new Text({
    text: '5:00',
    style: { fontFamily: 'Fira Code, monospace', fontSize: 12, fill: Theme.color.textSecondary.pixi },
  });
  env.timerText.anchor.set(0.5);
  env.timerText.x = gameApp.screen.width / 2;
  env.timerText.y = 4 + env.safe;
  gameApp.hud.addChild(env.timerText);

  // 入场动画 UI: 对阵横幅 + 倒计时 (动画结束后销毁)
  env.vsText = new Text({
    text: `${env.playerHero.def.name}  VS  ${env.enemyHero.def.name}`,
    style: {
      fontFamily: uiFontFamily(), fontSize: 34, fill: 0xffffff, fontWeight: 'bold',
      stroke: { color: 0x000000, width: 5 }, // v1.3.15 入场横幅黑描边, 提升对比可读
    },
  });
  env.vsText.anchor.set(0.5);
  env.vsText.x = gameApp.screen.width / 2;
  env.vsText.y = gameApp.screen.height / 2 - 30;
  env.vsText.zIndex = 500;
  env.vsText.alpha = 0;
  gameApp.hud.addChild(env.vsText);

  env.countText = new Text({
    text: '',
    style: {
      fontFamily: FONT.data, fontSize: 96, fill: Theme.color.score.pixi, fontWeight: 'bold',
      stroke: { color: 0x000000, width: 8 }, // v1.3.15 倒计时等宽数字+黑描边, 更醒目
    },
  });
  env.countText.anchor.set(0.5);
  env.countText.x = gameApp.screen.width / 2;
  env.countText.y = gameApp.screen.height / 2 + 20;
  env.countText.zIndex = 500;
  env.countText.alpha = 0;
  gameApp.hud.addChild(env.countText);

  // 手机版操作按钮
  env.hudButtons = new HudButtons(env.playerHero, input, gameApp);
  gameApp.hud.addChild(env.hudButtons.container);
  setLastHud(env.hudButtons);

  // 固定摇杆: 每局开始重新挂载常驻显示 (cleanupMatch 会清空 HUD 层并销毁摇杆图形)
  if (IS_TOUCH) input.ensureJoystickVisible();

  // 游戏内设置: 暂停对局打开设置面板 (返回时恢复)
  env.hudButtons.onSettings = () => {
    setSettingsReturnTo('match');
    setNavTab('settings');
    currentLoop?.stop();
    currentNetMatch?.startHeartbeat(); // 设置暂停期间保活, 避免服务器 6s 判掉线
    showOverlay('settings', true);
  };
  // 游戏内退出: 结束对局回大厅
  env.hudButtons.onExit = () => {
    showOverlay('settings', false);
    showOverlay('match-result', false);
    showOverlay('hero-select', false);
    cleanupMatch();
    if (env.mode === 'online') {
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
  env.hint = createHintTip('左手摇杆移动 · 右手按钮技能');

  // 8. 击杀提示 (v0.80.0 共享 createToastSystem)
  env.toasts = createToastSystem(64 + env.safe);
}

/** 装配 1v1 完整上下文 (startMatch 骨架调用) — 失败(在线缺连接)返回 null */
export function createMatchEnv1v1(
  playerHeroId: HeroId,
  mapId: MapId,
  mode: 'ai' | 'online',
  startInfo: NetMatchStart | undefined,
): MatchEnv1v1 | null {
  const env = {} as MatchEnv1v1;
  env.playerHeroId = playerHeroId;
  env.mapId = mapId;
  env.mode = mode;
  // 全局安全区: 所有 HUD 元素 (血条/比分/按钮) 向屏幕中心内移，避开刘海屏/圆角
  env.safe = Number(localStorage.getItem('yjh-safe-offset')) || 0;

  // 2+3. 地图 + 摄像机 + 特效/血包层 (v0.80.0 共享 createMatchScene)
  const scene = setupMatchScene(mapId);
  env.mapDef = scene.mapDef;
  env.camera = scene.camera;
  env.effectRenderer = scene.effectRenderer;
  env.pickupLayer = scene.pickupLayer;

  // 4. 英雄 — 玩家(蓝方)渲染镜像 + 对局驱动
  const heroes = setupPlayerHeroAndSim(playerHeroId, mapId, mode, startInfo, env.mapDef, env.camera);
  if (!heroes) return null; // 在线未连接 → 已 toast 回大厅
  env.myBlue = heroes.myBlue;
  env.playerHero = heroes.playerHero;
  env.enemyHero = heroes.enemyHero;
  env.sim = heroes.sim;

  // 入场动画参数 + 初始位置
  const intro = setupIntroParams(env.myBlue, env.mapDef, env.playerHero, env.enemyHero);
  env.INTRO_RUN = intro.INTRO_RUN;
  env.INTRO_COUNT = intro.INTRO_COUNT;
  env.INTRO_END = intro.INTRO_END;
  env.selfSpawn = intro.selfSpawn;
  env.foeSpawn = intro.foeSpawn;
  env.enterBlue = intro.enterBlue;
  env.enterRed = intro.enterRed;

  // 5. 渲染
  const renders = setupRenderers1v1(env.playerHero, env.enemyHero, env.camera, env.selfSpawn);
  env.playerRenderer = renders.playerRenderer;
  env.enemyRenderer = renders.enemyRenderer;
  env.summonRenders = renders.summonRenders;
  env.summonMirrors = renders.summonMirrors;

  // 6. 打击感反馈 (事件消费)
  setupFeedback1v1(env);

  // 7. HUD — 移动端优先
  setupHud1v1(env);

  // 9. 循环状态
  env.introTimer = 0;
  env.introElapsed = false;
  env.lastCd = 0;
  env.introGoPlayed = false;
  env.frameErrShown = false;
  return env;
}

// ===== 2v2 装配 (原 startMatch2v2 段落, 每函数 ≤150 行) =====

/** 2v2: 校验 + 场景 + 4 英雄渲染镜像 + 渲染 + 召唤物池 */
export function setupTeamRenderers2v2(
  mapId: MapId,
  info: NetMatchStart,
): {
  net: import('@net/NetMatch').NetMatch;
  meIndex: number;
  myTeam: 'blue' | 'red';
  mapDef: MapDef;
  camera: import('@engine/Camera').Camera;
  effectRenderer: import('@engine/EffectRenderer').EffectRenderer;
  pickupLayer: import('pixi.js').Container;
  teamHeroes: Hero[];
  myHero: Hero;
  renderers: HeroRenderer[];
  summonMirrors: Hero[];
  summonRenders: HeroRenderer[];
} | null {
  const net = currentNetMatch;
  if (!net || !info.heroes) {
    toast('2v2 对局信息缺失');
    showOverlay('lobby', true);
    setLobbyMode('multi');
    return null;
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
  return { net, meIndex, myTeam, mapDef, camera, effectRenderer, pickupLayer, teamHeroes, myHero, renderers, summonMirrors, summonRenders };
}

/** 2v2 事件消费 (全量视角不翻转; kill 按名字归位); 写入 env */
export function setupFeedback2v2(env: MatchEnv2v2): void {
  // 4. 飘字 (v0.80.0 共享 createPopupSystem)
  env.popups = createPopupSystem();

  // 5. 2v2 事件消费 (全量视角不翻转; kill 按名字归位)
  env.onTeamEvent = (e: WasmEvent): void => {
    switch (e.type) {
      case 'skill': {
        const eff = toRenderEffect(e);
        if (eff) {
          env.effectRenderer.emit(eff);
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
          env.popups.spawn(e.pos.x, e.pos.y - 30, e.dmg ?? 0, 0x40ff60, false, true);
        } else {
          const dmg = e.dmg ?? 0;
          if (dmg <= 0) return;
          env.popups.spawn(e.pos.x, e.pos.y, dmg, team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, dmg >= 70);
          // 受击反馈: 按 pos 就近匹配英雄
          let best = -1;
          let bestD = Infinity;
          env.teamHeroes.forEach((h, i) => {
            if (h.team !== team) return;
            const d = Math.hypot(h.pos.x - e.pos!.x, h.pos.y - e.pos!.y);
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          });
          if (best >= 0 && env.renderers[best]) {
            env.renderers[best].flash();
            const dx = env.teamHeroes[best].pos.x - e.pos.x;
            const dy = env.teamHeroes[best].pos.y - e.pos.y;
            const dl = Math.hypot(dx, dy) || 1;
            env.renderers[best].hitPush(dx / dl, dy / dl, dmg >= 70);
            // v0.93.0 2v2 对齐 1v1: 命中星芒 + 受击音 + 镜头震动 (在线不顿帧)
            env.effectRenderer.emitHitSpark(e.pos.x, e.pos.y, dmg >= 70, 1, 0);
            sound.play('hit');
            env.camera.shake(dmg >= 70 ? 6 : 3, dmg >= 70 ? 0.14 : 0.1);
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
        const victim2 = env.teamHeroes.find((h) => h.def.name === e.victimName);
        if (victim2) {
          const vcol = HERO_COLOR[victim2.id] ?? 0xffffff;
          env.effectRenderer.emitHitSpark(victim2.pos.x, victim2.pos.y, true, 1, 0);
          env.effectRenderer.emitSlash(victim2.pos.x, victim2.pos.y, 0, true, vcol);
          env.effectRenderer.emitSlash(victim2.pos.x, victim2.pos.y, Math.PI / 2, true, vcol);
        }
        // 全量播报: 按名字匹配我方 (2v2 无 killerSide 翻转)
        const killerIsMine = env.teamHeroes.some((h, i) => (i < 2 ? 'blue' : 'red') === env.myTeam && h.def.name === e.killerName);
        if (killerIsMine) {
          env.toasts.spawn(`击杀了 ${e.victimName}！`, Theme.color.score.pixi);
        } else {
          env.toasts.spawn(`${e.killerName} 击杀了 ${e.victimName}`, Theme.color.textSecondary.pixi);
        }
        break;
      }
    }
  };
}

/** 2v2 HUD: 4 血条 + 队伍比分 + 切目标 + 倒计时 + 提示; 写入 env */
export function setupHud2v2(env: MatchEnv2v2): void {
  // 6. HUD: 2v2 4 血条 + 队伍比分 (AI-1 build2v2Hud)
  env.hud2 = build2v2Hud(gameApp, env.teamHeroes, env.meIndex, [0, 0]);
  env.hudButtons = new HudButtons(env.myHero, input, gameApp);
  gameApp.hud.addChild(env.hudButtons.container);
  setLastHud(env.hudButtons);
  // 2v2: 显示切目标按钮 + 接线 (下发 switchTarget 信号给服务器核心)
  env.switchPending = false;
  env.hudButtons.enableSwitchTarget();
  env.hudButtons.onSwitchTarget = () => {
    sound.play('click');
    env.switchPending = true;
  };
  if (IS_TOUCH) input.ensureJoystickVisible();
  env.hudButtons.onSettings = () => {
    setSettingsReturnTo('match');
    setNavTab('settings');
    currentLoop?.stop();
    env.net.startHeartbeat();
    showOverlay('settings', true);
  };
  env.hudButtons.onExit = () => {
    showOverlay('settings', false);
    showOverlay('match-result', false);
    cleanupMatch();
    env.net.destroy();
    setCurrentNetMatch(null);
    showOverlay('lobby', true);
    setLobbyMode('multi');
  };

  // 顶部倒计时
  env.timerText = new Text({
    text: '5:00',
    style: { fontFamily: 'Fira Code, monospace', fontSize: 16, fill: Theme.color.textSecondary.pixi },
  });
  env.timerText.anchor.set(0.5);
  env.timerText.x = gameApp.screen.width / 2;
  env.timerText.y = 40;
  gameApp.hud.addChild(env.timerText);

  // 击杀 toast (顶部浮动; v0.80.0 共享 createToastSystem)
  env.toasts = createToastSystem(64);

  // 操作提示 (v0.80.0 共享 createHintTip)
  env.hint = createHintTip('左手摇杆移动 · 右手按钮技能 · 切目标钮切换锁定');
}

/** 2v2 结算闭包 (NetMatch.onEnd2v2 已接线 → showResult2v2; 循环兜底检测 teamWinner) */
export function createShowResult2v2(net: import('@net/NetMatch').NetMatch): () => void {
  return (): void => {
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
}

/** 装配 2v2 完整上下文 (startMatch2v2 骨架调用) — 失败(信息缺失)返回 null */
export function createMatchEnv2v2(mapId: MapId, info: NetMatchStart): MatchEnv2v2 | null {
  const env = {} as MatchEnv2v2;
  env.mapId = mapId;
  env.info = info;
  const setup = setupTeamRenderers2v2(mapId, info);
  if (!setup) return null;
  env.net = setup.net;
  env.meIndex = setup.meIndex;
  env.myTeam = setup.myTeam;
  env.mapDef = setup.mapDef;
  env.camera = setup.camera;
  env.effectRenderer = setup.effectRenderer;
  env.pickupLayer = setup.pickupLayer;
  env.teamHeroes = setup.teamHeroes;
  env.myHero = setup.myHero;
  env.renderers = setup.renderers;
  env.summonMirrors = setup.summonMirrors;
  env.summonRenders = setup.summonRenders;

  // 4. 飘字 + 5. 事件消费
  setupFeedback2v2(env);
  // 6. HUD
  setupHud2v2(env);
  // 7. 结算闭包
  env.showResult2v2FromNet = createShowResult2v2(env.net);
  env.frameErrShown = false;
  return env;
}
