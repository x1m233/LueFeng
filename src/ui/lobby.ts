// AI-1 独占 (ADR-0006): 游戏大厅 (AI 对决/真人在线) + 在线面板 + 主题弹窗入口 + 旧版面板锚定
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { NetMatch } from '@net/NetMatch';
import { getSelectedMapId } from '@ui/mapSelect';
import { CURRENT_VERSION } from '@config/changelog';
import { sound } from '@engine/SoundManager';
import { HEROES, isFreeHero } from '@config/heroes';
import type { HeroId } from '@core/types';
import type { AIDifficulty } from '@core/AIState';
import type { MapId } from '@core/MapDef';
import { resumeLobbyBgm } from './bgm';
import { playFinisher, showResult2v2, currentMatchCamera, currentTeamHeroes } from './result';
import { buildThemePicker, refreshThemeSelection, refreshAccountUi } from './settings';
import { loadAssets, isHeroUnlocked, heroUnlockCost, buyHero } from './assets';
import { setSavedNickname, getToken } from '@ui/account';
import { clearPendingTraining } from './training';
import {
  toast, enterFullscreen, currentLoop, startMatch, startMatch2v2,
} from '../main';

/** 地图显示名 (v0.82.0: 修正 epoch 在顶部状态栏显示成「标准竞技场」的 bug) */
const MAP_NAMES: Record<MapId, string> = { standard: '标准竞技场', ring: '环形竞技场', epoch: '时光裂隙', canyon: '断崖峡谷' };

/** 设置界面返回目标: 大厅 / 本地对局 */
export let settingsReturnTo: 'lobby' | 'match' = 'lobby';
export function setSettingsReturnTo(v: 'lobby' | 'match'): void { settingsReturnTo = v; }

/** 当前在线会话 (服务器连接; 大厅/对局共用) */
export let currentNetMatch: NetMatch | null = null;
export function setCurrentNetMatch(v: NetMatch | null): void { currentNetMatch = v; }

/** 在线模式待执行动作: 快速匹配 (选人流程透传) */
export let onlineAction: 'queue' | null = null;
export function setOnlineAction(v: 'queue' | null): void { onlineAction = v; }

/** 在线人数模式 (2v2): 默认 1v1, 只影响入口与对局内 HUD 分支 (工单 2V2 前端 UI) */
export let onlineSize: '1v1' | '2v2' = '1v1';

/** 当前大厅模式 (solo=AI 对决 / multi=真人在线) — v0.68 联机大厅并入首页 */
export let lobbyMode: 'solo' | 'multi' = 'solo';

/** 在线匹配中标志: PLAY 大按钮切换为「取消匹配」, 由 queue 生命周期控制 (v0.68) */
export let onlineMatching = false;
export function setOnlineMatching(v: boolean): void { onlineMatching = v; }

/** 我方槽位 (0=蓝方 1=红方; 服务器 RoomJoined 下发) */
export let onlineMyIndex = 0;
export function setOnlineMyIndex(v: number): void { onlineMyIndex = v; }

/** 本机玩家名 (localStorage 持久化) */
let playerName = localStorage.getItem('yjh-player-name') ?? '';

/** AI 难度 localStorage key (v0.60.0) */
const AI_DIFF_KEY = 'yjh-ai-difficulty';

/** 对局类型 (v1.3): casual=匹配(纯休闲,不计统计/段位) / ranked=排位(计统计+段位ELO) — 仅 AI 对决 */
export type LobbyKind = 'casual' | 'ranked';
export let lobbyKind: LobbyKind = 'casual';
const KIND_KEY = 'yjh-ai-kind';

let oldPanelObserver: ResizeObserver | null = null;

/** 顶部固定状态栏 (v0.68; 个人主页 20260814): 右侧内容随 大厅/主页/设置 切换 (ID/主题/改名 ⇄ 更新日志) */
function updateTopbar(active: 'lobby' | 'settings' | 'profile' | 'friends' | 'shop'): void {
  const user = document.getElementById('topbar-user');
  const changelog = document.getElementById('btn-changelog');
  if (user) user.style.display = active === 'settings' ? 'none' : '';
  if (changelog) changelog.style.display = active === 'settings' ? '' : 'none';
}

