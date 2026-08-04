// 一决钧浩 — 入口
// 工单#4+#5: 英雄实体 + 战斗系统
// 工单#10: 对局流程 — 选人 → 先杀 3 次获胜 → 结算

import { Text, Container, Graphics } from 'pixi.js';
import { GameApp } from '@engine/GameApp';
import { InputManager, createEmptyInput } from '@engine/Input';
import { FixedTimestepLoop } from '@core/GameLoop';
import { createStandardMap } from '@core/MapDef';
import { MapRenderer } from '@engine/MapRenderer';
import { Camera } from '@engine/Camera';
import { Hero } from '@core/Hero';
import { HeroRenderer } from '@engine/HeroRenderer';
import { SkillExecutor } from '@core/Skills';
import { SimpleAI } from '@core/AI';
import { EffectRenderer } from '@engine/EffectRenderer';
import { HudButtons } from '@engine/HudButtons';
import { HEROES } from '@config/heroes';
import { CHANGELOG, CURRENT_VERSION } from '@config/changelog';
import type { VersionEntry } from '@config/changelog';
import { Match } from '@core/Match';
import { sound } from '@engine/SoundManager';
import { getQualityConfig, setQualityTier } from '@engine/QualityTier';
import { NetClient } from '@net/client';
import type { PlayerInfo } from '@net/protocol';
import { OnlineMatch } from '@engine/OnlineMatch';
import type { QualityTier } from '@core/types';
import type { HeroId } from '@core/types';
import { Theme, applyThemeToDOM, setPalette, type PaletteKey } from '@ui/theme/Theme';

/** 触屏设备检测 (手机/平板) */
const IS_TOUCH = typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** 全局共享: 引擎 + 输入 (对局重开时复用，不重建) */
let gameApp: GameApp;
const inputState = createEmptyInput();
let input: InputManager;
let currentLoop: FixedTimestepLoop | null = null;
/** 设置界面返回目标: 大厅 / 本地对局 / 在线对局 */
let settingsReturnTo: 'lobby' | 'match' | 'online' = 'lobby';
/** 当前对局的 HUD 按钮 (退出/清理时释放监听) */
let lastHud: HudButtons | null = null;
/** 在线对战状态 */
let netClient: NetClient | null = null;
let onlineMode = false;
let onlineMatch: OnlineMatch | null = null;
/** 在线大厅: 选人后的动作 (匹配/挑战/接受挑战/建房/加房) */
type OnlineContext = 'match' | 'challenge' | 'accept-challenge' | 'room-create' | 'room-join';
let onlineContext: OnlineContext = 'match';
/** 发起挑战的目标玩家 id */
let challengeTargetId = '';
/** 接受挑战的来源玩家 id */
let acceptFromId = '';
/** 待加入的房间号 */
let pendingRoomCode = '';
/** 服务器分配的本机玩家 id */
let selfId = '';
/** 本机玩家名 (localStorage 持久化) */
let playerName = localStorage.getItem('yjh-player-name') ?? '';
/** 等待界面的类型 (取消时区分取消挑战/取消房间) */
let waitingKind: 'room' | 'challenge' | null = null;
let toastTimer = 0;

/** 全局水印: 左下角显示版本 / 浏览器 / 系统，贯穿加载页到结算 */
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

  const device = ua.match(
    /(iPhone[\d,A-Z]+|Pixel\s?\d+|SM-[A-Z\d]+|MI\s?\d+\s?(?:Pro|Max|Ultra)?|Redmi[\w\s]*|HUAWEI[\w\s]*|OPPO[\w\s]*|vivo[\w\s]*)/i,
  )?.[0] ?? '';

  el.textContent = `一决钧浩 v${CURRENT_VERSION} · ${browser} · ${os}${device ? ' · ' + device : ''}`;
}

/** 顶部英雄状态栏: 头像 + 名字 + 血条 */
function createHeroStatus(hero: Hero): { container: Container; update: () => void } {
  const container = new Container();
  const teamColor = hero.team === 'blue' ? Theme.color.ally.pixi : Theme.color.enemy.pixi;

  // 头像圆
  const avatar = new Graphics();
  avatar.circle(0, 0, 13).fill({ color: teamColor, alpha: 0.95 });
  avatar.circle(0, 0, 13).stroke({ width: 2, color: 0xffffff, alpha: 0.35 });

  // 名字
  const name = new Text({
    text: hero.def.name,
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 12, fill: 0xffffff, fontWeight: 'bold' },
  });
  name.x = 19;
  name.y = -6;
  name.anchor.set(0, 0.5);

  // 血条
  const hpBg = new Graphics();
  hpBg.roundRect(19, 4, 110, 8, 4).fill({ color: Theme.color.hpBg.pixi, alpha: 0.8 });
  const hp = new Graphics();

  container.addChild(avatar, name, hpBg, hp);

  const update = (): void => {
    const ratio = hero.hpRatio;
    hp.clear();
    if (ratio > 0) {
      const color = ratio > 0.5 ? Theme.color.hpHigh.pixi : ratio > 0.25 ? Theme.color.hpMid.pixi : Theme.color.hpLow.pixi;
      hp.roundRect(19, 4, 110 * ratio, 8, 4).fill(color);
    }
    container.alpha = hero.isAlive ? 1 : 0.4;
  };

  return { container, update };
}

