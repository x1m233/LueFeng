// 音效系统 — Web Audio 合成 (无音频文件，零加载开销)
// 强反馈优先: 打击感靠「低频冲击 + 高频 tick + 噪声层」叠加
// 音量/静音配置存 localStorage，与设置界面联动

export type SoundType = 'click' | 'attack' | 'hit' | 'skill' | 'kill' | 'countdown' | 'go' | 'victory' | 'defeat';

const LS_VOL = 'yjh-volume';
const LS_MUTE = 'yjh-mute';

class SoundManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private _volume = 0.8;
  private _muted = false;
  private _noiseBuf: AudioBuffer | null = null;

  constructor() {
    // 注意: localStorage 无键时 getItem 返回 null, Number(null) === 0 会被误判为音量 0 → 无声
    const raw = localStorage.getItem(LS_VOL);
    if (raw !== null) {
      const v = Number(raw);
      if (!Number.isNaN(v) && v >= 0 && v <= 1) this._volume = v;
    }
    this._muted = localStorage.getItem(LS_MUTE) === '1';
  }

  get volume(): number { return this._volume; }
  set volume(v: number) {
    this._volume = Math.max(0, Math.min(1, v));
    localStorage.setItem(LS_VOL, String(this._volume));
    if (this.master) this.master.gain.value = this._muted ? 0 : this._volume;
  }

  get muted(): boolean { return this._muted; }
  set muted(m: boolean) {
    this._muted = m;
    localStorage.setItem(LS_MUTE, m ? '1' : '0');
    if (this.master) this.master.gain.value = m ? 0 : this._volume;
  }

  /** 初始化音频上下文 (必须在用户手势中调用，移动端才能解锁音频) */
  init(): void {
    if (this.ctx) {
      this.resume(); // 已创建但可能被浏览器挂起，趁机恢复
      return;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this._muted ? 0 : this._volume;
      this.master.connect(this.ctx.destination);
      this.resume(); // 手势中立即解锁 (iOS/移动端关键)
    } catch {
      /* 不支持 Web Audio: 静默 */
    }
  }

  /** 恢复挂起的音频上下文 (仅用户手势中调用有效) */
  private resume(): void {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  play(type: SoundType): void {
    if (!this.ctx || !this.master || this._muted) return;
    this.resume();
    const t = this.ctx.currentTime;
    switch (type) {
      case 'click':
        // UI 按钮: 短促清脆
        this.tone(1000, 0.045, 'square', 0.22, t);
        break;
      case 'attack':
        // 普攻命中: 低音冲击 + 高频 tick + 噪声爆破
        this.tone(170, 0.09, 'sine', 0.55, t);
        this.tone(920, 0.05, 'square', 0.28, t);
        this.noise(0.07, 0.32, 2400, t);
        break;
      case 'hit':
        // 受击: 重低频冲击 (双低音叠加) + 中频噪声
        this.tone(80, 0.16, 'sine', 0.78, t);
        this.tone(52, 0.24, 'sine', 0.55, t);
        this.noise(0.12, 0.5, 1200, t);
        break;
      case 'skill':
        // 技能释放: 上升滑音 + 噪声扫过
        this.slide(280, 900, 0.2, 'sawtooth', 0.35, t);
        this.noise(0.18, 0.3, 1400, t);
        break;
      case 'kill':
        // 击杀: 三音上行和声 + 低音根音
        this.tone(523, 0.1, 'square', 0.38, t);
        this.tone(659, 0.1, 'square', 0.38, t + 0.08);
        this.tone(784, 0.2, 'triangle', 0.45, t + 0.16);
        this.tone(262, 0.28, 'sine', 0.5, t);
        break;
      case 'countdown':
        this.tone(520, 0.09, 'square', 0.35, t);
        break;
      case 'go':
        this.tone(784, 0.12, 'triangle', 0.5, t);
        this.tone(1046, 0.2, 'triangle', 0.45, t + 0.08);
        this.noise(0.22, 0.25, 3200, t);
        break;
      case 'victory':
        // 胜利主题 (终结演出定格): 大调上行琶音 + 低音根音 + 噪声爆裂
        this.tone(131, 1.0, 'sine', 0.6, t);        // 根音 C3
        this.tone(523, 0.16, 'square', 0.32, t);     // C5
        this.tone(659, 0.16, 'square', 0.32, t + 0.14); // E5
        this.tone(784, 0.2, 'triangle', 0.4, t + 0.28); // G5
        this.tone(1046, 0.5, 'triangle', 0.42, t + 0.44); // C6
        this.noise(0.5, 0.28, 3600, t);
        break;
      case 'defeat':
        // 失败主题 (终结演出定格): 小调下行 + 低沉收尾
        this.tone(110, 1.1, 'sine', 0.55, t);        // 根音 A2
        this.tone(440, 0.2, 'triangle', 0.34, t);     // A4
        this.tone(349, 0.2, 'triangle', 0.34, t + 0.16); // F4
        this.tone(294, 0.3, 'sine', 0.36, t + 0.32);  // D4
        this.tone(220, 0.55, 'sine', 0.34, t + 0.5);  // A3 沉底
        break;
    }
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, at: number): void {
    if (!this.ctx || !this.master) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    osc.connect(g).connect(this.master);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  private slide(f0: number, f1: number, dur: number, type: OscillatorType, gain: number, at: number): void {
    if (!this.ctx || !this.master) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, at);
    osc.frequency.exponentialRampToValueAtTime(f1, at + dur);
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    osc.connect(g).connect(this.master);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  /** 白噪声 (经低通滤波，用于打击/爆破感) */
  private noise(dur: number, gain: number, filterFreq: number, at: number): void {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    if (!this._noiseBuf || this._noiseBuf.length !== len) {
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this._noiseBuf = buf;
    }
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFreq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    src.connect(filter).connect(g).connect(this.master);
    src.start(at);
    src.stop(at + dur + 0.02);
  }
}

export const sound = new SoundManager();
