// P2P 局域网对战入口 UI (v1.3) — 建房/加入 + WebRTC 信令复制粘贴
// 流程:
//   建房: 选模式/英雄 → 「生成邀请」复制 offer → 从机粘贴 offer 生成 answer 复制回
//         → 主机粘贴 answer 建立连接 → 「开始对战」
//   加入: 选英雄 → 粘贴 offer → 复制 answer → 等主机开局
// 信令文本 = JSON {sdp, mode?, mapId?, slot?} (主机) / {sdp, heroId} (从机)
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

/** onEnd winner('player'|'enemy'|'draw') → 上报 result('win'|'lose'|'draw') */
function winRes(w: 'player' | 'enemy' | 'draw'): 'win' | 'lose' | 'draw' {
  return w === 'draw' ? 'draw' : w === 'player' ? 'win' : 'lose';
}

let host: P2pHost | null = null;
let client: P2pClient | null = null;
let hostNet: NetMatch | null = null;
let stopFlusher: (() => void) | null = null;
let panel: HTMLDivElement | null = null;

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

function closePanel(): void {
  panel?.classList.add('hidden');
  showOverlay('lobby', true);
}

function buildPanel(): HTMLDivElement {
  const d = document.createElement('div');
  d.id = 'p2p-panel';
  d.style.cssText = 'position:fixed;inset:0;z-index:400;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.55);';
  const box = document.createElement('div');
  box.style.cssText = 'width:min(92vw,560px);max-height:88vh;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:18px;background:var(--bg-surface,#141820);border:1px solid var(--border);clip-path:polygon(0 0,calc(100% - 14px) 0,100% 14px,100% 100%,0 100%);';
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
    closePanel();
  });
  head.appendChild(title);
  head.appendChild(close);

  // --- 公共: 模式 + 本机英雄 ---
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
    });
    modeRow.appendChild(b);
    return b;
  };
  mkModeBtn('1v1', '1v1').style.borderColor = 'var(--primary)';
  mkModeBtn('2v2', '2v2');

  let selfHero: HeroId = 'wuxiaojun';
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
      for (const o of heroRow.querySelectorAll('button')) o.style.borderColor = 'var(--border)';
      b.style.borderColor = 'var(--primary)';
    });
    heroRow.appendChild(b);
  }

  // --- 建房区 ---
  const hostSec = section('建房（本机当主机）');
  const hostOffer = textarea('复制此邀请发给好友', 3);
  const hostAnswer = textarea('粘贴好友的应答', 2);
  const btnHostOffer = actionBtn('生成邀请', () => void genHostOffer(mode, selfHero, hostOffer));
  const btnHostAccept = actionBtn('连接好友', () => void acceptHostAnswer(hostAnswer));
  const btnHostStart = actionBtn('开始对战', () => startHostMatch());
  btnHostStart.disabled = true;
  const hostStatus = statusLine();
  hostSec.append(hostOffer, rowWrap([btnHostOffer]), hostAnswer, rowWrap([btnHostAccept, btnHostStart]), hostStatus);

  // --- 加入区 ---
  const joinSec = section('加入（连好友主机）');
  const joinOffer = textarea('粘贴主机邀请', 3);
  const joinAnswer = textarea('复制此应答发给主机', 3);
  const btnJoin = actionBtn('生成应答', () => void genJoinAnswer(selfHero, joinOffer, joinAnswer));
  const joinStatus = statusLine();
  joinSec.append(joinOffer, rowWrap([btnJoin]), joinAnswer, joinStatus);

  box.append(head, modeRow, heroRow, hostSec, joinSec);
  d.appendChild(box);
  document.body.appendChild(d);
  // 点击遮罩关闭 (不点内容)
  d.addEventListener('click', (e) => {
    if (e.target === d) {
      teardown();
      closePanel();
    }
  });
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
function textarea(ph: string, rows: number): HTMLTextAreaElement {
  const ta = document.createElement('textarea');
  ta.placeholder = ph;
  ta.rows = rows;
  ta.style.cssText = 'width:100%;resize:none;font-family:var(--font-data);font-size:0.72rem;color:var(--text-primary);background:rgba(255,255,255,0.04);border:1px solid var(--border);padding:6px;';
  return ta;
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
function statusLine(): HTMLDivElement {
  const s = document.createElement('div');
  s.style.cssText = 'font-size:0.74rem;color:var(--text-muted);min-height:1.1em;';
  return s;
}

/** 建房: 生成 offer */
async function genHostOffer(mode: '1v1' | '2v2', heroId: HeroId, out: HTMLTextAreaElement): Promise<void> {
  try {
    teardown();
    host = new P2pHost({ mode, mapId: 'standard', selfHeroId: heroId, peerHeroIds: [] }, {
      onPeerOpen: (slot) => toast(`好友 ${slot} 已连接`),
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
    const offer = await host.createOfferForPeer(1);
    out.value = offer;
    // 广播房间到局域网列表 (设置页可实时看到; 心跳直至开始对局/关闭面板)
    broadcastLanRoom({
      id: `lan-${Date.now()}`,
      host: displayName(),
      mode,
      mapId: 'standard',
      heroId,
    });
    // 自动复制
    void navigator.clipboard?.writeText(offer).catch(() => { /* ignore */ });
  } catch (e) {
    toast(`建房失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function buildHostCallbacks() {
  // 主机对局结束: 个人视角上报 (match_end 同时经 onLocalState 注入 NetMatch → onEnd 双触发, 上报幂等由服务端按场次计)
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

/** 建房: 粘贴 answer 建立连接 */
async function acceptHostAnswer(inp: HTMLTextAreaElement): Promise<void> {
  if (!host) { toast('请先生成邀请'); return; }
  try {
    await host.acceptAnswer(1, inp.value);
    toast('连接已建立，可开始对战');
    const btn = panel?.querySelector('#p2p-host-start') as HTMLButtonElement | null;
    if (btn) btn.disabled = false;
  } catch (e) {
    toast(`连接失败: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 建房: 开局 */
function startHostMatch(): void {
  if (!host || !hostNet) { toast('未就绪'); return; }
  stopBroadcastLanRoom(); // 开局后房间从局域网列表消失 (对局中不可再加入)
  // 开始对局: 等本地 match_start (host.start 注入) → 走在线装配
  void hostNet.waitForMatchStart().then((info) => {
    panel?.classList.add('hidden');
    if (info.mode === '2v2') void startMatch2v2(info.mapId, info);
    else void startMatch(info.playerHeroId, info.mapId, 'online', info);
  });
  host.start();
}

/** 加入: 粘贴 offer 生成 answer */
async function genJoinAnswer(heroId: HeroId, inp: HTMLTextAreaElement, out: HTMLTextAreaElement): Promise<void> {
  try {
    teardown();
    client = new P2pClient(heroId, {
      onOpen: () => toast('已连接主机'),
      onClose: () => toast('与主机断开'),
    });
    const answer = await client.generateAnswer(inp.value);
    out.value = answer;
    void navigator.clipboard?.writeText(answer).catch(() => { /* ignore */ });
    // 从机渲染镜像: 复用 NetMatch (P2P transport)
    const net = NetMatch.createP2P(displayName(), buildClientCallbacks(), {
      connected: true,
      send: (msg) => client?.send(msg),
      close: () => client?.close(),
    });
    setCurrentNetMatch(net);
    client.onMessage((msg) => net.ingestS2C(msg));
    // 等主机开局 (match_start) → 在线装配
    void net.waitForMatchStart().then((info) => {
      // 从机视角: 1v1 红方 (槽 1); 2v2 由 info.me 决定 (bindTeam 内部设置)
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
  // 对局结束由 matchLoop/result 上报 — 这里只需连接状态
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

/** 从局域网房间列表加入: 打开面板并提示粘贴房主邀请 (房间列表与信令文本分离, 跨设备需手动传递邀请码) */
export function joinLanRoom(roomId: string): void {
  showP2pPanel();
  toast(`已选择房间 ${roomId} — 请好友复制邀请文本后粘贴到「加入」区`);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function teardownP2p(): void {
  teardown();
}
