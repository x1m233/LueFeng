// P2P 局域网对战入口 UI (v1.3 简化: 房间制, 零复制粘贴)
// 流程:
//   建房: 选模式/地图/英雄 → 「创建房间」→ 服务器注册 → 好友从房间列表加入 →
//         房主点「开始对战」→ 双方进对局
//   加入: 看房间列表 → 选英雄 → 「加入」→ 自动信令连接 → 等房主开始
// 信令/房间发现走官方服务器 /api/p2p/*, 对局数据 WebRTC 直连; 结束上报 /api/match-local
import { ALL_HERO_IDS } from '@core/types';
import type { HeroId } from '@core/types';
import { HEROES } from '@config/heroes';
import { P2pHost } from '@net/P2pHost';
import { P2pClient } from '@net/P2pClient';
import { reportP2pMatch, flushPendingReports, startPendingFlusher } from '@net/offlineReport';
import { NetMatch } from '@net/NetMatch';
import { setCurrentNetMatch, currentNetMatch, showOverlay, setOnlineMyIndex } from './lobby';
import { displayName } from './account';
import { toast } from './misc';
import { startMatch, startMatch2v2 } from '../main';
import { broadcastLanRoom, stopBroadcastLanRoom } from './netMode';

let host: P2pHost | null = null;
let client: P2pClient | null = null;
let hostNet: NetMatch | null = null;
let stopFlusher: (() => void) | null = null;
let panel: HTMLDivElement | null = null;
let roomsTimer: number | null = null;

/** 大厅「局域网对战」入口按钮 (动态注入 #lb-online 在线子面板) */
export function setupP2pEntry(): void {
  const online = document.getElementById('lb-online');
  if (!online) return;
  if (document.getElementById('p2p-entry')) return;
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-top:8px;';
  const btn = document.createElement('button');
  btn.id = 'p2p-entry';
  btn.type = 'button';
  btn.textContent = '局域网对战';
  btn.style.cssText = 'flex:1;padding:8px 0;font-family:var(--font-heading);font-weight:700;font-size:0.85rem;color:var(--primary);background:rgba(var(--primary-rgb),0.08);border:1px solid var(--primary);clip-path:polygon(0 0,calc(100% - 8px) 0,100% 8px,100% 100%,0 100%);';
  btn.addEventListener('click', () => showP2pPanel());
  row.appendChild(btn);
  online.appendChild(row);
  // 离线补报: 每次进大厅自动清队列 (有网时)
  flushPendingReports();
  if (!stopFlusher) stopFlusher = startPendingFlusher();
}

/** 显示局域网对战面板 */
export function showP2pPanel(): void {
  if (!panel) panel = buildPanel();
  panel.classList.remove('hidden');
  showOverlay('lobby', false);
}

/** 从局域网房间列表加入: 打开面板 (自动刷新列表, 用户点加入) */
export function joinLanRoom(roomId: string): void {
  showP2pPanel();
  const inp = panel?.querySelector<HTMLInputElement>('#p2p-join-room');
  if (inp) inp.value = roomId;
  toast('已选房间，选好英雄后点「加入」');
}

function closePanel(): void {
  panel?.classList.add('hidden');
  showOverlay('lobby', true);
}

