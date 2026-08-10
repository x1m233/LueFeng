import * as Tone from 'tone';

export type SoundType = 'click' | 'attack' | 'hit' | 'skill' | 'kill' | 'countdown' | 'go' | 'victory' | 'defeat' | 'footstep';
export type SoundTheme = 'classic' | 'new';

const LS_VOL = 'yjh-sound-vol';
const LS_MUTE = 'yjh-sound-mute';
const LS_THEME = 'yjh-sound-theme';

/** 新版素材音 (public/assets/sfx/, CC0 Kenney) */
const SFX: Array<[string, string]> = [
  ['click1', 'click1.ogg'],
  ['genericLight', 'impactGeneric_light_000.ogg'],
  ['metalMedium', 'impactMetal_medium_000.ogg'],
  ['metalLight', 'impactMetal_light_000.ogg'],
  ['metalHeavy', 'impactMetal_heavy_000.ogg'],
  ['bellHeavy', 'impactBell_heavy_000.ogg'],
  ['footstep', 'footstep_concrete_000.ogg'],
];

class SoundManager {
  // ===== classic 原路径 (v0.91-0.92 手搓合成, 零改动保留) =====
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private _noiseBuf: AudioBuffer | null = null;

  // ===== 新版混合路线 (Tone.js: 素材 Player + 效果链 + 合成器) =====
  private _toneReady = false;
  /** 效果链输入汇流点: 各声源 → chainIn → Compressor → EQ → Reverb → Limiter → outGain → destination */
  private chainIn: Tone.Gain | null = null;
  /** 主音量节点 (链尾, 音量/静音联动) */
  private outGain: Tone.Gain | null = null;
  private players = new Map<string, Tone.Player>();

