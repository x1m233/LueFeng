// 掠锋 — 对局循环 (AI-01 工单: main.ts 二次拆分 20260813)
// 自 src/main.ts 纯搬移 startMatch/startMatch2v2 的 FixedTimestepLoop 三回调, 行为零变化 — 禁止顺手重构
// 职责: tick/render/err 回调; 装配见 matchSetup.ts
import { FixedTimestepLoop } from '@core/GameLoop';
import { Hero } from '@core/Hero';
import { HeroRenderer } from '@engine/HeroRenderer';
import { HEROES } from '@config/heroes';
import { sound } from '@engine/SoundManager';
import { TSMatch } from '@core/TSMatch';
import type { HeroId } from '@core/types';
import { Theme } from '@ui/theme/Theme';
import { syncPickupLayer } from './matchScene';
import { toast } from './misc';
import {
  finisherTick, finisherCamera, isFinisherActive, playFinisher,
  showResult1v1, reportLocalAiMatch, NAME_TO_HERO_ID, FINISHER_TIME_SCALE, ZERO_INPUT, matchEnded,
} from './result';
import { activeTrainingCamp } from './training';
import { currentNetMatch } from './lobby';
import { input, currentLoop, gameApp } from '../main';
import { inputState, bumpFootstepAt, getLastFootstepAt, FOOTSTEP_GAP } from './matchSetup';
import type { MatchEnv1v1, MatchEnv2v2 } from './matchSetup';

// ===== 1v1 循环 (原 startMatch 游戏循环段落) =====