/** 显示/隐藏 DOM 遮罩层 */
function showOverlay(id: string, visible: boolean): void {
  document.getElementById(id)?.classList.toggle('hidden', !visible);
}

/** 片头动画: 打开网页先播 LOGO 开场，点击"点击开始"后进入大厅 */
function playIntro(): void {
  const intro = document.getElementById('intro');
  if (!intro) {
    showOverlay('lobby', true);
    return;
  }
  intro.classList.remove('hidden');

  // 点击任意处 (含"点击开始"按钮): 进入大厅 + 全屏 + 初始化音频
  intro.addEventListener('click', () => {
    if (intro.classList.contains('hidden')) return; // 防重复
    intro.classList.add('hidden');
    enterFullscreen();
    sound.init();
    showOverlay('lobby', true);
  });
}

/** 游戏大厅: AI 对决 / 真人在线 / 设置 */
function setupLobby(): void {
  document.getElementById('btn-ai-match')?.addEventListener('click', () => {
    sound.init();
    onlineMode = false;
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = '先击杀对方 3 次获胜';
    showOverlay('lobby', false);
    showOverlay('hero-select', true);
  });
  document.getElementById('btn-online')?.addEventListener('click', () => {
    sound.init();
    onlineMode = true;
    showOverlay('lobby', false);
    showOverlay('online-lobby', true);
    void openOnlineLobby();
  });
  document.getElementById('btn-open-settings')?.addEventListener('click', () => {
    sound.init();
    settingsReturnTo = 'lobby';
    const backBtn = document.getElementById('btn-settings-back');
    if (backBtn) backBtn.textContent = '返回大厅';
    showOverlay('lobby', false);
    showOverlay('settings', true);
  });
}

/** 设置界面: 标签页(画质/声音/按键与HUD) + 各设置项 */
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

  // 画质档位
  const qualityRow = document.getElementById('quality-row');
  const currentTier = getQualityConfig().tier;
  qualityRow?.querySelectorAll<HTMLElement>('.set-tag').forEach((el) => {
    const t = el.dataset.tier;
    el.classList.toggle('active', t === currentTier);
    el.addEventListener('click', () => {
      if (!t) return;
      setQualityTier(t as QualityTier);
      qualityRow.querySelectorAll<HTMLElement>('.set-tag').forEach((e) => e.classList.remove('active'));
      el.classList.add('active');
    });
  });

  // 主题配色 (运行时切换: DOM 立即生效, Canvas 重进对局生效)
  const themeRow = document.getElementById('theme-row');
  const currentPalette = Theme.paletteKey;
  themeRow?.querySelectorAll<HTMLElement>('.set-tag').forEach((el) => {
    const p = el.dataset.palette as PaletteKey | undefined;
    el.classList.toggle('active', p === currentPalette);
    el.addEventListener('click', () => {
      if (!p) return;
      setPalette(p);
      applyThemeToDOM();
      themeRow.querySelectorAll<HTMLElement>('.set-tag').forEach((e) => e.classList.remove('active'));
      el.classList.add('active');
    });
  });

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
  document.getElementById('btn-settings-back')?.addEventListener('click', () => {
    showOverlay('settings', false);
    if (settingsReturnTo === 'match' && currentLoop) {
      currentLoop.start(); // 恢复暂停的本地对局
    } else if (settingsReturnTo === 'online') {
      onlineMatch?.resumeInput(); // 在线对局: 恢复输入上报
    } else {
      showOverlay('lobby', true);
    }
  });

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
  hudButtons.setEditMode(true);
  lastHud = hudButtons; // 退出编辑器时随 cleanupMatch 释放监听
  gameApp.hud.addChild(hudButtons.container);

  let exited = false;
  const exit = (): void => {
    if (exited) return;
    exited = true;
    document.getElementById('layout-toolbar')!.style.display = 'none';
    cleanupMatch();
    showOverlay('settings', true);
  };
  document.getElementById('btn-layout-save')!.onclick = () => {
    localStorage.setItem('yjh-button-layout', JSON.stringify(hudButtons.getLayout()));
    exit();
  };
  document.getElementById('btn-layout-cancel')!.onclick = exit;
}

/** 移动端进入全屏 (仅触屏设备) */
function enterFullscreen(): void {
  if (!IS_TOUCH) return;
  document.documentElement.requestFullscreen?.().catch(() => { /* iOS 不支持, 忽略 */ });
}