  private _volume = 0.8;
  private _muted = false;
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
    if (this.outGain) this.outGain.gain.value = this._muted ? 0 : this._volume;
  }

  get muted(): boolean { return this._muted; }
  set muted(m: boolean) {
    this._muted = m;
    localStorage.setItem(LS_MUTE, m ? '1' : '0');
    if (this.master) this.master.gain.value = m ? 0 : this._volume;
    if (this.outGain) this.outGain.gain.value = m ? 0 : this._volume;
  }

  /** 初始化音频 (必须在用户手势中调用, 移动端才能解锁); 经典路径 + Tone 链同时就绪 */
  init(): void {
    if (this.ctx) {
      this.resume(); // 已创建但可能被浏览器挂起，趁机恢复
    } else {
      try {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this._muted ? 0 : this._volume;
        // v0.92.1: 全局低通滤波 — 振荡器(square/sawtooth)谐波丰富, 无滤波直通扬声器是「刺耳」主因
        const masterFilter = this.ctx.createBiquadFilter();
        masterFilter.type = 'lowpass';
        masterFilter.frequency.value = 8000;
        this.master.connect(masterFilter).connect(this.ctx.destination);
        this.resume(); // 手势中立即解锁 (iOS/移动端关键)
      } catch {
        /* 不支持 Web Audio: 静默 */
      }
    }
    void this._initTone();
  }

  /** 新版 Tone 路线: 效果链 + 素材预载 (50KB, 毫秒级无感知); 素材 fetch 最先发, 链构建不依赖解锁 */
  private async _initTone(): Promise<void> {
    if (this._toneReady) return;
    try {
      // 1. 素材预载 (Player 构造即 fetch; CC0 6 个 ~50KB)
      for (const [name, file] of SFX) {
        const p = new Tone.Player(`/assets/sfx/${file}`);
        p.autostart = false;
        this.players.set(name, p);
      }
      // 2. 效果链: Compressor(防爆) → EQ(去刺) → Reverb(空间) → Limiter(限幅) → 主音量 → 输出
      const comp = new Tone.Compressor(-18, 1.5); // v0.93.1: attack 4→1.5ms 更抓瞬态 (打击更跟手)
      const eqLp = new Tone.Filter(6000, 'lowpass'); // 去刺: 削 6kHz 以上尖峰 (v0.94.1 10k→6k, 挡高频方波谐波/亮噪声)
      const eqHp = new Tone.Filter(30, 'highpass');   // 去次声
      const rev = new Tone.Reverb({ decay: 1.1, wet: 0.18 }); // 全局轻微混响 (空间质感)
      const lim = new Tone.Limiter(-1);               // 安全限幅
      this.outGain = new Tone.Gain(this._muted ? 0 : this._volume);
      this.chainIn = new Tone.Gain(1);
      this.chainIn.chain(comp, eqLp, eqHp, rev, lim, this.outGain, Tone.Destination);
      // 3. 解锁 (await 确保 Tone.now() 时间轴正常; 真机总在用户手势后调用)
      await Tone.start();
      // 素材接线: click 走 dry 特快通道 (不过 Reverb/Compressor, 保瞬态清脆); 其余走全链
      for (const [name, p] of this.players) {
        p.connect(name === 'click1' ? this.outGain : this.chainIn);
      }
      this._toneReady = true;
    } catch {
      /* Tone 不可用: 新版静默, 经典路径不受影响 */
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
    if (this._muted) return;
    if (this._theme === 'classic') {
      if (!this.ctx || !this.master) return;
      this.resume();
      this.playClassic(type);
    } else {
      if (!this._toneReady || !this.chainIn) return;
      this.playNew(type);
    }
  }

  /** classic 音效: 现有 9 音原样保留 (零改动, 保证老玩家听感完全一致) */
  private playClassic(type: SoundType): void {
    const t = this.ctx!.currentTime;
    switch (type) {
      case 'click':
        // UI 按钮: 短促清脆
        this.tone(1000, 0.045, 'square', 0.22, t);
        break;
      case 'footstep':
        // 微弱脚步声 (手搓): 短促低频下滑 + 低通噪声叠层, 音量低
        this.slide(95, 55, 0.09, 'sine', 0.18, t);
        this.noise(0.06, 0.08, 300, t);
        break;
    }
  }

  /**
   * 新版音效 (混合路线 v0.93): 真实素材 (CC0 Kenney) + Tone.js 效果链 + Tone 合成器
   * - click/attack/hit: 素材直接播 (detune 变化避免同质化)
   * - skill/kill: 重金属素材叠层 + 合成亮尾 + 混响
   * - countdown/go/victory/defeat: Tone 合成器 (音乐性音源, 素材包没有)
   * 全链路 Compressor → EQ(去刺) → Reverb → Limiter, 不刺耳不爆音
   */
  private playNew(type: SoundType): void {
    const t = Tone.now();
    switch (type) {
      case 'click':
        // v0.93.1: click 特快通道 — 绕过效果链钝化, 即时播放, 裁剪素材起音段, 连点零延迟
        this.clickNow();
        break;
      case 'footstep':
        // 微弱脚步声: 素材降音高 + 明显低于其他音效 (vol 0.25 ≈ -12dB)
        this.sample('footstep', t, 0.25, -85);
        break;
    }
  }

  private _lastPlay = new Map<string, number>();

  /** click 特快播放 (v0.93.1): 不走 sample 的防断言延迟; 裁剪素材弱起音段 (offset), 连点即点即响 */
  private clickNow(): void {
    const p = this.players.get('click1');
    if (!p) return;
    p.playbackRate = 1;
    p.volume.value = 0; // 0dB 原样
    // 单调递增下限 5ms (防同 tick 连点触发 Tone 时间轴断言; 人耳无感)
    const when = Math.max(Tone.now(), (this._lastPlay.get('click1') ?? 0) + 0.005);
    this._lastPlay.set('click1', when);
    // offset 0.015s: 跳过 Kenney 素材前段弱起音, 让「啪」更靠前
    try {
      p.start(when, 0.015);
    } catch {
      p.start(when); // 素材过短/异常则原样播
    }
  }

  /** 播放素材 (Player playbackRate 做音高变化, cents→rate; 未预载完成则静默; per-Player 时间递增防断言) */
  private sample(name: string, at: number, vol: number, cents: number): void {
    const p = this.players.get(name);
    if (!p) return;
    p.playbackRate = Math.pow(2, cents / 1200);
    p.volume.value = 20 * Math.log10(Math.max(vol, 0.001));
    // v0.93.1: 去掉强制 +0.002 延迟; 仅保留同素材连发的防断言下限 (attack/hit 等不同素材互不干扰)
    const safe = Math.max(at, (this._lastPlay.get(name) ?? 0) + 0.012);
    this._lastPlay.set(name, safe);
    p.start(safe); // 同素材连发 (如 footstep 快速移动) 时间递增, 不触发 Tone 时间轴断言
  }

  /** Tone 合成单音 (快起 + 指数衰减包络, 一次性实例用完销毁) */
  playSkill(_skillId: string): void {
    // 静默: 英雄技能音效已按用户要求全部移除
  }

  // ===== 以下为 classic 原路径手搓合成 (保留, 供 playClassic 使用) =====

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