/** 1v1 tick: 终结演出/顿帧/入场/输入/驱动/比分/训练营/胜负结算 */
export function matchTick1v1(env: MatchEnv1v1, dt: number): void {
  // 终结演出 (决胜击杀): 冻结/慢放/定格/回位, 输入全屏蔽; 演出结束回调进结算
  if (finisherTick(dt, () => env.sim.step(dt * FINISHER_TIME_SCALE, ZERO_INPUT, env.onWasmEvent))) return;
  // 命中顿帧 (打击感): 短暂冻结模拟推进 (特效/飘字由渲染线程继续), 输入暂缓
  if (env.hitStop > 0) {
    env.hitStop -= dt;
    input.clearTriggers();
    return;
  }
  // 入场动画: 英雄冲刺进场 + 战斗冻结 (不响应输入/AI/技能)
  env.introTimer += dt;
  if (env.introTimer < env.INTRO_END) {
    const p = Math.min(1, env.introTimer / env.INTRO_RUN);
    const e = 1 - (1 - p) * (1 - p); // easeOutQuad 冲刺感
    env.playerHero.pos.x = env.enterBlue.x + (env.selfSpawn.x - env.enterBlue.x) * e;
    env.playerHero.pos.y = env.enterBlue.y + (env.selfSpawn.y - env.enterBlue.y) * e;
    env.playerHero.prevPos.x = env.playerHero.pos.x;
    env.playerHero.prevPos.y = env.playerHero.pos.y;
    env.enemyHero.pos.x = env.enterRed.x + (env.foeSpawn.x - env.enterRed.x) * e;
    env.enemyHero.pos.y = env.enterRed.y + (env.foeSpawn.y - env.enterRed.y) * e;
    env.enemyHero.prevPos.x = env.enemyHero.pos.x;
    env.enemyHero.prevPos.y = env.enemyHero.pos.y;
    // 倒计时音效
    if (env.introTimer >= env.INTRO_COUNT && env.introTimer < env.INTRO_END - 0.4) {
      const n = 3 - Math.floor((env.introTimer - env.INTRO_COUNT) / 0.5);
      if (n >= 1 && n !== env.lastCd) {
        env.lastCd = n;
        sound.play('countdown');
      }
    }
    input.clearTriggers();
    return;
  }
  if (!env.introGoPlayed) {
    env.introGoPlayed = true;
    sound.play('go');
    // 在线: 开局位置诊断 (方便定位"同位置出生"问题)
    if (env.mode === 'online') {
      console.info('[在线] 开局 pos', {
        player: { x: env.playerHero.pos.x, y: env.playerHero.pos.y },
        enemy: { x: env.enemyHero.pos.x, y: env.enemyHero.pos.y },
      });
    }
  }

  const polled = input.poll();
  Object.assign(inputState, polled);
  // 微弱脚步声: 仅玩家自身移动, 节流 0.35s (1v1)
  const fNow = performance.now();
  if ((inputState.moveX !== 0 || inputState.moveY !== 0) && fNow - getLastFootstepAt() > FOOTSTEP_GAP) {
    bumpFootstepAt(fNow);
    sound.play('footstep');
  }

  env.sim.step(
    dt,
    {
      moveX: inputState.moveX,
      moveY: inputState.moveY,
      skill1: inputState.skill1,
      skill2: inputState.skill2,
      skillUlt: inputState.skillUlt,
      attack: inputState.attack,
    },
    env.onWasmEvent,
  );

  // 比分与倒计时 (每帧从快照刷新; 对象可能已随 cleanupMatch 销毁, 判空防异常)
  if (!env.scoreText.destroyed) {
    const sStr = `${env.sim.playerKills} : ${env.sim.enemyKills}`;
    if (env.scoreText.text !== sStr) env.scoreText.text = sStr;
  }
  const rem = env.sim.timeLeft;
  if (!env.timerText.destroyed) {
    const m = Math.floor(rem / 60);
    const s = Math.floor(rem % 60);
    const tStr = `${m}:${s.toString().padStart(2, '0')}`;
    if (env.timerText.text !== tStr) env.timerText.text = tStr;
    if (env.timerText.style) {
      const low = rem < 60;
      if (env._timerLow !== low) {
        env._timerLow = low;
        env.timerText.style.fill = low ? Theme.color.danger.pixi : Theme.color.textSecondary.pixi;
      }
    }
  }

  // 训练营 (ADR-0008): 达到练习目标 (killToWin) → 终结演出 → 训练统计结算 (无胜负语义; sim.winner 恒 null)
  if (activeTrainingCamp && !isFinisherActive() && (env.sim as TSMatch).trainingGoalReached) {
    playFinisher({
      won: true,
      killerPos: { x: env.playerHero.pos.x, y: env.playerHero.pos.y },
      killerKey: env.playerHeroId,
      baseZoom: env.camera.zoom, zoomMul: 1.25,
      onDone: () => showResult1v1(env.sim, env.playerHeroId),
    });
  }
  // 出现胜者 → 停循环 + 弹出结算界面
  // v0.84.0 修复: 此前 input.clearTriggers/return 残留在此 if 块内, 每帧提前返回,
  // 导致胜负判定永不执行 — 单机 3:0 不结算 (v0.77.0 删 16s 兜底块时的回归)
  // v0.86.0: 平局直接结算; 有胜负先播终结演出 (~4s) 结束再结算
  if (env.sim.winner) {
    // v1.3 本地人机对局上报 (在线由 env.net 驱动不走此分支; 训练营 reportLocalAiMatch 内部已拦截)
    if (env.mode !== 'online') reportLocalAiMatch(env.sim, env.playerHeroId);
    if (env.sim.winner === 'draw') {
      showResult1v1(env.sim, env.playerHeroId);
    } else if (!isFinisherActive()) {
      const won = env.sim.winner === 'player';
      playFinisher({
        won,
        killerPos: { x: won ? env.playerHero.pos.x : env.enemyHero.pos.x, y: won ? env.playerHero.pos.y : env.enemyHero.pos.y },
        // v0.99.1: 直接用 SimDriver.enemyHeroId (此前强转读 NetMatch 不存在的字段 → 终结演出立绘 undefined → 'avatar' 崩溃)
        killerKey: won ? env.playerHeroId : env.sim.enemyHeroId,
        baseZoom: env.camera.zoom, zoomMul: 1.25,
        onDone: () => showResult1v1(env.sim, env.playerHeroId),
      });
    }
  }

  input.clearTriggers();
}

