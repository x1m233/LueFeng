// AI-1 独占 (ADR-0006): 设置界面 (画质/主题/声音/按键与HUD) + 主题弹窗 + 更新日志
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { CHANGELOG, CURRENT_VERSION } from '@config/changelog';
import type { VersionEntry } from '@config/changelog';
import {
  Theme, applyThemeToDOM, setPalette, PALETTES, PALETTE_NAMES,
} from '@ui/theme/Theme';
import type { PaletteKey, PaletteColor } from '@ui/theme/Theme';
import type { QualityTier } from '@core/types';
import { sound } from '@engine/SoundManager';
import { getIntroBgm, readIntroStyle, setIntroStyle } from '@ui/intro';
import { getQualityConfig, setQualityTier, detectQualityTier } from '@engine/QualityTier';
import {
  resumeLobbyBgm, readBgmLobby, readLobbyBgm, readLobbyStream, readBgmVolume, applyBgmVolume,
  BGM_LOBBY_KEY, LOBBY_BGM_KEY, LOBBY_STREAM_KEY,
} from './bgm';
import { anchorOldMatchPanel, showOverlay, currentNetMatch } from './lobby';
import { NetMatch } from '../net/NetMatch';
import { isLoggedIn, displayName, getAvatar, setAvatar, getToken, getUid, displayUid, getAccount } from '@ui/account';
import { bindNetModeRow, subscribeLanRooms, readLanRooms, readNetMode, type LanRoomInfo } from './netMode';
import {
  createLayoutEditor, gameApp, toast, input,
  applyFontSelection, applyGlassSelection, FONT_KEY, GLASS_KEY,
} from '../main';
import { currentEffectRenderer } from './result';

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

