// 音效系统 — Web Audio 合成 (无音频文件，零加载开销)
// 强反馈优先: 打击感靠「低频冲击 + 高频 tick + 噪声层」叠加
// 音量/静音配置存 localStorage，与设置界面联动

export type SoundType = 'click' | 'attack' | 'hit' | 'skill' | 'kill' | 'countdown' | 'go' | 'victory' | 'defeat';
/** 音效主题: classic=现有 9 音原样保留 / new=完全重做 (默认) */
export type SoundTheme = 'classic' | 'new';

const LS_VOL = 'yjh-volume';
const LS_MUTE = 'yjh-mute';
const LS_THEME = 'yjh-sound-theme';

class SoundManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private _volume = 0.8;
  private _muted = false;
  private _noiseBuf: AudioBuffer | null = null;
  private _theme: SoundTheme;

  constructor() {
    // 注意: localStorage 无键时 getItem 返回 null, Number(null) === 0 会被误判为音量 0 → 无声
    const raw = localStorage.getItem(LS_VOL);
    if (raw !== null) {
      const v = Number(raw);
      if (!Number.isNaN(v) && v >= 0 && v <= 1) this._volume = v;
    }
    this._muted = localStorage.getItem(LS_MUTE) === '1';
    this._theme = localStorage.getItem(LS_THEME) === 'classic' ? 'classic' : 'new'; // 默认新版 (可切回经典)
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
      // v0.92.1: 全局低通滤波 — 振荡器(square/sawtooth)谐波丰富, 无滤波直通扬声器是「刺耳」主因;
      // 8kHz 低通削掉刺耳高频尖峰, 保留听感厚度 (两主题共用, 经典略软化同样受益)
      const masterFilter = this.ctx.createBiquadFilter();
      masterFilter.type = 'lowpass';
      masterFilter.frequency.value = 8000;
      this.master.connect(masterFilter).connect(this.ctx.destination);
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

  get theme(): SoundTheme { return this._theme; }

  /** 切换音效主题 (设置页调用; 持久化, 实时生效) */
  setTheme(theme: SoundTheme): void {
    this._theme = theme;
    localStorage.setItem(LS_THEME, theme);
  }

  play(type: SoundType): void {
    if (!this.ctx || !this.master || this._muted) return;
    this.resume();
    if (this._theme === 'classic') this.playClassic(type);
    else this.playNew(type);
  }

  /** classic 音效: 现有 9 音原样保留 (零改动, 保证老玩家听感完全一致) */
  private playClassic(type: SoundType): void {
    const t = this.ctx!.currentTime;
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

  /**
   * 新版音效: 9 音完全重做 (2026-08-10 用户验收定稿, 全新创作, 不参考旧音色结构)
   * 设计取向: 打击感更重 (更低低频/更亮高频) + 技能威能感 + 击杀爽快 + 结算电影感
   * 纯 WebAudio 合成 (tone/slide/noise), 零音频文件
   */
  private playNew(type: SoundType): void {
    const t = this.ctx!.currentTime;
    switch (type) {
      case 'click':
        // 原创式 UI 点击: 主音高方波(脆) + 八度泛音(晶亮) + 高频噪声瞬态(嗒)
        this.tone(1320, 0.04, 'square', 0.26, t);
        this.tone(2640, 0.06, 'sine', 0.14, t);
        this.noise(0.02, 0.18, 7000, t);
        break;
      case 'attack':
        // 原创式普攻「啪」: 低方波下滑冲击 + 高频刺 + 中/高双噪声 + 超低体感
        this.slide(240, 90, 0.07, 'square', 0.5, t);
        this.tone(60, 0.12, 'sine', 0.5, t);
        this.tone(1500, 0.035, 'sine', 0.16, t);
        this.noise(0.05, 0.42, 4000, t);
        this.noise(0.06, 0.22, 1400, t);
        break;
      case 'hit':
        // 原创式受击: 更低的双低频砸击 + 骨裂中频 + 低频噪声体 + 高频擦响
        this.tone(58, 0.22, 'sine', 0.95, t);
        this.tone(34, 0.32, 'sine', 0.7, t);
        this.tone(210, 0.05, 'square', 0.2, t);
        this.noise(0.14, 0.55, 800, t);
        this.noise(0.05, 0.35, 4200, t);
        break;
      case 'skill':
        // 原创式大招: 双锯齿错时大滑升(威能+厚度) + 金属谐波 + 空气高频 + 噪声爆发
        this.slide(140, 1800, 0.3, 'sawtooth', 0.45, t);
        this.slide(280, 2400, 0.24, 'sawtooth', 0.22, t + 0.06);
        this.tone(1800, 0.16, 'square', 0.2, t + 0.08);
        this.tone(3600, 0.12, 'sine', 0.1, t + 0.12);
        this.noise(0.28, 0.35, 2400, t);
        break;
      case 'kill':
        // 原创式击杀「哒哒哒叮」: 三音密集上行(50ms 间隔) + C6 亮尾 + 根音 + 双噪声
        this.tone(523, 0.06, 'square', 0.42, t);
        this.tone(659, 0.06, 'square', 0.42, t + 0.05);
        this.tone(784, 0.06, 'square', 0.42, t + 0.1);
        this.tone(1046, 0.22, 'triangle', 0.5, t + 0.15);
        this.tone(262, 0.28, 'sine', 0.55, t);
        this.noise(0.12, 0.32, 5200, t);
        this.noise(0.1, 0.22, 1800, t);
        break;
      case 'countdown':
        // 原创式倒计时: 高方波主音 + 更高亮层 + 回声次音(紧凑双嗒)
        this.tone(880, 0.05, 'square', 0.28, t);
        this.tone(1320, 0.03, 'square', 0.14, t);
        this.tone(880, 0.05, 'sine', 0.16, t + 0.04);
        break;
      case 'go':
        // 原创式开局号角: 双锯齿错峰大冲 + 着陆方波击打 + 噪声冲刺
        this.slide(300, 1200, 0.18, 'sawtooth', 0.42, t);
        this.slide(450, 1600, 0.18, 'sawtooth', 0.3, t + 0.02);
        this.tone(1200, 0.12, 'square', 0.26, t + 0.18);
        this.noise(0.3, 0.34, 3000, t);
        break;
      case 'victory':
        // 原创式胜利: 低音双根(气势) + 宽大调琶音 + 高频闪耀 C7 + 高低双噪声
        this.tone(131, 1.2, 'sine', 0.65, t);   // C3 根音
        this.tone(262, 0.9, 'sine', 0.35, t);   // C4 八度加厚
        this.tone(523, 0.12, 'square', 0.32, t);
        this.tone(659, 0.12, 'square', 0.32, t + 0.1);
        this.tone(784, 0.12, 'square', 0.32, t + 0.2);
        this.tone(1046, 0.2, 'triangle', 0.4, t + 0.3);
        this.tone(1319, 0.5, 'triangle', 0.36, t + 0.42);
        this.tone(2093, 0.35, 'sine', 0.1, t + 0.4); // C7 空气闪耀
        this.noise(0.55, 0.3, 4000, t);
        this.noise(0.3, 0.15, 900, t);           // 低频大气铺垫
        break;
      case 'defeat':
        // 原创式失败: 更沉双根 + 小调下行 + 沉底滑音 + 低频噪声收尾
        this.tone(110, 1.4, 'sine', 0.62, t);   // A2
        this.tone(55, 1.4, 'sine', 0.4, t);     // A1 极低 sub
        this.tone(440, 0.16, 'triangle', 0.32, t);
        this.tone(349, 0.16, 'triangle', 0.32, t + 0.16);
        this.tone(294, 0.24, 'sine', 0.34, t + 0.32);
        this.tone(220, 0.6, 'sine', 0.38, t + 0.5);
        this.slide(220, 110, 0.5, 'sine', 0.3, t + 0.7); // 沉到底
        this.noise(0.5, 0.22, 500, t + 0.1);
        break;
    }
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, at: number): void {
    if (!this.ctx || !this.master) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    // v0.92.1: 3ms attack 平滑 (从近 0 指数起) — 消高频信号瞬间开关的咔嗒/刺耳
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.003);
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
    // v0.92.1: 3ms attack 平滑 (消咔嗒)
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.003);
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