function buildPanel(): HTMLDivElement {
  const d = document.createElement('div');
  d.id = 'p2p-panel';
  d.style.cssText = 'position:fixed;inset:0;z-index:400;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.55);';
  const box = document.createElement('div');
  box.style.cssText = 'width:min(94vw,600px);max-height:90vh;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:18px;background:var(--bg-surface,#141820);border:1px solid var(--border);clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);';
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;';
  const title = document.createElement('div');
  title.textContent = '局域网对战';
  title.style.cssText = 'font-family:var(--font-heading);font-weight:700;font-size:1.05rem;color:var(--text-primary);';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.style.cssText = 'width:34px;height:34px;font-size:1.2rem;background:transparent;border:none;color:var(--text-muted);';
  close.addEventListener('click', () => {
    teardown();
    stopRoomsPoll();
    closePanel();
  });
  head.appendChild(title);
  head.appendChild(close);

  // --- 公共: 模式 + 地图 ---
  const modeRow = document.createElement('div');
  modeRow.style.cssText = 'display:flex;gap:8px;';
  let mode: '1v1' | '2v2' = '1v1';
  const mkModeBtn = (label: string, m: '1v1' | '2v2'): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'flex:1;padding:7px 0;font-weight:700;border:1px solid var(--border);background:transparent;color:var(--text-primary);';
    b.addEventListener('click', () => {
      mode = m;
      for (const o of modeRow.querySelectorAll('button')) o.style.borderColor = 'var(--border)';
      b.style.borderColor = 'var(--primary)';
      const box = document.getElementById('p2p-rooms');
      const st = panel?.querySelector('#p2p-join-status') as HTMLDivElement | null;
      if (box && st) void pollRooms(box, st, () => mode);
    });
    modeRow.appendChild(b);
    return b;
  };
  mkModeBtn('1v1', '1v1').style.borderColor = 'var(--primary)';
  mkModeBtn('2v2', '2v2');

  const mapRow = document.createElement('div');
  mapRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
  let mapId = 'standard';
  for (const m of [['standard', '标准竞技场'], ['ring', '环形竞技场'], ['epoch', '时光裂隙']] as const) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m[1];
    b.dataset.map = m[0];
    b.style.cssText = 'padding:5px 10px;font-size:0.78rem;border:1px solid var(--border);background:transparent;color:var(--text-primary);';
    if (m[0] === mapId) b.style.borderColor = 'var(--primary)';
    b.addEventListener('click', () => {
      mapId = m[0];
      for (const o of mapRow.querySelectorAll('button')) o.style.borderColor = 'var(--border)';
      b.style.borderColor = 'var(--primary)';
    });
    mapRow.appendChild(b);
  }

  // --- 英雄选择 ---
  let selfHero: HeroId = 'wuxiaojun';
  currentHeroPick = selfHero;
  const heroRow = document.createElement('div');
  heroRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
  for (const id of ALL_HERO_IDS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = HEROES[id].name;
    b.dataset.hero = id;
    b.style.cssText = 'padding:5px 10px;font-size:0.78rem;border:1px solid var(--border);background:transparent;color:var(--text-primary);';
    if (id === selfHero) b.style.borderColor = 'var(--primary)';
    b.addEventListener('click', () => {
      selfHero = id;
      currentHeroPick = id;
      for (const o of heroRow.querySelectorAll('button')) o.style.borderColor = 'var(--border)';
      b.style.borderColor = 'var(--primary)';
    });
    heroRow.appendChild(b);
  }

  // --- 建房区 ---
  const hostSec = section('建房（本机当主机）');
  const btnHostCreate = actionBtn('创建房间', () => void createHostRoom(mode, mapId, selfHero, hostSec));
  const btnHostStart = actionBtn('开始对战', () => startHostMatch());
  btnHostStart.disabled = true;
  const hostStatus = statusLine('创建房间后，好友即可从下方列表加入');
  hostSec.append(rowWrap([btnHostCreate, btnHostStart]), hostStatus);

  // --- 房间列表 (加入区) ---
  const joinSec = section('局域网房间（实时）');
  const roomsBox = document.createElement('div');
  roomsBox.id = 'p2p-rooms';
  roomsBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;min-height:60px;';
  const joinRow = document.createElement('div');
  joinRow.style.cssText = 'display:flex;gap:8px;';
  const joinRoomInp = document.createElement('input');
  joinRoomInp.id = 'p2p-join-room';
  joinRoomInp.placeholder = '房间号（选填，可直接输入加入）';
  joinRoomInp.style.cssText = 'flex:1;min-width:0;padding:7px 8px;font-size:0.78rem;background:rgba(255,255,255,0.04);border:1px solid var(--border);color:var(--text-primary);';
  const btnJoin = actionBtn('加入', () => void joinRoomByInput(joinRoomInp.value, selfHero));
  joinRow.append(joinRoomInp, btnJoin);
  const joinStatus = statusLine('同一热点/WiFi 下建房后自动出现在列表');
  joinStatus.id = 'p2p-join-status';
  joinSec.append(roomsBox, joinRow, joinStatus);

  box.append(head, modeRow, mapRow, heroRow, hostSec, joinSec);
  d.appendChild(box);
  document.body.appendChild(d);
  d.addEventListener('click', (e) => {
    if (e.target === d) {
      teardown();
      stopRoomsPoll();
      closePanel();
    }
  });
  const getMode = (): '1v1' | '2v2' => mode;
  startRoomsPoll(roomsBox, () => void pollRooms(roomsBox, joinStatus, getMode), getMode);
  return d;
}

