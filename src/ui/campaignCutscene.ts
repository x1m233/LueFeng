// 战役过场演出 (工单-战役模式过场-AI4-20260810): AI-4 过场/演出域
// 对白驱动 + 立绘转场 + 镜头(推近/拉远) + 跳过 — 复用 AI-1 对白框 DOM (campaign-dialog)
// 铁律: 只 transform/opacity (无 reflow); 全一次性时序 (无长循环, 防电池/发热); 结束时回调 onDone 进下一节点
// 接入: campaign.ts story 分支 playCutscene(node, () => advanceFrom(node))
import type { CampaignNode } from '../campaign/chapter1';
import { campaignScript } from '../campaign/scripts';
import { sound } from '@engine/SoundManager';
import './campaignCutscene.css';

/** 镜头指令: 英雄句推近特写 / 旁白句拉远全景 (按说话人自动推导, 不改 AI-3 数据契约) */
const NARRATOR = '旁白';
/** 长按跳过阈值 (ms) */
const LONG_PRESS_SKIP = 800;
/** 立绘转场淡出时长 (ms) */
const PORTRAIT_FADE = 260;

interface CutsceneState {
  lines: { speaker: string; text: string; portrait?: string }[];
  idx: number;
  onDone: () => void;
  lastSpeaker: string;
  longPressTimer: number | null;
}

let active: CutsceneState | null = null;

/** 播放一段过场对白 (复用 AI-1 对白框 overlay), 全部推进/跳过由本模块接管 */
export function playCutscene(node: CampaignNode, onDone: () => void): void {
  const overlay = document.getElementById('campaign-dialog');
  const speaker = document.getElementById('cd-speaker');
  const text = document.getElementById('cd-text');
  if (!overlay || !speaker || !text) {
    onDone();
    return;
  }
  // 防御: 演出中不重入
  if (active) return;

  const script = campaignScript(node.storyId ?? '');
  const lines = script?.lines ?? [{ speaker: '旁白', text: `（剧情待补充：${node.storyId ?? node.id}）` }];
  active = { lines, idx: 0, onDone, lastSpeaker: '', longPressTimer: null };

  overlay.classList.remove('hidden');
  overlay.classList.add('cc-active');
  renderLine();
  bindInput();
}

/** 渲染当前句: 立绘转场 (说话人切换才转场) + 镜头 (旁白拉远 / 英雄推近) */
function renderLine(): void {
  const st = active;
  if (!st) return;
  const line = st.lines[st.idx];
  const overlay = document.getElementById('campaign-dialog');
  const speaker = document.getElementById('cd-speaker');
  const text = document.getElementById('cd-text');
  if (!overlay || !speaker || !text) return;

  speaker.textContent = line.speaker;
  text.textContent = line.text;

  const portrait = document.getElementById('cd-portrait') as HTMLImageElement | null;
  const isNarrator = line.speaker === NARRATOR;
  // 镜头: 旁白句拉远全景, 英雄句推近特写
  overlay.classList.toggle('cc-shot-wide', isNarrator);
  overlay.classList.toggle('cc-shot-close', !isNarrator);

  // 立绘: 旁白无立绘; 英雄句说话人切换时 淡出→换图→滑入
  if (!portrait) return;
  if (isNarrator) {
    portrait.classList.add('cc-portrait-out');
    window.setTimeout(() => {
      portrait.style.visibility = 'hidden';
      portrait.classList.remove('cc-portrait-out');
    }, PORTRAIT_FADE);
    st.lastSpeaker = '';
    return;
  }
  if (line.portrait && st.lastSpeaker !== line.speaker) {
    portrait.classList.add('cc-portrait-out');
    window.setTimeout(() => {
      portrait.style.visibility = 'hidden';
      portrait.classList.remove('cc-portrait-out');
      portrait.src = line.portrait ?? '';
      portrait.style.visibility = 'visible';
      portrait.classList.remove('cc-portrait-in');
      void portrait.offsetWidth; // 强制重排让动画生效
      portrait.classList.add('cc-portrait-in');
    }, PORTRAIT_FADE);
    st.lastSpeaker = line.speaker;
  }
}

/** 推进下一句; 播完 → 清理 + onDone (进下一节点) */
function advance(): void {
  const st = active;
  if (!st) return;
  st.idx++;
  if (st.idx >= st.lines.length) {
    finish();
    return;
  }
  renderLine();
}

/** 跳过本段过场 → 直接结束 */
function skip(): void {
  finish();
}

/** 结束: 清理事件 + 隐藏 overlay + 回调 onDone */
function finish(): void {
  const st = active;
  if (!st) return;
  active = null;
  unbindInput(st);
  const overlay = document.getElementById('campaign-dialog');
  if (overlay) {
    overlay.classList.add('hidden');
    overlay.classList.remove('cc-active', 'cc-shot-wide', 'cc-shot-close');
  }
  st.onDone();
}

/** 绑定输入: 点击推进 (跳过按钮独立) + 键盘推进 + 长按跳过 (一次性, finish 时移除) */
function bindInput(): void {
  const overlay = document.getElementById('campaign-dialog');
  if (!overlay) return;
  const st = active;
  if (!st) return;

  overlay.addEventListener('click', onOverlayClick);
  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointerup', onPointerUp);
  overlay.addEventListener('pointercancel', onPointerUp);
  overlay.addEventListener('pointerleave', onPointerUp);
  document.addEventListener('keydown', onKeyDown);
}

function unbindInput(st: CutsceneState): void {
  const overlay = document.getElementById('campaign-dialog');
  if (overlay) {
    overlay.removeEventListener('click', onOverlayClick);
    overlay.removeEventListener('pointerdown', onPointerDown);
    overlay.removeEventListener('pointerup', onPointerUp);
    overlay.removeEventListener('pointercancel', onPointerUp);
    overlay.removeEventListener('pointerleave', onPointerUp);
  }
  document.removeEventListener('keydown', onKeyDown);
  if (st.longPressTimer !== null) {
    window.clearTimeout(st.longPressTimer);
    st.longPressTimer = null;
  }
}

function onOverlayClick(e: MouseEvent): void {
  if ((e.target as HTMLElement)?.id === 'cd-skip') {
    // 跳过按钮: AI-1 在 initCampaignUI 已绑定 closeDialog (隐藏), 此处补跳过结束
    sound.play('click');
    skip();
    return;
  }
  sound.play('click');
  advance();
}

function onKeyDown(e: KeyboardEvent): void {
  // 空格/回车/右方向 → 推进
  if (e.code === 'Space' || e.code === 'Enter' || e.code === 'ArrowRight') {
    e.preventDefault();
    advance();
  } else if (e.code === 'Escape') {
    e.preventDefault();
    skip();
  }
}

/** 长按 800ms 跳过 (工单: 长按/按钮跳过本段过场) */
function onPointerDown(): void {
  const st = active;
  if (!st) return;
  st.longPressTimer = window.setTimeout(() => skip(), LONG_PRESS_SKIP);
}

function onPointerUp(): void {
  const st = active;
  if (!st) return;
  if (st.longPressTimer !== null) {
    window.clearTimeout(st.longPressTimer);
    st.longPressTimer = null;
  }
}