/** 显示/隐藏 DOM 遮罩层 (大厅显示时刷新玩家 ID/版本/地图; 顶部状态栏仅大厅/设置/弹窗显示, 选人/地图等界面隐藏) */
export function showOverlay(id: string, visible: boolean): void {
  document.getElementById(id)?.classList.toggle('hidden', !visible);
  // 页面型互斥 (1.2.5-fix): profile/data/friends 等页面互相切换不留残留叠加
  // 上一版只收 profile, 漏了 data/friends → 从好友切到个人数据等会叠在旧页面上
  const PAGE_OVERLAYS = ['lobby', 'settings', 'profile', 'friends', 'shop'];
  if (visible && PAGE_OVERLAYS.includes(id)) {
    for (const p of PAGE_OVERLAYS) if (p !== id) document.getElementById(p)?.classList.add('hidden');
  } else if (visible && id !== 'rename-dialog' && id !== 'theme-picker' && id !== 'account-dialog') {
    // 显示非页面型(选人/地图/结算等)且非弹窗 → 收掉全部页面, 防残留
    for (const p of PAGE_OVERLAYS) document.getElementById(p)?.classList.add('hidden');
  }
  const topbar = document.getElementById('topbar');
  if (topbar) {
    if (id === 'lobby' || id === 'settings' || id === 'profile' || id === 'friends' || id === 'shop') {
      topbar.classList.toggle('hidden', !visible);
    } else if (id === 'account-dialog') {
      // 全屏着陆页 (v1.2.17): 不干预 topbar — 首屏本就隐藏, 从个人中心打开时 auth-gate 更高层覆盖
    } else if (id === 'theme-picker' || id === 'rename-dialog') {
      if (visible) topbar.classList.remove('hidden'); // 弹窗打开: 固定状态栏保留; 关闭: 不动 (底下仍是大厅/设置)
    } else if (visible) {
      topbar.classList.add('hidden'); // 选人/地图等界面有自己的顶部栏
    }
  }
  // 共享大厅背景 20260814: 移出 #lobby 后由 showOverlay 联动 — 大厅/个人主页/好友 任一可见即显示
  const bg = document.getElementById('bg-shared');
  if (bg) {
    const lobbyOn = !document.getElementById('lobby')?.classList.contains('hidden');
    const profileOn = !document.getElementById('profile')?.classList.contains('hidden');
    const friendsOn = !document.getElementById('friends')?.classList.contains('hidden');
    const shopOn = !document.getElementById('shop')?.classList.contains('hidden');
    const settingsOn = !document.getElementById('settings')?.classList.contains('hidden');
    bg.classList.toggle('hidden', !lobbyOn && !profileOn && !friendsOn && !shopOn && !settingsOn);
  }
  if (id === 'lobby' && visible) {
    refreshLobby();
    setNavTab('lobby');
    resumeLobbyBgm(); // v0.68.4: 回到大厅重新播放开场音乐 (start 幂等, 已在播不重复)
  }
}

/** 顶部导航标签激活态: 游戏/个人主页/个人数据/设置 四标签联动 (v0.54.3; 个人主页 20260814; 个人数据 v5) */
export function setNavTab(active: 'lobby' | 'settings' | 'profile' | 'friends' | 'shop'): void {
  document.querySelectorAll<HTMLElement>('.nav-tab').forEach((el) => {
    el.classList.toggle('on', el.dataset.tab === active);
  });
  updateTopbar(active); // 顶部固定状态栏右侧内容跟随界面
}