function section(title: string): HTMLDivElement {
  const s = document.createElement('div');
  s.style.cssText = 'display:flex;flex-direction:column;gap:6px;border:1px solid var(--border);padding:10px;';
  const t = document.createElement('div');
  t.textContent = title;
  t.style.cssText = 'font-size:0.78rem;color:var(--text-muted);';
  s.appendChild(t);
  return s;
}
function rowWrap(els: HTMLElement[]): HTMLDivElement {
  const r = document.createElement('div');
  r.style.cssText = 'display:flex;gap:8px;';
  for (const e of els) r.appendChild(e);
  return r;
}
function actionBtn(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.style.cssText = 'flex:1;padding:8px 0;font-weight:700;border:1px solid var(--primary);background:rgba(var(--primary-rgb),0.1);color:var(--primary);';
  b.addEventListener('click', onClick);
  return b;
}
function statusLine(text: string): HTMLDivElement {
  const s = document.createElement('div');
  s.textContent = text;
  s.style.cssText = 'font-size:0.74rem;color:var(--text-muted);min-height:1.1em;';
  return s;
}

// --- 建房 ---

async function createHostRoom(mode: '1v1' | '2v2', mapId: string, heroId: HeroId, sec: HTMLDivElement): Promise<void> {
  try {
    teardown();
    host = new P2pHost({ mode, mapId, selfHeroId: heroId }, {
      onPeerOpen: (slot) => {
        toast(`好友已加入（槽位 ${slot}）`);
        const btn = sec.querySelector('button:last-of-type') as HTMLButtonElement | null;
        if (btn && btn.textContent === '开始对战') btn.disabled = false;
      },
      onPeerMsg: () => { /* 输入已由 host 内部处理 */ },
      onEnd: (w, rec) => {
        if (rec) reportP2pMatch(rec);
        toast(w === 'draw' ? '平局' : w === 'blue' ? '蓝方获胜' : '红方获胜');
      },
    });
    // 主机本地渲染镜像: 复用 NetMatch (P2P transport)
    hostNet = NetMatch.createP2P(displayName(), buildHostCallbacks(), {
      connected: true,
      send: (msg) => host?.setSelfInput(msg),
      close: () => host?.destroy(),
    });
    setCurrentNetMatch(hostNet);
    host.onLocalState = (msg) => hostNet?.ingestS2C(msg);
    const roomId = await host.createRoom();
    // 局域网房间列表广播 (同源页面实时可见)
    broadcastLanRoom({ id: `lan-${roomId}`, host: displayName(), mode, mapId, heroId });
    const st = sec.querySelector('div:last-child') as HTMLDivElement | null;
    if (st) st.textContent = `房间已创建，房间号 ${roomId} — 等好友加入后点「开始对战」`;
    toast(`房间已创建：${roomId}`);
  } catch (e) {
    toast(`建房失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function buildHostCallbacks() {
  return {
    onEnd: (winner: 'player' | 'enemy' | 'draw', playerKills: number, enemyKills: number) => {
      reportP2pMatch({ mode: '1v1', result: winRes(winner), kills: playerKills, deaths: enemyKills });
    },
    onEnd2v2: (data: { myTeam: 'blue' | 'red'; winner: 'blue' | 'red' | 'draw'; kills: number[]; teamScores: [number, number]; totalDamage: [number, number] }) => {
      const myIdx = hostNet?.meIndex ?? 0;
      const won = data.winner === 'draw' ? 'draw' : data.winner === data.myTeam ? 'win' : 'lose';
      reportP2pMatch({ mode: '2v2', result: won, kills: data.kills[myIdx] ?? 0, deaths: 0 });
    },
    onDisconnect: () => toast('与好友连接断开'),
  };
}

/** 建房: 开局 */
function startHostMatch(): void {
  if (!host || !hostNet) { toast('未就绪'); return; }
  stopBroadcastLanRoom(); // 开局后房间从列表消失
  stopRoomsPoll();
  void hostNet.waitForMatchStart().then((info) => {
    panel?.classList.add('hidden');
    if (info.mode === '2v2') void startMatch2v2(info.mapId, info);
    else void startMatch(info.playerHeroId, info.mapId, 'online', info);
  });
  host.start();
}

// --- 加入 ---

async function joinRoomByInput(roomId: string, heroId: HeroId): Promise<void> {
  const rid = roomId.trim();
  if (!rid) { toast('请输入房间号'); return; }
  try {
    teardown();
    client = new P2pClient(heroId, {
      onOpen: () => toast('已连接主机，等待房主开始'),
      onClose: () => toast('与主机断开'),
    });
    await client.joinRoom(rid);
    const net = NetMatch.createP2P(displayName(), buildClientCallbacks(), {
      connected: true,
      send: (msg) => client?.send(msg),
      close: () => client?.close(),
    });
    setCurrentNetMatch(net);
    client.onMessage((msg) => net.ingestS2C(msg));
    void net.waitForMatchStart().then((info) => {
      setOnlineMyIndex(info.mode === '2v2' ? (info.me ?? 0) : 1);
      showOverlay('lobby', false);
      panel?.classList.add('hidden');
      if (info.mode === '2v2') void startMatch2v2(info.mapId, info);
      else void startMatch(info.playerHeroId, info.mapId, 'online', info);
    });
  } catch (e) {
    toast(`加入失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function buildClientCallbacks() {
  return {
    onEnd: (winner: 'player' | 'enemy' | 'draw', playerKills: number, enemyKills: number) => {
      reportP2pMatch({ mode: '1v1', result: winRes(winner), kills: playerKills, deaths: enemyKills });
    },
    onEnd2v2: (data: { myTeam: 'blue' | 'red'; winner: 'blue' | 'red' | 'draw'; kills: number[]; teamScores: [number, number]; totalDamage: [number, number] }) => {
      const myIdx = currentNetMatch?.meIndex ?? 0;
      const won = data.winner === 'draw' ? 'draw' : data.winner === data.myTeam ? 'win' : 'lose';
      reportP2pMatch({ mode: '2v2', result: won, kills: data.kills[myIdx] ?? 0, deaths: 0 });
    },
    onDisconnect: () => toast('与主机断开'),
  };
}

/** onEnd winner('player'|'enemy'|'draw') → 上报 result('win'|'lose'|'draw') */
function winRes(w: 'player' | 'enemy' | 'draw'): 'win' | 'lose' | 'draw' {
  return w === 'draw' ? 'draw' : w === 'player' ? 'win' : 'lose';
}

// --- 房间列表轮询 (加入方视角) ---

function startRoomsPoll(_roomsBox: HTMLElement, refresh: () => void, _getMode: () => '1v1' | '2v2'): void {
  stopRoomsPoll();
  refresh();
  roomsTimer = window.setInterval(refresh, 2000);
}

function stopRoomsPoll(): void {
  if (roomsTimer !== null) window.clearInterval(roomsTimer);
  roomsTimer = null;
}

async function pollRooms(roomsBox: HTMLElement, _status: HTMLElement, getMode: () => '1v1' | '2v2'): Promise<void> {
  try {
    const resp = await fetch('/api/p2p/rooms', { cache: 'no-store' });
    if (!resp.ok) return;
    const { rooms } = (await resp.json()) as { rooms: { id: string; mode: '1v1' | '2v2'; mapId: string; hostHeroId: string }[] };
    const mode = getMode();
    const list = rooms.filter((r) => r.mode === mode);
    roomsBox.innerHTML = '';
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'set-hint';
      empty.textContent = `暂无${mode === '2v2' ? '2v2' : '1v1'}房间 — 好友建房后自动出现在这里`;
      roomsBox.appendChild(empty);
      return;
    }
    for (const r of list) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;background:rgba(255,255,255,0.04);border:1px solid var(--border);';
      const info = document.createElement('span');
      info.style.cssText = 'font-size:0.76rem;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const mapName = r.mapId === 'ring' ? '环形' : r.mapId === 'epoch' ? '时光裂隙' : '标准';
      info.textContent = `${heroName(r.hostHeroId)} 的${r.mode}房 · ${mapName} · ${r.id}`;
      const join = document.createElement('button');
      join.type = 'button';
      join.textContent = '加入';
      join.style.cssText = 'flex:none;padding:4px 12px;font-weight:700;font-size:0.72rem;color:var(--primary);border:1px solid var(--primary);background:transparent;';
      join.addEventListener('click', () => void joinRoomByInput(r.id, currentHero()));
      row.append(info, join);
      roomsBox.appendChild(row);
    }
  } catch { /* 网络抖动忽略 */ }
}

/** 当前选中的英雄 (房间列表加入时使用) */
let currentHeroPick: HeroId = 'wuxiaojun';
function currentHero(): HeroId {
  return currentHeroPick;
}

function heroName(id: string): string {
  return (HEROES[id as HeroId]?.name) ?? '玩家';
}

/** 清理 P2P 会话 */
function teardown(): void {
  stopBroadcastLanRoom();
  host?.destroy();
  host = null;
  hostNet?.destroy();
  hostNet = null;
  client?.close();
  client = null;
  setCurrentNetMatch(null);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function teardownP2p(): void {
  teardown();
}