/** 局域网房间列表渲染 (设置页「游戏」标签) — 实时订阅, 点加入打开 P2P 面板 */
function setupLanRoomList(): void {
  const wrap = document.getElementById('lan-rooms');
  if (!wrap) return;
  const container = document.createElement('div');
  container.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;';
  wrap.appendChild(container);
  const showList = (rooms: Map<string, LanRoomInfo>): void => {
    // 官方模式不展示房间列表 (仅局域网联机可见)
    wrap.classList.toggle('hidden', readNetMode() !== 'lan');
    container.innerHTML = '';
    if (readNetMode() !== 'lan') return;
    if (rooms.size === 0) {
      const empty = document.createElement('div');
      empty.className = 'set-hint';
      empty.textContent = '暂无局域网房间 — 请好友在同一热点/WiFi 下建房';
      container.appendChild(empty);
      return;
    }
    for (const r of rooms.values()) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;background:rgba(255,255,255,0.04);border:1px solid var(--border);';
      const info = document.createElement('span');
      info.style.cssText = 'font-size:0.76rem;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      info.textContent = `${r.host} · ${r.mode} · ${r.mapId}`;
      const join = document.createElement('button');
      join.type = 'button';
      join.textContent = '加入';
      join.style.cssText = 'flex:none;padding:4px 12px;font-weight:700;font-size:0.72rem;color:var(--primary);border:1px solid var(--primary);background:transparent;';
      join.addEventListener('click', () => {
        // 跳转 P2P 加入流程: 设置页关闭 → 打开局域网面板 (joinWithRoomId)
        showOverlay('settings', false);
        void import('./p2p').then((m) => m.joinLanRoom(r.id));
      });
      row.append(info, join);
      container.appendChild(row);
    }
  };
  subscribeLanRooms(showList);
  // 联机方式切换时刷新可见性
  const netModeRow = document.getElementById('net-mode-row');
  netModeRow?.addEventListener('click', () => showList(readLanRooms()));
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

  // v1.3: 联机方式 — 官方服务器 / 局域网联机 (默认官方)
  bindNetModeRow();
  // v1.3: 局域网房间实时列表 (设置页「游戏」标签; 仅局域网模式展示, 官方模式隐藏)
  setupLanRoomList();
  // v1.3: 局域网对战入口 (设置页「游戏」; 大厅入口已移除, 标注测试版)
  const btnLanP2p = document.getElementById('btn-lan-p2p');
  btnLanP2p?.addEventListener('click', () => {
    void import('./p2p').then((m) => m.showP2pPanel());
  });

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

  // 开场动画 (v0.74): 新开场(五人黑脸阵列, 默认) / 老开场(双人对峙碰撞)
  document.querySelectorAll<HTMLElement>('.set-tag[data-intro]').forEach((el) => {
    const v = el.dataset.intro as 'new' | 'old' | undefined;
    el.classList.toggle('active', v === readIntroStyle());
    el.addEventListener('click', () => {
      if (!v || v === readIntroStyle()) return;
      setIntroStyle(v);
      document.querySelectorAll<HTMLElement>('.set-tag[data-intro]').forEach((b) => {
        b.classList.toggle('active', b.dataset.intro === v);
      });
      toast(v === 'new' ? '已切换新开场（重进游戏生效）' : '已切换老开场（重进游戏生效）');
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
    toast(el.dataset.glass === 'on' ? '已开启毛玻璃效果' : '已切换为标准界面');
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

  // v0.91.0: 音效版本 — 新版(重做, 默认) / 经典(原样保留), 实时切换 + 点击试听
  const themeBtns = document.querySelectorAll<HTMLElement>('[data-theme]');
  const refreshThemeBtns = (): void => {
    themeBtns.forEach((el) => el.classList.toggle('active', el.dataset.theme === sound.theme));
  };
  refreshThemeBtns();
  themeBtns.forEach((el) => el.addEventListener('click', () => {
    const v = el.dataset.theme;
    if (v !== 'new' && v !== 'classic') return;
    sound.setTheme(v);
    refreshThemeBtns();
    sound.play('click'); // 实时试听 (新版/经典各播一次, 听感即所得)
  }));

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

  // v0.74: 音乐风格 — 风格1(开场动画音乐, 延续到大厅) / 风格2(大厅专属音乐, crossfade); 去测试版, 默认风格1
  // 值映射: localStorage yjh-lobby-bgm '0'=风格1 / '1'=风格2
  const styleBtns = document.querySelectorAll<HTMLElement>('.set-tag[data-lobbystyle]');
  const refreshStyleBtns = (): void => {
    styleBtns.forEach((el) => el.classList.toggle('active', el.dataset.lobbystyle === (readLobbyBgm() === '1' ? '2' : '1')));
  };
  styleBtns.forEach((el) => el.addEventListener('click', () => {
    const v = el.dataset.lobbystyle;
    if (v !== '1' && v !== '2') return;
    const isStyle2 = v === '2';
    localStorage.setItem(LOBBY_BGM_KEY, isStyle2 ? '1' : '0');
    if (isStyle2) {
      // 风格2: 大厅专属音乐 (crossfade)
      resumeLobbyBgm();
      toast('已切换音乐风格 2（大厅专属音乐）');
    } else {
      // 风格1: 开场动画音乐 (延续到大厅) — 立即停全部音乐, 从开场曲重播
      getIntroBgm()?.stopNow();
      void getIntroBgm()?.start();
      toast('已切换音乐风格 1（开场动画音乐）');
    }
    refreshStyleBtns();
  }));
  refreshStyleBtns();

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

  // 摇杆大小 (v0.90.1: 60~140px, 实时生效)
  const joySizeSlider = document.getElementById('joy-size-slider') as HTMLInputElement | null;
  if (joySizeSlider) {
    joySizeSlider.value = String(Number(localStorage.getItem('yjh-joystick-size')) || 75);
    joySizeSlider.addEventListener('input', () => {
      localStorage.setItem('yjh-joystick-size', joySizeSlider.value);
      input.applyJoystickPrefs();
    });
  }

  // 摇杆灵敏度 (v0.90.1: 50~200 = 0.5x~2x, 实时生效)
  const joySensSlider = document.getElementById('joy-sens-slider') as HTMLInputElement | null;
  if (joySensSlider) {
    joySensSlider.value = String(Number(localStorage.getItem('yjh-joystick-sensitivity')) || 120);
    joySensSlider.addEventListener('input', () => {
      localStorage.setItem('yjh-joystick-sensitivity', joySensSlider.value);
      input.applyJoystickPrefs();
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

/* ==================== 账号区块 (工单 B: 账号系统客户端) ==================== */

/** 刷新账号状态 (设置页账号区块 + 顶栏账号角标 + 头像) */
export function refreshAccountUi(): void {
  const logged = isLoggedIn();
  const name = displayName();
  // v1.3 账号区块已合并到个人中心: 设置页 acct-* 元素已移除, 此函数只刷新顶栏 + 个人中心 pf-*
  // v1.1.0 头像: auth_ok.avatar 相对路径 → 大厅/个人中心显示 (未设置隐藏)
  // v1.2.0: src 带时间戳 cache-bust — URL 固定(avatars/{userId}.{ext}) 且 img 同 src 不重载, 上传新头像后强制刷新
  const avatar = getAvatar();
  const ts = Date.now();
  for (const id of ['lb-avatar', 'pf-avatar']) {
    const img = document.getElementById(id) as HTMLImageElement | null;
    if (!img) continue;
    if (avatar) {
      img.src = avatar + '?t=' + ts; // 相对路径, 按当前页面 origin 解析; 服务器 no-store
      img.classList.remove('hidden');
    } else {
      img.classList.add('hidden');
    }
  }
  const badge = document.getElementById('btn-account-badge');
  if (badge) {
    badge.textContent = logged ? name : '游客';
    badge.classList.toggle('acct-logged', logged);
  }
  // 个人主页实装 20260814: 身份区同步 (昵称/uid/头像/账号态, 游客与已登录两态) — 复用本刷新链
  const pfName = document.getElementById('pf-name');
  if (pfName) pfName.textContent = name;
  const pfUid = document.getElementById('pf-uid');
  if (pfUid) pfUid.textContent = logged ? (getUid() ?? '--------') : displayUid();
  const pfState = document.getElementById('pf-state-tag');
  if (pfState) {
    pfState.textContent = logged ? '已登录' : '游客';
    pfState.classList.toggle('on', logged);
  }
  const pfLine = document.getElementById('pf-state-line');
  if (pfLine) pfLine.textContent = logged ? '已登录 · 昵称与战绩多设备同步' : '游客模式 · 注册后昵称与战绩多设备同步';
  document.getElementById('pf-guide')?.classList.toggle('hidden', logged);
  document.getElementById('pf-btn-logout')?.classList.toggle('hidden', !logged);
  // v1.2.17 登录/注册并存: 游客态显示「注册账号」+「登录」, 已登录态隐藏两者
  document.getElementById('pf-btn-login')?.classList.toggle('hidden', logged);
  document.getElementById('pf-btn-register')?.classList.toggle('hidden', logged);
  const pfAcct = document.getElementById('pf-acct-tag');
  if (pfAcct) {
    pfAcct.textContent = logged ? '已绑定' : '未绑定';
    pfAcct.classList.toggle('on', logged);
  }
  document.getElementById('pf-logged-line')?.classList.toggle('hidden', !logged);
}

/** 头像上传 (v1.1.0): 读当前 token → POST /api/avatar → 成功本地缓存 avatar 路径 */
export async function uploadAvatar(data: string, ext: string): Promise<{ ok: boolean; error?: string }> {
  const token = getToken();
  if (!token) return { ok: false, error: '未登录' };
  try {
    const res = await fetch('/api/avatar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, data, ext }),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; avatar?: string; error?: string };
    if (res.ok && j.ok && j.avatar) {
      setAvatar(j.avatar);
      return { ok: true };
    }
    return { ok: false, error: j.error ?? '上传失败' };
  } catch {
    return { ok: false, error: '网络错误' };
  }
}

type AcctMode = 'register' | 'login';

let acctMode: AcctMode = 'login';

/** 账号错误码 → 中文 (v1.3.5: 服务端英文 reason 一律转中文可读提示, 不直出 `bad_credentials` 这类码) */
const ACCT_ERR: Record<string, string> = {
  bad_credentials: '账号或密码错误',
  need_register: '该账号未注册，请先注册',
  bad_account: '账号格式不正确',
  account_taken: '该账号已被注册，请直接登录',
  already_bound: '该身份已绑定账号，请点「登录」',
  weak_password: '密码至少 6 位',
  not_authenticated: '请先登录',
  bad_token: '登录已过期，请重新登录',
  banned: '该账号已被封禁',
  rate_limited: '操作过于频繁，请稍后再试',
  internal_error: '服务器开小差了，请重试',
};

function showAcctError(msg: string): void {
  const e = document.getElementById('acct-error');
  if (!e) return;
  e.textContent = msg;
  e.classList.remove('hidden');
}

async function submitAccount(): Promise<void> {
  const accountEl = document.getElementById('acct-input-account') as HTMLInputElement | null;
  const passEl = document.getElementById('acct-input-password') as HTMLInputElement | null;
  const nickEl = document.getElementById('acct-input-nickname') as HTMLInputElement | null;
  if (!accountEl || !passEl) return;
  const account = accountEl.value.trim();
  const password = passEl.value;
  const nickname = nickEl ? nickEl.value.trim() : '';
  // v1.3 上线全员注册: 注册/登录都必须填账号 (账号=uid)
  if (!account) { showAcctError('请输入账号'); return; }
  if (!password) { showAcctError('请输入密码'); return; }
  // v1.2.1: 密码强度与服务器一致 (服务端 MIN_PASSWORD=6), 前端先行拦截给友好提示
  if (password.length < 6) { showAcctError('密码至少 6 位'); return; }
  // v1.3.6: 未进大厅也能登录/注册 — 有连接用 currentNetMatch, 否则独立鉴权连接
  const net = currentNetMatch;
  const res = net
    ? (acctMode === 'register' ? await net.register(account, password, nickname || undefined) : await net.login(account, password))
    : await NetMatch.authStandalone(acctMode, account, password, nickname || undefined);
  if (res.ok) {
    if (acctMode === 'register') {
      // 注册成功: 账号 ID = uid (auth_ok 已落地)
      const id = (res as { account?: string }).account ?? getAccount() ?? '';
      toast(id ? `注册成功！账号 ID：${id}（请牢记）` : '注册成功');
    } else {
      toast('登录成功');
    }
    showOverlay('account-dialog', false);
    refreshAccountUi();
    // v1.3 上线全员注册: 若还没进大厅(片头拦截场景), 注册/登录成功即进大厅
    const lobbyEl = document.getElementById('lobby');
    if (lobbyEl && lobbyEl.classList.contains('hidden')) showOverlay('lobby', true);
  } else {
    // v1.1.0: 常见失败给友好提示; v1.3.5 英文错误码转中文
    showAcctError(ACCT_ERR[res.reason ?? ''] ?? '操作失败，请重试');
  }
}

/** 刷新登录/注册面板到当前模式 (全屏着陆页, 双 Tab 切换) */
function applyAcctMode(mode: AcctMode): void {
  acctMode = mode;
  const title = document.getElementById('acct-dlg-title');
  const sub = document.getElementById('acct-dlg-sub');
  const nickRow = document.getElementById('acct-account-auto');
  const submit = document.getElementById('btn-acct-submit');
  // v1.3 上线全员注册: 注册/登录都必须填账号 (账号=uid 合并), 账号输入始终显示
  const accountRow = document.getElementById('acct-account-row');
  if (accountRow) accountRow.style.display = '';
  if (title) title.textContent = mode === 'register' ? '创建账号' : '登录账号';
  if (sub) sub.textContent = mode === 'register'
    ? '注册后昵称与战绩多设备同步（账号即身份 ID，请牢记）'
    : '已有账号？输入账号与密码开始对战';
  // 昵称行仅注册时显示 (登录/注册可随时互切)
  if (nickRow) nickRow.style.display = mode === 'register' ? '' : 'none';
  if (submit) submit.textContent = mode === 'register' ? '注 册' : '登 录';
  // Tab 高亮联动
  document.querySelectorAll<HTMLElement>('.ag-tab[data-acct]').forEach((t) => {
    t.classList.toggle('on', t.dataset.acct === mode);
  });
}

function openAccountDialog(mode: AcctMode): void {
  applyAcctMode(mode);
  showOverlay('account-dialog', true);
  (document.getElementById('acct-input-account') as HTMLInputElement | null)?.focus?.();
}

/** 账号区块初始化: 设置页按钮 + 登录/注册面板 + 顶栏角标 (main.ts 调用) */
export function initAccountSection(): void {
  refreshAccountUi();
  // v1.3 账号功能已合并到个人中心: 设置页 btn-account-* 按钮已移除, 账号操作由 pcenter.ts 的 pf-btn-* 绑定
  document.getElementById('btn-acct-cancel')?.addEventListener('click', () => showOverlay('account-dialog', false));
  document.getElementById('btn-acct-submit')?.addEventListener('click', () => void submitAccount());
  // 全屏着陆页: 登录/注册 Tab 互切
  document.querySelectorAll<HTMLElement>('.ag-tab[data-acct]').forEach((t) => {
    t.addEventListener('click', () => {
      applyAcctMode((t.dataset.acct as AcctMode) === 'register' ? 'register' : 'login');
    });
  });
  // 顶栏账号角标: 点击进个人中心 (账号功能已合并到个人中心 v1.3)
  document.getElementById('btn-account-badge')?.addEventListener('click', () => {
    document.getElementById('nav-profile')?.click();
  });
}

// 导出供 main / lobby / profile 使用
export {
  setupSettings, renderChangelog, renderChangelogBody, applyPaletteSelection, refreshThemeSelection,
  buildThemePicker, readUiVersion, applyUiVersion, applyQualityUi, applyQualityLive, openAccountDialog,
};