/** 商城页 (v1.3.35 → v1.3.41 重构): 左侧二级菜单(英雄/皮肤/道具) + 右侧余额与英雄卡网格, 与个人中心同构 */
type ShopTab = 'hero' | 'skin' | 'item';
let shopTab: ShopTab = 'hero';
const SHOP_ROLE_NAME: Record<string, string> = { burst: '爆发', sustain: '持续', marksman: '射手', assassin: '刺客', illusion: '魅惑' };
const SHOP_TAB_META: Record<Exclude<ShopTab, 'hero'>, { icon: string; title: string; desc: string }> = {
  skin: { icon: '◇', title: '英雄皮肤', desc: '外观上架中，敬请期待' },
  item: { icon: '▦', title: '道具背包', desc: '道具上架中，敬请期待' },
};
function renderShopPage(): void {
  const page = document.getElementById('shop-page');
  if (!page) return;
  // 侧栏激活态立即同步 (异步拉取资产前)
  document.querySelectorAll<HTMLElement>('#shop [data-shoptab]').forEach((el) => {
    el.classList.toggle('on', el.dataset.shoptab === shopTab);
  });
  void (async () => {
    const assets = await loadAssets(true);
    const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
    const heroList = Object.values(HEROES);
    // 余额/解锁统计 (未登录: 余额显示 --, 已解锁只计免费英雄)
    const ownedCount = heroList.filter((h) => isFreeHero(h.id as HeroId) || (assets ? isHeroUnlocked(h.id as HeroId, assets) : false)).length;
    const setTxt = (id: string, v: string): void => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setTxt('shop-gold', assets ? String(assets.gold) : '--');
    setTxt('shop-diamond', assets ? String(assets.diamond) : '--');
    setTxt('shop-owned', `${ownedCount} / ${heroList.length}`);

    if (shopTab !== 'hero') {
      const meta = SHOP_TAB_META[shopTab];
      page.innerHTML = `
        <div class="shop-empty">
          <div class="shop-empty-ic">${meta.icon}</div>
          <div class="shop-empty-title">${meta.title}</div>
          <div class="shop-empty-desc">${meta.desc}</div>
          <div class="shop-empty-sub">当前版本可先在「英雄」中解锁新英雄</div>
        </div>`;
      return;
    }

    const cardHtml = heroList.map((h) => {
      const hid = h.id as HeroId;
      const free = isFreeHero(hid);
      // 未登录 (assets=null) 时付费英雄按「未解锁」展示价格, 点击提示先登录 (免费英雄恒解锁)
      const owned = free || (assets ? isHeroUnlocked(hid, assets) : false);
      const cost = free ? 0 : heroUnlockCost(hid);
      const hex = '#' + h.color.toString(16).padStart(6, '0');
      const avatar = h.avatar.startsWith('/') ? h.avatar : '/' + h.avatar;
      const role = SHOP_ROLE_NAME[h.role] ?? h.role;
      const skills = h.skills.slice(0, 3).map((s) => `<span class="shop-skill">${esc(s.name)}</span>`).join('');
      const priceHtml = free
        ? '<span class="shop-price is-free">免费解锁</span>'
        : owned
          ? '<span class="shop-price is-owned">已拥有</span>'
          : `<span class="shop-price is-locked"><i class="lf-ic lf-ic-coin"></i><b>${cost.toLocaleString()}</b></span>`;
      return `
      <article class="shop-card ${free ? 'is-free' : owned ? 'is-owned' : 'is-locked'}" style="--hero-c:${hex}">
        <div class="shop-art">
          <img src="${esc(avatar)}" alt="${esc(h.name)}" draggable="false">
          <span class="shop-role">${esc(role)}</span>
        </div>
        <div class="shop-info">
          <div class="shop-name-row">
            <span class="shop-name">${esc(h.name)}</span>
            <span class="shop-title-tag">${esc(h.title)}</span>
          </div>
          <div class="shop-desc">${esc(h.counterText)}</div>
          <div class="shop-skills">${skills}</div>
          <div class="shop-foot">
            ${priceHtml}
            <button class="shop-buy ${owned ? 'is-owned' : ''}" data-hero="${hid}" ${owned ? 'disabled' : ''}>${owned ? '已解锁' : '购买'}</button>
          </div>
        </div>
      </article>`;
    }).join('');
    page.innerHTML = `<div class="shop-grid">${cardHtml}</div>`;
    page.querySelectorAll<HTMLButtonElement>('.shop-buy[data-hero]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.hero as HeroId;
        if (!getToken()) { toast('请先登录后购买'); return; }
        btn.disabled = true;
        const res = await buyHero(id);
        if (res === 'ok') toast('购买成功');
        else if (res === 'insufficient') toast('金币不足');
        else if (res === 'already') toast('已拥有');
        else toast('购买失败');
        renderShopPage();
      });
    });
  })();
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
    // v0.99.0: 心跳自 welcome 起全程保活, 不再在恢复时停止 (此前停止后大厅挂机无保活)
  } else {
    showOverlay('lobby', true);
  }
}

