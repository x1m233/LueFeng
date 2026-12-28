// AI-1 独占 (ADR-0006): BGM 控制 (自 src/main.ts 纯搬移, 拆分瘦身工单 v0.90.0)
// 独立模块: 结算/终结演出(result) 与 大厅/设置(lobby/settings) 共用, 避免 result↔lobby 循环依赖
import { getIntroBgm } from '@ui/intro';

/** v0.68.4→v0.69: 进入/回到大厅 → 开场曲与大厅曲 crossfade (intro.ts fadeToLobby 统一处理开关/降级) */
export function resumeLobbyBgm(): void {
  getIntroBgm()?.fadeToLobby();
}

/** v0.68.6: 音乐设置 localStorage — 大厅播放开关(默认开) / 音乐音量(0~100, 默认 80) */
export const BGM_LOBBY_KEY = 'yjh-bgm-lobby';
const BGM_VOL_KEY = 'yjh-bgm-volume';
/** v0.69.3: 大厅专属音乐开关 (测试版, 默认关 — 关=开场曲延续, 开=进大厅播专属音乐+crossfade) */
export const LOBBY_BGM_KEY = 'yjh-lobby-bgm';
/** v0.69.7: 音乐流式传输开关 (默认关 — 关=完整版单文件循环, 开=分段流式) */
export const LOBBY_STREAM_KEY = 'yjh-lobby-stream';

export function readBgmLobby(): string {
  return localStorage.getItem(BGM_LOBBY_KEY) ?? '1';
}

export function readLobbyBgm(): string {
  return localStorage.getItem(LOBBY_BGM_KEY) ?? '0'; // 音乐风格: '0'=风格1(开场曲延续) / '1'=风格2(大厅专属音乐); 默认风格1
}

export function readLobbyStream(): string {
  return localStorage.getItem(LOBBY_STREAM_KEY) ?? '0'; // 默认关=完整版
}

export function readBgmVolume(): number {
  const v = Number(localStorage.getItem(BGM_VOL_KEY));
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : 80;
}

/** 应用音乐音量 (设置页滑杆实时调用; 持久化 + 同步 BGM) */
export function applyBgmVolume(v: number): void {
  localStorage.setItem(BGM_VOL_KEY, String(v));
  getIntroBgm()?.setVolume(v / 100);
}