/** 1v1 render: 入场横幅/插值位置/召唤物/特效/血包/状态栏/摄像机 (dt=真实帧间隔秒) */
export function matchRender1v1(env: MatchEnv1v1, alpha: number, dt: number = 1 / 60): void {
  // 入场动画 UI: 对阵横幅淡入淡出 + 3-2-1 倒计时 + 开始!
  if (env.introTimer < env.INTRO_END) {
    env.vsText.x = gameApp.screen.width / 2;
    env.vsText.y = gameApp.screen.height / 2 - 30;
    env.countText.x = gameApp.screen.width / 2;
    env.countText.y = gameApp.screen.height / 2 + 20;

    if (env.introTimer < env.INTRO_COUNT) {
      // VS 横幅: 淡入 0.3s, 结束前 0.25s 淡出
      const fadeIn = Math.min(1, env.introTimer / 0.3);
      const fadeOut = env.introTimer > env.INTRO_COUNT - 0.25 ? (env.INTRO_COUNT - env.introTimer) / 0.25 : 1;
      env.vsText.alpha = Math.max(0, fadeIn * fadeOut);
      env.countText.alpha = 0;
    } else if (env.introTimer < env.INTRO_END - 0.4) {
      // 3-2-1 倒计时 (每 0.5s 一个数字, 轻微缩放)
      env.vsText.alpha = 0;
      const n = 3 - Math.floor((env.introTimer - env.INTRO_COUNT) / 0.5);
      if (n >= 1) {
        env.countText.text = String(n);
        const phase = (env.introTimer - env.INTRO_COUNT) % 0.5;
        env.countText.scale.set(1.3 - 0.3 * (phase / 0.5));
        env.countText.alpha = 1;
      }
    } else {
      // 开始!
      env.vsText.alpha = 0;
      env.countText.text = '开始！';
      const t = (env.introTimer - (env.INTRO_END - 0.4)) / 0.4;
      env.countText.scale.set(1 + t * 0.4);
      env.countText.alpha = Math.max(0, 1 - t);
    }
  } else if (!env.introElapsed) {
    env.vsText.destroy();
    env.countText.destroy();
    env.introElapsed = true;
  }

  // 插值位置 (在线: 快照到达时间插值抵消网络抖动; 单机: tick 间 alpha 插值; 入场动画期间用本地 pos)
  // 注意: 必须通过 interp.renderInterp() 调用以保留 this 绑定, 解构调用会丢失 this 抛异常
  const interp = env.sim as { renderInterp?: (h: Hero) => { x: number; y: number } };
  // v0.61.0-beta29: hasInterp 条件修正 — 入场动画期间用本地 pos (prevPos/pos 由入场脚本驱动),
  // 入场后 (introElapsed) 在线模式必须继续走 renderInterp 的快照延迟插值 (snapBuf + INTERP_LAG),
  // 否则退回本地 alpha 插值: 在线下 syncHero 每帧重置 prevPos + 快照 30Hz 跳变 → 渲染位置每 33ms 跳一次 = 抽搐
  const hasInterp = env.introElapsed && !!interp.renderInterp;
  const pi = hasInterp ? interp.renderInterp!(env.playerHero) : null;
  const pe = hasInterp ? interp.renderInterp!(env.enemyHero) : null;
  const px = pi ? pi.x : env.playerHero.prevPos.x + (env.playerHero.pos.x - env.playerHero.prevPos.x) * alpha;
  const py = pi ? pi.y : env.playerHero.prevPos.y + (env.playerHero.pos.y - env.playerHero.prevPos.y) * alpha;
  const ex = pe ? pe.x : env.enemyHero.prevPos.x + (env.enemyHero.pos.x - env.enemyHero.prevPos.x) * alpha;
  const ey = pe ? pe.y : env.enemyHero.prevPos.y + (env.enemyHero.pos.y - env.enemyHero.prevPos.y) * alpha;

  env.playerRenderer.update({ x: px, y: py }, dt);
  env.enemyRenderer.update({ x: ex, y: ey }, dt);

  // 召唤物渲染 (刘泽中幻术 v0.95.0): 单机=sim 召唤物实体 / 在线=net.summonSnaps 快照镜像 (假身半透明)
  if (env.mode === 'online') {
    const snaps = currentNetMatch?.summonSnaps ?? [];
    while (env.summonMirrors.length < snaps.length) {
      const snap = snaps[env.summonMirrors.length];
      const m = new Hero(HEROES[(snap.id as HeroId)] ?? HEROES.wuxiaojun, snap.team ?? 'red', { x: snap.pos.x, y: snap.pos.y });
      env.summonMirrors.push(m);
    }
    while (env.summonMirrors.length > snaps.length) env.summonMirrors.pop();
    for (let i = 0; i < env.summonMirrors.length; i++) {
      const s = snaps[i];
      const m = env.summonMirrors[i];
      m.pos.x = s.pos.x; m.pos.y = s.pos.y;
      m.facing = s.facing;
      m.hp = s.hp;
      let r = env.summonRenders.get(m);
      if (!r) {
        r = new HeroRenderer(m, false);
        r.container.zIndex = 98;
        gameApp.world.addChild(r.container);
        env.summonRenders.set(m, r);
      }
      r.container.alpha = s.kind === 'decoy' ? 0.5 : 1;
      r.update(m.pos, dt);
    }
    for (const [m, r] of env.summonRenders) {
      if (!env.summonMirrors.includes(m)) {
        r.container.destroy({ children: true });
        env.summonRenders.delete(m);
      }
    }
  } else {
    const simSummons = (env.sim as unknown as { summons?: { list: { hero: Hero; kind: string }[] } }).summons?.list ?? [];
    for (const s of simSummons) {
      let r = env.summonRenders.get(s.hero);
      if (!r) {
        r = new HeroRenderer(s.hero, false);
        r.container.zIndex = 98;
        gameApp.world.addChild(r.container);
        env.summonRenders.set(s.hero, r);
      }
      r.container.alpha = s.kind === 'decoy' ? 0.5 : 1;
      r.update(s.hero.pos, dt);
    }
    for (const [h, r] of env.summonRenders) {
      if (!simSummons.some((s) => s.hero === h)) {
        r.container.destroy({ children: true });
        env.summonRenders.delete(h);
      }
    }
  }

  // 技能特效更新 (按真实帧间隔推进)
  env.effectRenderer.update(dt);

  // 血包地面图标同步 (数据源: 驱动快照)
  syncPickupLayer(env.pickupLayer, env.sim.pickups);

  // 顶部状态栏 (受全局安全区影响: 靠边元素内移)
  env.playerStatus.container.x = 10 + env.safe;
  env.playerStatus.container.y = 10 + env.safe;
  env.playerStatus.update(dt);
  env.enemyStatus.container.x = gameApp.screen.width - 150 - env.safe;
  env.enemyStatus.container.y = 10 + env.safe;
  env.enemyStatus.update(dt);

  // 比分保持居中 (安全区使其下移，避开顶部刘海)
  env.scoreText.x = gameApp.screen.width / 2;
  env.scoreText.y = 22 + env.safe; // v1.3.24 对齐 setupHud1v1 (倒计时上移后比分下移)

  // 击杀提示 + 伤害飘字 + 操作提示 (v0.80.0 共享系统 update)
  env.toasts.update();
  env.popups.update();

  // 手机操作按钮冷却更新
  env.hudButtons.update();
  env.hint.update();

  // 摄像机跟随玩家 (终结演出期间: 推近锁定击杀者 / 回位)
  if (isFinisherActive()) finisherCamera(env.camera);
  else env.camera.follow({ x: px, y: py });
  env.camera.update(gameApp.screen, dt);
  env.camera.applyToWorld(gameApp.world);
}