/** 刷新大厅动态信息: 玩家在线 ID / 版本 / 当前地图 (v0.54.0) */
function refreshLobby(): void {
  // v1.0.0 账号: 昵称源优先 auth_ok.nickname (全局持久昵称), 回落本机玩家名
  const name = currentNetMatch?.accountNickname || playerName || '新玩家';
  const nameEl = document.getElementById('lb-player-name');
  if (nameEl) nameEl.textContent = name;
  const topName = document.getElementById('topbar-name');
  if (topName) topName.textContent = name;
  const verEl = document.getElementById('lb-ver');
  if (verEl) verEl.textContent = `v${CURRENT_VERSION}`;
  const mapEl = document.getElementById('lb-map');
  if (mapEl) mapEl.textContent = MAP_NAMES[getSelectedMapId()] ?? '标准竞技场';
}

/** 读取 AI 难度 (大厅选择, localStorage 持久化; 缺省 normal) */
export function readAIDifficulty(): AIDifficulty {
  const v = localStorage.getItem(AI_DIFF_KEY);
  return v === 'rookie' || v === 'normal' || v === 'hard' ? v : 'normal';
}

/** 大厅 PLAY 下方提示行 (1.4.0-beta 混搭版 UI) */
export function updatePlayHint(): void {
  const el = document.getElementById('play-hint');
  if (!el) return;
  if (lobbyMode === 'multi') {
    el.textContent = onlineMatching
      ? '匹配中 · 匹配成功后将自动进入对局'
      : `真人在线 · ${onlineSize} · 排位计分（计入战绩与段位）`;
  } else if (lobbyKind === 'ranked') {
    el.textContent = '排位 · 计入 ELO 与 30 天赛季';
  } else {
    el.textContent = '匹配 · 不计段位与战绩';
  }
}

/** 统一 PLAY 大按钮文案 (v0.68.8 / 1.4.0-beta 双行 CTA): solo=开始对局 / multi 匹配中=取消匹配 / multi 空闲=开始匹配(2v2) */
export function updatePlayBtn(): void {
  const playBtn = document.getElementById('btn-play');
  if (!playBtn) return;
  let main = '开始对局';
  let side = '进入选人 →';
  if (lobbyMode === 'solo') {
    main = lobbyKind === 'ranked' ? '开始排位' : '开始对局';
    side = lobbyKind === 'ranked' ? '1v1 · 进入选人 →' : '进入选人 →';
  } else if (onlineMatching) {
    main = '取消匹配'; // 匹配中 PLAY 即取消按钮 (无独立取消钮, 面板只显示状态)
    side = '匹配中 · 点击取消';
  } else {
    main = onlineSize === '2v2' ? '开始匹配 · 2v2' : '开始匹配 · 1v1';
    side = `${onlineSize} 快速匹配 →`;
  }
  playBtn.innerHTML = `<span class="cta-main">${main}</span><span class="cta-side">${side}</span>`;
  updatePlayHint();
}

/** 设置大厅模式 (v0.68): 模式卡选中态 / PLAY 文案 / AI 难度显隐 / 在线子面板显隐 统一联动 */
export function setLobbyMode(m: 'solo' | 'multi'): void {
  lobbyMode = m;
  document.querySelectorAll<HTMLElement>('.lb-mode[data-mode]').forEach((el) => {
    el.classList.toggle('selected', el.dataset.mode === m);
  });
  const subEl = document.getElementById('lb-mode-sub');
  const diffEl = document.getElementById('lb-diff');
  const kindEl = document.getElementById('lb-kind');
  const onlinePanel = document.getElementById('lb-online');
  updatePlayBtn();
  if (subEl) subEl.textContent = m === 'solo' ? 'AI 对决 · 先击杀 3 次获胜' : '真人在线 · 快速匹配 1v1 / 2v2';
  // v1.3 对局类型(匹配/排位)仅 AI 对决显示; 排位时隐藏 AI 难度(随段位自动)
  kindEl?.classList.toggle('hidden', m !== 'solo');
  const ranked = lobbyKind === 'ranked';
  diffEl?.classList.toggle('hidden', m !== 'solo' || ranked);
  onlinePanel?.classList.toggle('hidden', m !== 'multi'); // 在线子面板仅在真人在线模式显示
  updatePlayHint();
  // 匹配中切回单人 → 取消匹配 (防止匹配队列悬挂)
  if (m === 'solo' && onlineMatching) {
    currentNetMatch?.cancelQueue();
    onlineMatching = false;
    hideOnlinePanels();
    setOnlineStatus(currentNetMatch ? '已连接 · 可快速匹配' : '未连接');
    updatePlayBtn();
  }
}