/** 构建选人卡片 (数据来自 HEROES 配置) */
function buildHeroSelect(): void {
  const wrap = document.getElementById('hero-cards');
  if (!wrap || wrap.childElementCount > 0) return;

  for (const hero of Object.values(HEROES) as { id: HeroId; name: string; title: string; avatar: string; counterText: string }[]) {
    const card = document.createElement('div');
    card.className = 'hero-card';

    const img = document.createElement('img');
    img.className = 'hc-avatar';
    img.src = hero.avatar.replace(/^\//, ''); // 相对路径，兼容子路径部署
    img.alt = hero.name;
    img.draggable = false;

    const name = document.createElement('div');
    name.className = 'hc-name';
    name.textContent = hero.name;

    const title = document.createElement('div');
    title.className = 'hc-title';
    title.textContent = hero.title;

    const desc = document.createElement('div');
    desc.className = 'hc-desc';
    desc.textContent = hero.counterText;

    card.append(img, name, title, desc);
    card.addEventListener('click', () => {
      enterFullscreen();
      showOverlay('hero-select', false);
      if (onlineMode) {
        onOnlineHeroPicked(hero.id);
      } else {
        startMatch(hero.id);
      }
    });
    wrap.appendChild(card);
  }
}

/** 显示结算结果 (AI/在线共用) */
function showResultText(text: string, won: boolean, sub: string): void {
  const resultText = document.getElementById('result-text');
  if (resultText) {
    resultText.textContent = text;
    resultText.className = 'result ' + (won ? 'win' : 'lose');
  }
  const resultScore = document.getElementById('result-score');
  if (resultScore) resultScore.textContent = sub;
}

/** 在线模式: 打开在线大厅 (连接服务器 + 应用已保存的名称) */
async function openOnlineLobby(): Promise<void> {
  const nameInput = document.getElementById('ol-name') as HTMLInputElement | null;
  if (nameInput) nameInput.value = playerName;
  if (!netClient) {
    netClient = new NetClient();
    setupNetListeners(netClient);
  }
  try {
    await netClient.connect();
    if (playerName) netClient.setName(playerName);
  } catch {
    netClient?.close();
    netClient = null;
    onlineMode = false;
    showOverlay('online-lobby', false);
    showOverlay('lobby', true);
    toast('无法连接服务器');
  }
}

/** 在线模式: 选人后按上下文执行 (匹配/挑战/建房/加房) */
function onOnlineHeroPicked(heroId: HeroId): void {
  if (!netClient) return;
  const ctx = onlineContext;
  onlineContext = 'match';
  switch (ctx) {
    case 'match':
      netClient.queue(heroId);
      const hint = document.getElementById('mm-hint');
      if (hint) hint.textContent = `已选择：${HEROES[heroId].name}`;
      showOverlay('matchmaking', true);
      break;
    case 'challenge':
      netClient.challenge(challengeTargetId, heroId);
      waitingKind = 'challenge';
      showRoomWaiting('等待对方接受…', '对方接受后自动开始对局');
      break;
    case 'accept-challenge':
      netClient.acceptChallenge(acceptFromId, heroId);
      break; // 服务器立即开局, 等 start
    case 'room-create':
      netClient.createRoom(heroId);
      waitingKind = 'room';
      break; // room-created 到来时显示房间号
    case 'room-join':
      netClient.joinRoom(pendingRoomCode, heroId);
      break; // 服务器立即开局, 等 start
  }
}

/** 渲染在线玩家列表 (房间菜单右侧栏) */
function renderPlayerList(players: PlayerInfo[]): void {
  const listEl = document.getElementById('rm-player-list');
  if (!listEl) return;
  listEl.innerHTML = '';
  const countEl = document.getElementById('ol-count');
  if (countEl) countEl.textContent = `(${players.length})`;
  const stateText: Record<PlayerInfo['state'], string> = { idle: '空闲', queue: '匹配中', room: '房间中', game: '对局中' };
  for (const p of players) {
    const row = document.createElement('div');
    row.className = 'ol-item';

    const name = document.createElement('span');
    name.className = 'ol-name';
    name.textContent = p.name + (p.id === selfId ? ' (我)' : '');

    const state = document.createElement('span');
    state.className = `ol-state s-${p.state}`;
    state.textContent = stateText[p.state];

    row.append(name, state);

    // 空闲玩家可被邀请对战
    if (p.id !== selfId && p.state === 'idle') {
      const btn = document.createElement('button');
      btn.className = 'ov-btn ol-challenge';
      btn.textContent = '邀请';
      btn.addEventListener('click', () => {
        sound.init();
        challengeTargetId = p.id;
        onlineContext = 'challenge';
        const sub = document.getElementById('select-sub');
        if (sub) sub.textContent = `邀请 ${p.name} 对战，选择你的英雄`;
        showOverlay('room-menu', false);
        showOverlay('hero-select', true);
      });
      row.append(btn);
    }
    listEl.appendChild(row);
  }
}

/** 显示等待界面 (房间号或等待文字) */
function showRoomWaiting(title: string, status: string): void {
  const codeEl = document.getElementById('rw-code');
  const statusEl = document.getElementById('rw-status');
  if (codeEl) codeEl.textContent = title;
  if (statusEl) statusEl.textContent = status;
  showOverlay('room-waiting', true);
}

/** 收到挑战弹窗 */
function openChallengeDialog(fromId: string, fromName: string, fromHero: HeroId): void {
  acceptFromId = fromId;
  const text = document.getElementById('cd-text');
  if (text) text.textContent = `${fromName} (${HEROES[fromHero].name}) 邀请你对战，是否应战？`;
  showOverlay('challenge-dialog', true);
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

/** 关闭所有大厅/匹配类遮罩 (开局前统一清理) */
function hideAllOverlays(): void {
  for (const id of ['lobby', 'hero-select', 'matchmaking', 'online-lobby', 'room-menu', 'room-waiting', 'challenge-dialog', 'match-result', 'settings']) {
    showOverlay(id, false);
  }
}

/** 服务器消息分发 */
function setupNetListeners(net: NetClient): void {
  net.on('message', (msg) => {
    switch (msg.type) {
      case 'welcome':
        selfId = msg.selfId;
        renderPlayerList(msg.players);
        break;
      case 'players':
        renderPlayerList(msg.list);
        break;
      case 'challenge':
        openChallengeDialog(msg.fromId, msg.fromName, msg.fromHero);
        break;
      case 'challenge-cancelled':
        showOverlay('challenge-dialog', false);
        toast('对方取消了邀请');
        break;
      case 'challenge-declined':
        toast(`${msg.name} 拒绝了邀请`);
        if (waitingKind === 'challenge') {
          waitingKind = null;
          showOverlay('room-waiting', false);
          showOverlay('room-menu', true);
        }
        break;
      case 'room-created':
        pendingRoomCode = msg.roomId;
        showRoomWaiting(`房间号: ${msg.roomId}`, '等待对手输入房间号加入');
        break;
      case 'error':
        toast(msg.message);
        break;
      case 'start':
        hideAllOverlays();
        waitingKind = null;
        onlineContext = 'match';
        startOnlineMatch(msg.heroBlue, msg.heroRed, msg.yourSide);
        break;
      case 'killed':
        onlineMatch?.handleKill(msg.killerSide, msg.killerName, msg.victimName);
        break;
      case 'effects':
        onlineMatch?.applyEffects(msg.list);
        break;
      case 'snapshot':
        onlineMatch?.applySnapshot(msg.heroes, msg.score);
        break;
      case 'end':
        onlineMatch?.handleEnd(msg.winner);
        break;
    }
  });

  net.on('close', () => {
    // 对局中: 连接断开判负 (结算已由 end 触发时忽略)
    if (onlineMatch) {
      onlineMatch.stop();
      onlineMatch = null;
      cleanupMatch();
      showResultText('失 败', false, '网络连接断开');
      showOverlay('match-result', true);
      return;
    }
    // 非对局状态断线: 统一清理所有在线界面, 回到主大厅
    const anyOnlineVisible = ['matchmaking', 'online-lobby', 'room-menu', 'room-waiting', 'challenge-dialog', 'hero-select']
      .some((id) => !document.getElementById(id)?.classList.contains('hidden'));
    if (anyOnlineVisible) {
      netClient?.close();
      netClient = null;
      onlineMode = false;
      onlineContext = 'match';
      waitingKind = null;
      hideAllOverlays();
      toast('网络连接断开');
      showOverlay('lobby', true);
    }
  });
}

/** 在线模式: 匹配成功开始对局 (渲染服务器快照) */
function startOnlineMatch(heroBlue: HeroId, heroRed: HeroId, yourSide: 'blue' | 'red'): void {
  cleanupMatch();

  // 阵营以服务器下发为准 (双方同英雄时也能正确区分)
  const mySide = yourSide;
  const myHero = mySide === 'blue' ? heroBlue : heroRed;
  const enemyHero = mySide === 'blue' ? heroRed : heroBlue;

  const match = new OnlineMatch(gameApp, input, myHero, enemyHero, mySide, {
    onInput: (inp) => netClient?.sendInput(inp),
    onSettings: () => {
      settingsReturnTo = 'online';
      const backBtn = document.getElementById('btn-settings-back');
      if (backBtn) backBtn.textContent = '返回对局';
      showOverlay('settings', true);
    },
    onExit: () => endOnlineToLobby(),
    onEnd: (won) => {
      onlineMatch = null;
      showResultText(won ? '胜 利' : '失 败', won, '在线对决 · 先击杀 3 次获胜');
      showOverlay('match-result', true);
    },
  });
  onlineMatch = match;
  lastHud = match.hudButtons;
  match.start();
  console.log('[一决钧浩] 在线对局开始', { mine: myHero, enemy: enemyHero, side: mySide });
}

/** 在线模式: 退出到大厅 (清理连接与渲染) */
function endOnlineToLobby(): void {
  onlineMatch?.stop();
  onlineMatch = null;
  netClient?.close();
  netClient = null;
  onlineMode = false;
  onlineContext = 'match';
  waitingKind = null;
  cleanupMatch();
  showOverlay('settings', false);
  showOverlay('match-result', false);
  showOverlay('hero-select', false);
  showOverlay('matchmaking', false);
  showOverlay('online-lobby', false);
  showOverlay('room-menu', false);
  showOverlay('room-waiting', false);
  showOverlay('challenge-dialog', false);
  showOverlay('lobby', true);
}

/** 在线大厅 / 匹配界面交互 */
function setupOnlineUi(): void {
  // 取消匹配 → 回选人
  document.getElementById('btn-mm-cancel')?.addEventListener('click', () => {
    netClient?.cancelQueue();
    showOverlay('matchmaking', false);
    showOverlay('hero-select', true); // 可重新选择英雄
  });

  // 保存名称 (localStorage 持久化, 下次上线自动带出)
  document.getElementById('btn-name-save')?.addEventListener('click', () => {
    const input = document.getElementById('ol-name') as HTMLInputElement | null;
    const name = (input?.value ?? '').trim().slice(0, 12);
    if (!name) {
      toast('名称不能为空');
      return;
    }
    playerName = name;
    localStorage.setItem('yjh-player-name', name);
    netClient?.setName(name);
    toast('名称已保存');
  });

  // 快速匹配 → 选英雄
  document.getElementById('btn-ol-match')?.addEventListener('click', () => {
    sound.init();
    onlineContext = 'match';
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = '在线对决 · 选择你的英雄，先击杀 3 次获胜';
    showOverlay('online-lobby', false);
    showOverlay('hero-select', true);
  });

  // 房间对战 → 打开房间子菜单 (创建/加入)
  document.getElementById('btn-ol-room')?.addEventListener('click', () => {
    sound.init();
    showOverlay('online-lobby', false);
    showOverlay('room-menu', true);
  });

  // 创建房间 → 选英雄
  document.getElementById('btn-rm-create')?.addEventListener('click', () => {
    sound.init();
    onlineContext = 'room-create';
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = '创建房间 · 选择你的英雄';
    showOverlay('room-menu', false);
    showOverlay('hero-select', true);
  });

  // 加入房间 → 校验房间号 → 选英雄
  document.getElementById('btn-rm-join')?.addEventListener('click', () => {
    sound.init();
    const input = document.getElementById('rm-room-input') as HTMLInputElement | null;
    const code = (input?.value ?? '').trim();
    if (!/^\d{4}$/.test(code)) {
      toast('请输入 4 位数字房间号');
      return;
    }
    pendingRoomCode = code;
    onlineContext = 'room-join';
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = `加入房间 ${code} · 选择你的英雄`;
    showOverlay('room-menu', false);
    showOverlay('hero-select', true);
  });

  // 返回在线大厅 (房间子菜单)
  document.getElementById('btn-rm-back')?.addEventListener('click', () => {
    showOverlay('room-menu', false);
    showOverlay('online-lobby', true);
  });

  // 返回大厅 (断线重连)
  document.getElementById('btn-ol-back')?.addEventListener('click', () => {
    endOnlineToLobby();
  });

  // 等待界面取消 (挑战/房间) → 回房间菜单
  document.getElementById('btn-rw-cancel')?.addEventListener('click', () => {
    if (waitingKind === 'challenge' && challengeTargetId) {
      netClient?.cancelChallenge(challengeTargetId);
    } else {
      netClient?.cancelRoom();
    }
    waitingKind = null;
    showOverlay('room-waiting', false);
    showOverlay('room-menu', true);
  });

  // 挑战弹窗: 接受 → 选英雄; 拒绝 → 通知对方
  document.getElementById('btn-cd-accept')?.addEventListener('click', () => {
    sound.init();
    // 关闭弹窗与背后可能存在的界面 (房间菜单/在线大厅), 避免挡住选人界面
    showOverlay('challenge-dialog', false);
    showOverlay('room-menu', false);
    showOverlay('online-lobby', false);
    onlineContext = 'accept-challenge';
    const sub = document.getElementById('select-sub');
    if (sub) sub.textContent = '接受邀请 · 选择你的英雄';
    showOverlay('hero-select', true);
  });
  document.getElementById('btn-cd-decline')?.addEventListener('click', () => {
    showOverlay('challenge-dialog', false);
    netClient?.declineChallenge(acceptFromId);
  });
}

async function main() {
  // 注入主题 CSS 变量 (必须在任何 DOM UI 渲染前)
  applyThemeToDOM();

  const canvas = document.getElementById('game') as HTMLCanvasElement;
  if (!canvas) throw new Error('canvas not found');

  // 0. 全局水印: 版本/浏览器/系统 (贯穿所有界面)
  initWatermark();

  // 0. 加载页强制全屏按钮: 点击立即全屏 (加载过程中可用)
  const fsBtn = document.getElementById('btn-fullscreen') as HTMLButtonElement | null;
  const enterFs = (): void => {
    document.documentElement.requestFullscreen?.().catch(() => { /* iOS 不支持, 忽略 */ });
    if (fsBtn) {
      fsBtn.textContent = '已全屏';
      fsBtn.disabled = true;
    }
  };
  fsBtn?.addEventListener('click', enterFs);
  if (document.fullscreenElement) enterFs(); // 已在全屏则直接置为已全屏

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
  document.getElementById('loading')?.classList.add('hidden');

  // 2. 输入 (全局唯一，避免重复绑定 touch)
  input = new InputManager(gameApp.hud);
  input.bindTouch(canvas);

  // 3. 选人界面 (从大厅"AI 对决"进入后显示)
  buildHeroSelect();
  setupLobby();
  setupSettings();
  setupOnlineUi();

  // 4. 再来一局 / 返回大厅 (每一层界面都有退出路径)
  document.getElementById('btn-rematch')?.addEventListener('click', () => {
    enterFullscreen();
    showOverlay('match-result', false);
    if (onlineMode) {
      // 在线模式: 对局结束后服务器已关闭 WS, 需重新连接
      onlineContext = 'match';
      const sub = document.getElementById('select-sub');
      if (sub) sub.textContent = '在线对决 · 选择你的英雄，先击杀 3 次获胜';
      if (!netClient) {
        netClient = new NetClient();
        setupNetListeners(netClient);
      }
      netClient.connect().then(() => {
        if (playerName) netClient?.setName(playerName);
      }).catch(() => {
        toast('无法连接服务器');
        endOnlineToLobby();
      });
      showOverlay('hero-select', true);
    } else {
      showOverlay('hero-select', true);
    }
  });
  document.getElementById('btn-result-home')?.addEventListener('click', () => {
    if (onlineMode) {
      endOnlineToLobby();
    } else {
      showOverlay('match-result', false);
      onlineMode = false;
      showOverlay('lobby', true);
    }
  });
  document.getElementById('btn-select-back')?.addEventListener('click', () => {
    showOverlay('hero-select', false);
    if (onlineMode) {
      endOnlineToLobby();
    } else {
      onlineMode = false;
      showOverlay('lobby', true);
    }
  });

  // 5. 片头动画 → 进入大厅
  playIntro();
}

/** 清理上一局的所有渲染对象与循环 */
function cleanupMatch(): void {
  currentLoop?.stop();
  currentLoop = null;
  lastHud?.destroy(); // 移除 resize 监听，避免跨对局累积
  lastHud = null;
  gameApp.world.removeChildren().forEach((c) => c.destroy({ children: true }));
  gameApp.hud.removeChildren().forEach((c) => c.destroy({ children: true }));
}

function startMatch(playerHeroId: HeroId) {
  cleanupMatch();

  // 全局安全区: 所有 HUD 元素 (血条/比分/按钮) 向屏幕中心内移，避开刘海屏/圆角
  const safe = Number(localStorage.getItem('yjh-safe-offset')) || 0;

  // 2. 地图
  const mapDef = createStandardMap();
  const mapRenderer = new MapRenderer(mapDef, gameApp.quality);
  gameApp.world.addChild(mapRenderer.container);

  // 3. 摄像机 (大型竞技场: 视野更开阔，手机横屏约 1150 世界宽)
  const camera = new Camera(gameApp.screen, mapDef.width, mapDef.height);
  camera.zoom = Math.min(1, gameApp.screen.width / 1150);

  // 4. 英雄 — 玩家(蓝方) + 敌方AI(红方)，未选中的英雄给 AI
  const enemyHeroId: HeroId = playerHeroId === 'wuxiaojun' ? 'zhangxuanhao' : 'wuxiaojun';
  const playerHero = new Hero(HEROES[playerHeroId], 'blue', mapDef.blueSpawn);
  const enemyHero = new Hero(HEROES[enemyHeroId], 'red', mapDef.redSpawn);

  // 入场动画: 英雄从场外冲刺进场 (入场期间战斗冻结)
  const INTRO_RUN = 1.0;     // 冲刺时长 (秒)
  const INTRO_COUNT = 1.2;   // 倒计时起始时刻
  const INTRO_END = 3.1;     // 入场总时长 (秒)
  const enterBlue = { x: mapDef.blueSpawn.x - 300, y: mapDef.blueSpawn.y };
  const enterRed = { x: mapDef.redSpawn.x + 300, y: mapDef.redSpawn.y };
  playerHero.pos.x = enterBlue.x; playerHero.pos.y = enterBlue.y;
  playerHero.prevPos.x = enterBlue.x; playerHero.prevPos.y = enterBlue.y;
  enemyHero.pos.x = enterRed.x; enemyHero.pos.y = enterRed.y;
  enemyHero.prevPos.x = enterRed.x; enemyHero.prevPos.y = enterRed.y;

  // 设置普攻目标 (互相)
  playerHero.attackTarget = {
    pos: enemyHero.pos,
    takeDamage: (dmg) => enemyHero.takeDamage(dmg),
  };
  enemyHero.attackTarget = {
    pos: playerHero.pos,
    takeDamage: (dmg) => playerHero.takeDamage(dmg),
  };

  // 5. 渲染
  const playerRenderer = new HeroRenderer(playerHero);
  playerRenderer.container.zIndex = 100;
  gameApp.world.addChild(playerRenderer.container);

  const enemyRenderer = new HeroRenderer(enemyHero);
  enemyRenderer.container.zIndex = 99;
  gameApp.world.addChild(enemyRenderer.container);

  // 技能特效层
  const effectRenderer = new EffectRenderer(gameApp.quality);
  gameApp.world.addChild(effectRenderer.container);

  camera.snapTo(mapDef.blueSpawn);

  // 6. 技能系统接入 + 打击感反馈 (手感大于天: 飘字/白闪/震动/顿帧/音效一体)
  // 伤害飘字 (世界层, 随摄像机): 上飘 + 淡入淡出
  const popups: { text: Text; vy: number; timer: number }[] = [];
  let hitStop = 0; // 命中顿帧剩余时间 (打击感: 短暂冻结模拟推进)
  const spawnDamagePopup = (x: number, y: number, dmg: number, color: number, big: boolean): void => {
    const t = new Text({
      text: `-${dmg}`,
      style: {
        fontFamily: 'monospace',
        fontSize: big ? 22 : 16,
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
  };

  const onDamaged = (hero: Hero, renderer: HeroRenderer, dmg: number): void => {
    SkillExecutor.onTakeDamage(hero);
    SkillExecutor.markPassiveDirty(hero);
    if (dmg <= 0) return;
    const big = dmg >= 70; // 技能/强化普攻: 更重的反馈
    spawnDamagePopup(hero.pos.x, hero.pos.y, dmg, hero.team === 'blue' ? Theme.color.danger.pixi : Theme.color.score.pixi, big);
    renderer.flash(); // 受击白闪
    sound.play('hit'); // 重低音受击
    camera.shake(big ? 6 : 3, big ? 0.14 : 0.1); // 镜头震动
    hitStop = Math.max(hitStop, big ? 0.06 : 0.035); // 命中顿帧
  };
  playerHero.onDamaged = (dmg) => onDamaged(playerHero, playerRenderer, dmg);
  enemyHero.onDamaged = (dmg) => onDamaged(enemyHero, enemyRenderer, dmg);
  playerHero.onAttack = () => sound.play('attack');
  enemyHero.onAttack = () => sound.play('attack');

  // 技能上下文 (target = 对方英雄)
  const playerCtx = {
    caster: playerHero,
    target: enemyHero,
    emitEffect: (e: Parameters<EffectRenderer['emit']>[0]) => effectRenderer.emit(e),
  };
  const enemyCtx = {
    caster: enemyHero,
    target: playerHero,
    emitEffect: (e: Parameters<EffectRenderer['emit']>[0]) => effectRenderer.emit(e),
  };

  // 敌方 AI 对手
  const enemyAI = new SimpleAI(enemyHero, playerHero);

  // 7. HUD — 移动端优先
  // 顶部双方英雄状态栏
  const playerStatus = createHeroStatus(playerHero);
  const enemyStatus = createHeroStatus(enemyHero);
  gameApp.hud.addChild(playerStatus.container);
  gameApp.hud.addChild(enemyStatus.container);

  // 顶部中间比分 (先杀 3 次获胜)
  const scoreText = new Text({
    text: '0 : 0',
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 20, fill: 0xffffff, fontWeight: 'bold' },
  });
  scoreText.anchor.set(0.5);
  scoreText.x = gameApp.screen.width / 2;
  scoreText.y = 16;
  gameApp.hud.addChild(scoreText);

  // 入场动画 UI: 对阵横幅 + 倒计时 (动画结束后销毁)
  const vsText = new Text({
    text: `${playerHero.def.name}  VS  ${enemyHero.def.name}`,
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 34, fill: 0xffffff, fontWeight: 'bold' },
  });
  vsText.anchor.set(0.5);
  vsText.x = gameApp.screen.width / 2;
  vsText.y = gameApp.screen.height / 2 - 30;
  vsText.zIndex = 500;
  vsText.alpha = 0;
  gameApp.hud.addChild(vsText);

  const countText = new Text({
    text: '',
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 96, fill: Theme.color.score.pixi, fontWeight: 'bold' },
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

  // 游戏内设置: 暂停对局打开设置面板 (返回时恢复)
  hudButtons.onSettings = () => {
    settingsReturnTo = 'match';
    const backBtn = document.getElementById('btn-settings-back');
    if (backBtn) backBtn.textContent = '返回对局';
    currentLoop?.stop();
    showOverlay('settings', true);
  };
  // 游戏内退出: 结束对局回大厅
  hudButtons.onExit = () => {
    showOverlay('settings', false);
    showOverlay('match-result', false);
    showOverlay('hero-select', false);
    cleanupMatch();
    showOverlay('lobby', true);
  };

  // 操作提示
  let hint: Container | null = null;
  let hintElapsed = false;
  let hintTimer = 0;
  const tipText = new Text({
    text: '左手摇杆移动 · 右手按钮技能',
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 15, fill: 0xffffff },
  });
  tipText.anchor.set(0.5);
  const tipBg = new Graphics();
  tipBg.roundRect(0, 0, tipText.width + 32, 36, 18).fill({ color: 0x000000, alpha: 0.55 });
  tipText.x = tipBg.width / 2;
  tipText.y = 18;
  hint = new Container();
  hint.addChild(tipBg, tipText);
  hint.pivot.set(tipBg.width / 2, 18);
  hint.x = gameApp.screen.width / 2;
  hint.y = gameApp.screen.height / 2 - 50;
  gameApp.hud.addChild(hint);

  // 8. 对局流程
  const match = new Match(3); // 先杀 3 次获胜

  // 击杀提示 (浮动文本，2 秒后淡出)
  const toasts: { text: Text; timer: number }[] = [];
  const spawnKillToast = (msg: string, color: number): void => {
    const t = new Text({
      text: msg,
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 18, fill: color, fontWeight: 'bold' },
    });
    t.anchor.set(0.5);
    t.x = gameApp.screen.width / 2;
    t.y = 64 + safe;
    t.alpha = 0;
    gameApp.hud.addChild(t);
    toasts.push({ text: t, timer: 0 });
  };

  // 9. 游戏循环
  let prevUltHeld = false;
  let introTimer = 0;
  let introElapsed = false;
  let lastCd = 0;          // 入场倒计时当前数字 (音效用)
  let introGoPlayed = false;

  const loop = new FixedTimestepLoop(
    {
      tick: (dt) => {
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
          playerHero.pos.x = enterBlue.x + (mapDef.blueSpawn.x - enterBlue.x) * e;
          playerHero.pos.y = enterBlue.y + (mapDef.blueSpawn.y - enterBlue.y) * e;
          playerHero.prevPos.x = playerHero.pos.x;
          playerHero.prevPos.y = playerHero.pos.y;
          enemyHero.pos.x = enterRed.x + (mapDef.redSpawn.x - enterRed.x) * e;
          enemyHero.pos.y = enterRed.y + (mapDef.redSpawn.y - enterRed.y) * e;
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
          prevUltHeld = false;
          input.clearTriggers();
          return;
        }
        if (!introGoPlayed) {
          introGoPlayed = true;
          sound.play('go');
        }

        const polled = input.poll();
        Object.assign(inputState, polled);

        // 玩家技能释放
        if (inputState.skill1) { SkillExecutor.cast(0, playerCtx); sound.play('skill'); }
        if (inputState.skill2) { SkillExecutor.cast(1, playerCtx); sound.play('skill'); }

        // 大招: 方向型=按住瞄准松开释放; 治疗型=按下即释放
        const ultDef = playerHero.def.skills[2];
        if (ultDef?.directional) {
          playerHero.aimingUlt = inputState.skillUlt;
          if (prevUltHeld && !inputState.skillUlt) {
            SkillExecutor.cast(2, playerCtx, input.ultDirection ?? undefined);
            input.ultDirection = null;
            sound.play('skill');
          }
          prevUltHeld = inputState.skillUlt;
        } else if (inputState.skillUlt) {
          SkillExecutor.cast(2, playerCtx);
          sound.play('skill');
        }

        // 玩家英雄 tick
        playerHero.tick(dt, inputState);

        // 敌方 AI
        const aiInput = enemyAI.getInput(dt);
        if (aiInput.skill1) { SkillExecutor.cast(0, enemyCtx); sound.play('skill'); }
        if (aiInput.skill2) { SkillExecutor.cast(1, enemyCtx); sound.play('skill'); }
        if (aiInput.skillUlt) { SkillExecutor.cast(2, enemyCtx); sound.play('skill'); }
        enemyHero.tick(dt, aiInput);

        // 技能系统被动/持续效果
        SkillExecutor.tickPassives(playerHero, dt);
        SkillExecutor.tickPassives(enemyHero, dt);

        // 边界限制
        for (const hero of [playerHero, enemyHero]) {
          hero.pos.x = Math.max(20, Math.min(mapDef.width - 20, hero.pos.x));
          hero.pos.y = Math.max(20, Math.min(mapDef.height - 20, hero.pos.y));
        }

        // 死亡复活
        if (playerHero.state === 'dead' && playerHero.respawnTimer <= 0) {
          playerHero.respawn(mapDef.blueSpawn);
        }
        if (enemyHero.state === 'dead' && enemyHero.respawnTimer <= 0) {
          enemyHero.respawn(mapDef.redSpawn);
        }

        // 对局流程: 击杀检测 + 胜负判定
        if (!match.winner) {
          match.tick(playerHero, enemyHero, (e) => {
            sound.play('kill');
            if (e.killer === 'player') {
              spawnKillToast(`击杀了 ${e.victim.def.name}！`, Theme.color.score.pixi);
            } else {
              spawnKillToast(`你被 ${e.killerHero.def.name} 击败了`, Theme.color.danger.pixi);
            }
            scoreText.text = `${match.playerKills} : ${match.enemyKills}`;
          });
          // 出现胜者 → 停循环 + 弹出结算界面
          if (match.winner) showResult();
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

      // 插值位置
      const px = playerHero.prevPos.x + (playerHero.pos.x - playerHero.prevPos.x) * alpha;
      const py = playerHero.prevPos.y + (playerHero.pos.y - playerHero.prevPos.y) * alpha;
      const ex = enemyHero.prevPos.x + (enemyHero.pos.x - enemyHero.prevPos.x) * alpha;
      const ey = enemyHero.prevPos.y + (enemyHero.pos.y - enemyHero.prevPos.y) * alpha;

      playerRenderer.update({ x: px, y: py });
      enemyRenderer.update({ x: ex, y: ey });

      // 技能特效更新
      effectRenderer.update(1 / 60);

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

      // 击杀提示动画: 淡入 → 停留 → 淡出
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

      // 伤害飘字: 上飘 + 淡入淡出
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

      // 手机操作按钮冷却更新
      hudButtons.update();

      // 操作提示淡出
      if (hint && !hintElapsed) {
        hintTimer += 1 / 60;
        if (hintTimer > 5) {
          hint.alpha = Math.max(0, 1 - (hintTimer - 5));
          if (hintTimer >= 6) {
            hint.destroy();
            hintElapsed = true;
          }
        }
      }

      // 摄像机跟随玩家
      camera.follow({ x: px, y: py });
      camera.update(gameApp.screen);
      camera.applyToWorld(gameApp.world);
    },
  );

  // 10. 胜负结算: 出现胜者后停止循环并弹出结算界面
  const showResult = (): void => {
    currentLoop?.stop();
    const won = match.winner === 'player';
    const resultText = document.getElementById('result-text');
    if (resultText) {
      resultText.textContent = won ? '胜 利' : '失 败';
      resultText.className = 'result ' + (won ? 'win' : 'lose');
    }
    const resultScore = document.getElementById('result-score');
    if (resultScore) {
      resultScore.textContent = `${match.playerKills} : ${match.enemyKills}  先击杀 ${match.killToWin} 次获胜`;
    }
    showOverlay('match-result', true);
  };

  currentLoop = loop;
  loop.start();
  console.log('[一决钧浩] 对局开始', { player: playerHero.def.name, enemy: enemyHero.def.name });
}

main().catch((err) => {
  console.error('启动失败:', err);
  const loading = document.getElementById('loading');
  if (loading) loading.textContent = '启动失败，请刷新重试';
});