/** 1v1 err: 帧异常可见提示 (显示完整 message + 首个堆栈位置, 只弹一次) */
export function matchErr1v1(env: MatchEnv1v1, err: unknown): void {
  if (!env.frameErrShown) {
    env.frameErrShown = true;
    const e = err as Error;
    const st = (e?.stack?.split('\n')[1] ?? '').trim();
    toast(`运行异常: ${e?.message ?? String(err)}${st ? ' @' + st.slice(-40) : ''}`);
  }
}

/** 1v1 循环: 装配 FixedTimestepLoop 三回调 (启动由调用方 setCurrentLoop + start) */
export function createMatchLoop1v1(env: MatchEnv1v1): FixedTimestepLoop {
  const loop = new FixedTimestepLoop(
    {
      tick: (dt) => matchTick1v1(env, dt),
    },
    (alpha, dt) => matchRender1v1(env, alpha, dt),
    (err) => matchErr1v1(env, err),
  );
  return loop;
}

// ===== 2v2 循环 (原 startMatch2v2 游戏循环段落) =====

/** 2v2 tick: 终结演出/输入/网络驱动/队伍比分/结算兜底 */
export function matchTick2v2(env: MatchEnv2v2, dt: number): void {
  // 终结演出 (决胜击杀): 冻结/慢放/定格/回位, 输入全屏蔽; 演出结束回调进结算
  if (finisherTick(dt, () => env.net.step(dt * FINISHER_TIME_SCALE, { ...ZERO_INPUT, switchTarget: false }, env.onTeamEvent))) return;
  const polled = input.poll();
  Object.assign(inputState, polled);
  // 微弱脚步声: 仅玩家自身移动, 节流 0.35s (2v2)
  const fNow = performance.now();
  if ((inputState.moveX !== 0 || inputState.moveY !== 0) && fNow - getLastFootstepAt() > FOOTSTEP_GAP) {
    bumpFootstepAt(fNow);
    sound.play('footstep');
  }

  env.net.step(
    dt,
    {
      moveX: inputState.moveX,
      moveY: inputState.moveY,
      skill1: inputState.skill1,
      skill2: inputState.skill2,
      skillUlt: inputState.skillUlt,
      attack: inputState.attack,
      switchTarget: env.switchPending,
    },
    env.onTeamEvent,
  );
  env.switchPending = false; // 切目标为帧信号, 下发后复位

  // 队伍比分 + 倒计时
  env.hud2.updateScores(env.net.teamScores);
  const rem = env.net.timeLeft;
  if (!env.timerText.destroyed) {
    const m = Math.floor(rem / 60);
    const s = Math.floor(rem % 60);
    env.timerText.text = `${m}:${s.toString().padStart(2, '0')}`;
    if (env.timerText.style) env.timerText.style.fill = rem < 60 ? Theme.color.danger.pixi : Theme.color.textSecondary.pixi;
  }

  // 结算 (服务器快照携带队伍胜者) — v0.86.0: 有胜负先播终结演出 (冻结/慢放/定格/回位) 再结算
  if (env.net.teamWinner && !matchEnded) {
    if (env.net.teamWinner === 'draw') {
      env.showResult2v2FromNet();
      currentLoop?.stop();
    } else if (!isFinisherActive()) {
      const myTeam2: 'blue' | 'red' = env.net.meIndex < 2 ? 'blue' : 'red';
      const winTeam: 'blue' | 'red' = env.net.teamWinner === 'red' ? 'red' : 'blue';
      const winHeroIdx = winTeam === 'blue' ? 0 : 2;
      const winHero = winTeam === 'blue' ? env.teamHeroes[0] : env.teamHeroes[2];
      // v0.99.1: 镜像未就绪时直接结算 (此前非空断言, 空数组时 winHero.pos 崩溃)
      if (!winHero || env.teamHeroes.length < 4) {
        env.showResult2v2FromNet();
        currentLoop?.stop();
        return;
      }
      playFinisher({
        won: env.net.teamWinner === myTeam2,
        killerPos: { x: winHero.pos.x, y: winHero.pos.y },
        killerKey: (NAME_TO_HERO_ID[env.net.teamHeroNames[winHeroIdx]] ?? 'wuxiaojun') as HeroId,
        baseZoom: env.camera.zoom, zoomMul: 1.15,
        heroNames: env.net.teamHeroNames, winTeam,
        onDone: () => { env.showResult2v2FromNet(); currentLoop?.stop(); },
      });
    }
    return;
  }
  input.clearTriggers();
}