/** 切换 AI 决斗的对局类型 (v1.3): casual=匹配(纯休闲) / ranked=排位(计统计+段位ELO); 排位隐藏难度 */
export function setLobbyKind(k: LobbyKind): void {
  lobbyKind = k;
  localStorage.setItem(KIND_KEY, k);
  document.querySelectorAll<HTMLElement>('.lb-diff-btn[data-kind]').forEach((el) => el.classList.toggle('selected', el.dataset.kind === k));
  const diffEl = document.getElementById('lb-diff');
  diffEl?.classList.toggle('hidden', k === 'ranked'); // 排位难度随段位, 隐藏自选
  updatePlayBtn();
}

/** 读取当前对局类型 (v1.3), 供 solo 结算上报使用 */
export function readLobbyKind(): LobbyKind {
  return lobbyKind;
}

/** 游戏大厅: 原创硬边竞技风格 — AI 对决 / 真人在线 + PLAY 按钮 + 设置 (v0.54.0, v0.68 联机并入首页) */
function setupLobby(): void {
  refreshLobby();
  const playBtn = document.getElementById('btn-play');
  // v0.60.0: AI 难度选择 (仅单人显示, 选中态持久化) — v1.3 限定 [data-diff] 避免撞到对局类型按钮
  const diffBtns = document.querySelectorAll<HTMLElement>('.lb-diff-btn[data-diff]');
  const setDifficulty = (d: AIDifficulty): void => {
    localStorage.setItem(AI_DIFF_KEY, d);
    diffBtns.forEach((el) => el.classList.toggle('selected', el.dataset.diff === d));
  };
  setDifficulty(readAIDifficulty());
  diffBtns.forEach((el) => el.addEventListener('click', () => setDifficulty((el.dataset.diff as AIDifficulty) ?? 'normal')));
  // v1.3 对局类型 (匹配/排位): 初始化读取 + 绑定切换
  const kindBtns = document.querySelectorAll<HTMLElement>('.lb-diff-btn[data-kind]');
  const savedKind = localStorage.getItem(KIND_KEY) === 'ranked' ? 'ranked' : 'casual';
  setLobbyKind(savedKind);
  kindBtns.forEach((el) => el.addEventListener('click', () => setLobbyKind((el.dataset.kind as LobbyKind) ?? 'casual')));

  // 模式切换: 单人(AI 对决) / 多人(真人在线) — 联动由 setLobbyMode 统一处理
  document.querySelectorAll<HTMLElement>('.lb-mode[data-mode]').forEach((el) => {
    el.addEventListener('click', () => setLobbyMode(el.dataset.mode === 'multi' ? 'multi' : 'solo'));
  });
  setLobbyMode('solo');

  // PLAY: 单人→选人; 多人→连接+进选人 (匹配中再点=取消, 取消走 PLAY 大按钮)
  playBtn?.addEventListener('click', () => {
    sound.init();
    if (lobbyMode === 'solo') {
      clearPendingTraining(); // AI 对决: 训练营配置不残留 (训练营走左侧小按钮)
      const ctx = document.getElementById('hs-ctx');
      if (ctx) ctx.textContent = lobbyKind === 'ranked' ? '排位 · 1v1 · 先取三杀' : 'AI 对决 · 1v1 · 先取三杀';
      showOverlay('lobby', false);
      showOverlay('hero-select', true);
      return;
    }
    // 多人在线: 匹配中 → 取消
    if (onlineMatching) {
      clearPendingTraining(); // 在线路径不残留训练营配置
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
    const ctx = document.getElementById('hs-ctx');
    if (ctx) ctx.textContent = onlineSize === '2v2' ? '2v2 快速匹配 · 选择你的英雄' : '1v1 快速匹配 · 选择你的英雄';
    enterOnlineSelect();
  });

  // 大厅「更新日志」: 直接打开版本更新日志页 (1.4.0-beta 混搭版 UI 入口)
  document.getElementById('btn-lobby-changelog')?.addEventListener('click', () => {
    sound.init();
    document.getElementById('btn-changelog')?.click();
  });

  document.getElementById('nav-settings')?.addEventListener('click', () => {
    sound.init();
    settingsReturnTo = 'lobby';
    setNavTab('settings');
    showOverlay('lobby', false);
    showOverlay('settings', true);
  });

  // 商城标签页 (v1.3.35): 与游戏/个人中心/好友/设置同级
  document.getElementById('nav-shop')?.addEventListener('click', () => {
    sound.init();
    setNavTab('shop');
    showOverlay('lobby', false);
    showOverlay('shop', true);
    renderShopPage();
  });
  // 商城左侧二级菜单: 英雄 / 皮肤 / 道具
  document.querySelectorAll<HTMLElement>('#shop [data-shoptab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.shoptab as ShopTab | undefined;
      if (!t || t === shopTab) return;
      shopTab = t;
      renderShopPage();
    });
  });

  // 大厅"游戏"标签: 设置界面 → backFromSettings; 其余页面型 → 通用互斥收掉回大厅 (1.2.5-fix: 修 data/friends 点游戏tab无反应)
  document.getElementById('nav-lobby')?.addEventListener('click', () => {
    const settingsEl = document.getElementById('settings');
    if (settingsEl && !settingsEl.classList.contains('hidden')) {
      backFromSettings();
      return;
    }
    showOverlay('lobby', true); // 互斥会自动收起 profile/data/friends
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
    // v1.0.0 账号: 已登录 → 走账号昵称 (update_nickname), 未登录 → 本机改名 (join)
    if (currentNetMatch?.authed) {
      currentNetMatch.updateNickname(name);
      setSavedNickname(name);
    } else {
      playerName = name;
      localStorage.setItem('yjh-player-name', name);
      currentNetMatch?.rename(name);
    }
    refreshLobby();
    refreshAccountUi();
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

// ===== 在线对战 (v0.68 联机大厅并入首页): 连接 → 首页内嵌面板匹配中 → 服务器 MatchStart =====

/** 刷新在线面板状态文本 (首页在线子面板) */
export function setOnlineStatus(text: string): void {
  const el = document.getElementById('ol2-status');
  if (el) el.textContent = text;
}

/** 隐藏在线工作台面板 (取消匹配/切模式时) */
export function hideOnlinePanels(): void {
  document.getElementById('ol2-panel')?.classList.add('hidden');
}

/** 显示匹配中面板 (服务器 Queueing 确认后) */
export function showMatchingPanel(heroName: string): void {
  document.getElementById('ol2-panel')?.classList.remove('hidden');
  document.getElementById('ol2-match')?.classList.remove('hidden');
  const hint = document.getElementById('mm-hint');
  if (hint) hint.textContent = heroName ? `已选择：${heroName} · 正在寻找队友…` : '正在寻找对手…';
  setOnlineStatus('匹配中…');
  anchorOldMatchPanel(); // v0.69.8: 旧版面板出现在取消匹配按钮正下方
}

/** 自动重连 (v1.1.0): 非主动断开后退避重连 2s→4s→…→30s 封顶; 成功重置 */
let reconnectTimer: number | null = null;
let reconnectDelay = 2000;
function scheduleReconnect(): void {
  if (reconnectTimer !== null) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    void connectOnline()
      .then(() => { reconnectDelay = 2000; })
      .catch(() => scheduleReconnect()); // 失败继续退避
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30000);
}

/** 连接服务器 (PLAY「真人在线」时自动调用; 失败可重试) */
async function connectOnline(): Promise<void> {
  if (currentNetMatch) return;
  setOnlineStatus('连接中…');
  try {
    currentNetMatch = await NetMatch.connect(playerName || '新玩家', {
      onAuth: (info) => {
        // v1.0.0 账号: 鉴权结果 → 刷新顶栏账号角标 + 昵称源 (auth_ok.nickname 已由 NetMatch 落地)
        refreshAccountUi();
        refreshLobby();
        if (!info.authed && info.reason) toast(info.reason);
      },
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
      onQueueTimeout: () => {
        // v0.99.0: 服务器 180s 未配对超时 (此前可永久卡在匹配面板)
        onlineMatching = false;
        updatePlayBtn();
        hideOnlinePanels();
        setOnlineStatus('已连接 · 可快速匹配');
        toast('匹配超时，请重新匹配');
      },
      onDisconnect: () => {
        toast('与服务器断开连接，自动重连中…');
        setOnlineStatus('已断开 · 重连中');
        currentNetMatch = null;
        onlineMatching = false;
        onlineAction = null; // v0.99.0: 断线清在线动作状态 (防选人遮罩残留)
        hideOnlinePanels();
        updatePlayBtn();
        scheduleReconnect(); // v1.1.0: 非主动断开 → 自动重连 (退避)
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
          killerKey: (winHeroNameToId(data.heroNames[winHeroIdx]) ?? 'wuxiaojun') as HeroId,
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

// NAME_TO_HERO_ID 在 result.ts 内部 — 此处经 HEROES 反查 (行为一致: 名字 → id)
function winHeroNameToId(name: string): HeroId | undefined {
  for (const k of Object.keys(HEROES) as HeroId[]) if (HEROES[k].name === name) return k;
  return undefined;
}

/** 断开服务器连接 */
export function disconnectOnline(): void {
  currentNetMatch?.destroy();
  currentNetMatch = null;
  onlineAction = null;
  onlineMatching = false;
  updatePlayBtn();
  hideOnlinePanels();
  setOnlineStatus('未连接');
}

/** 在线选人流程 (复用 hero-select → map-select, 确认后入快速匹配队列) */
export function enterOnlineSelect(): void {
  onlineAction = 'queue';
  showOverlay('lobby', false);
  showOverlay('hero-select', true);
}

/** 在线对局: 等待对手 → 服务器 MatchStart → 开战 (1v1 / 2v2 分流) */
export function startOnlineMatch(): void {
  const net = currentNetMatch;
  if (!net) return;
  void net.waitForMatchStart().then((info) => {
    enterFullscreen();
    onlineMatching = false;
    updatePlayBtn();
    // v1.2.24: 双方进入服务器对局 (match_start 到达) → 清除大厅「匹配中…」标识与匹配面板
    hideOnlinePanels();
    setOnlineStatus('已连接 · 可快速匹配');
    showOverlay('lobby', false);
    if (info.mode === '2v2') {
      void startMatch2v2(info.mapId, info);
    } else {
      startMatch(info.playerHeroId, info.mapId, 'online', info);
    }
  });
}

/** 首页在线子面板接线 (v0.68): 人数切换 (PLAY 开始/取消已由 setupLobby 处理) */
export function setupOnlinePanel(): void {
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
    updatePlayHint();
  }));
}

/** v0.69.8: 旧版 UI 匹配面板锚定到「取消匹配」(PLAY 大按钮) 正下方 (右下角) — 不占模式区, 不遮挡真人在线按钮 */
export function anchorOldMatchPanel(): void {
  // 1.4.0-beta 混搭版 UI: 匹配面板已内嵌于右侧对局设置卡内, 不再做 fixed 锚定
  const panel = document.getElementById('ol2-panel');
  if (panel) { panel.style.top = ''; panel.style.right = ''; panel.style.width = ''; }
}

/** 监听 PLAY 区尺寸变化 (切版本/窗口缩放/标题字号) 自动重锚匹配面板 */
export function initOldMatchPanelAnchor(): void {
  const play = document.querySelector<HTMLElement>('.lb-play');
  if (!play || oldPanelObserver) return;
  oldPanelObserver = new ResizeObserver(() => anchorOldMatchPanel());
  oldPanelObserver.observe(play);
  // v0.69.8: 大厅 overlayIn 动画期间 transform 平移会污染 getBoundingClientRect → 动画结束重锚一次
  document.getElementById('lobby')?.addEventListener('animationend', (e) => {
    if (e.animationName === 'overlayIn') anchorOldMatchPanel();
  });
}

// 导出供 main / settings / result 使用
export {
  setupLobby, connectOnline, backFromSettings,
};