/** 2v2 render: 4 英雄插值/召唤物/特效/血包/状态栏/摄像机 (dt=真实帧间隔秒) */
export function matchRender2v2(env: MatchEnv2v2, _alpha: number, dt: number = 1 / 60): void {
  // 4 英雄渲染 (v0.94.5-fix: 走 NetMatch.renderInterp 快照缓冲插值, 消除走路 PPT)
  let myIp: { x: number; y: number } | null = null;
  env.teamHeroes.forEach((h, i) => {
    const ip = env.net.renderInterp(h);
    if (i === env.net.meIndex) myIp = ip;
    env.renderers[i].update({ x: ip.x, y: ip.y }, dt);
  });
  // 召唤物渲染 (刘泽中幻术 v0.95.0): 对齐快照 (镜像位置/血量/状态 + renderer; 假身半透明)
  const snaps = env.net.summonSnaps;
  while (env.summonMirrors.length < snaps.length) {
    const snap = snaps[env.summonMirrors.length];
    const m = new Hero(HEROES[(snap.id as HeroId)] ?? HEROES.wuxiaojun, snap.team ?? 'red', { x: snap.pos.x, y: snap.pos.y });
    env.summonMirrors.push(m);
  }
  while (env.summonMirrors.length > snaps.length) env.summonMirrors.pop();
  while (env.summonRenders.length < env.summonMirrors.length) {
    const r = new HeroRenderer(env.summonMirrors[env.summonRenders.length], false);
    r.container.zIndex = 98;
    gameApp.world.addChild(r.container);
    env.summonRenders.push(r);
  }
  while (env.summonRenders.length > env.summonMirrors.length) {
    env.summonRenders.pop()!.container.destroy({ children: true });
  }
  for (let i = 0; i < env.summonMirrors.length; i++) {
    const s = snaps[i];
    const m = env.summonMirrors[i];
    m.pos.x = s.pos.x; m.pos.y = s.pos.y;
    m.facing = s.facing;
    m.hp = s.hp;
    env.summonRenders[i].container.alpha = s.kind === 'decoy' ? 0.5 : 1;
    env.summonRenders[i].update(m.pos, dt);
  }
  env.effectRenderer.update(dt);
  syncPickupLayer(env.pickupLayer, env.net.pickups);
  env.hud2.statuses.forEach((st) => st.update(dt));
  env.hudButtons.update();
  if (isFinisherActive()) finisherCamera(env.camera);
  // v0.99.1: 摄像机跟随插值位置 (此前跟硬切镜像 env.myHero.pos → 整屏每 31ms 跳一次 = 两人走路瞬移)
  else env.camera.follow(myIp ?? env.myHero.pos);
  env.camera.update(gameApp.screen, dt);
  env.camera.applyToWorld(gameApp.world);
  // 击杀 toast + 飘字 + 操作提示 (v0.80.0 共享系统 update)
  env.toasts.update();
  env.popups.update();
  env.hint.update();
}

/** 2v2 err: 帧异常可见提示 (只弹一次) */
export function matchErr2v2(env: MatchEnv2v2, err: unknown): void {
  if (!env.frameErrShown) {
    env.frameErrShown = true;
    const e = err as Error;
    const st = (e?.stack?.split('\n')[1] ?? '').trim();
    toast(`运行异常: ${e?.message ?? String(err)}${st ? ' @' + st.slice(-40) : ''}`);
  }
}

/** 2v2 循环: 装配 FixedTimestepLoop 三回调 (启动由调用方 setCurrentLoop + start) */
export function createMatchLoop2v2(env: MatchEnv2v2): FixedTimestepLoop {
  const loop = new FixedTimestepLoop(
    {
      tick: (dt) => matchTick2v2(env, dt),
    },
    (alpha, dt) => matchRender2v2(env, alpha, dt),
    (err) => matchErr2v2(env, err),
  );
  return loop;
}
