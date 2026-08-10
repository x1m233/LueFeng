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
      case 'attack':
        // 普攻命中: 轻冲击素材降音高 (更「实」)
        this.sample('genericLight', t, 1, -250);
        break;
      case 'hit':
        // 受击: 中金属冲击素材
        this.sample('metalMedium', t, 1, 0);
        break;
      case 'skill':
        // 技能: 重金属冲击 + 钟声叠层 (错 30ms)
        this.sample('metalHeavy', t, 1, 0);
        this.sample('bellHeavy', t + 0.03, 0.9, 150);
        break;
      case 'kill':
        // 击杀: 重金属冲击 + 合成亮尾「叮」(C6)
        this.sample('metalHeavy', t, 1, -80);
        this.note(1046, 0.25, 'triangle', 0.45, t + 0.05);
        break;
      case 'countdown':
        // 倒计时: 高方波主音 + 更高亮层 + 回声次音 (v0.94.1: 880 方波→triangle 去刺)
        this.note(880, 0.05, 'triangle', 0.28, t);
        this.note(1320, 0.03, 'triangle', 0.14, t); // 1kHz 上仅 triangle
        this.note(880, 0.05, 'sine', 0.16, t + 0.04);
        break;
      case 'go':
        // 开局号角: 双锯齿错峰大冲 + 着陆击打 (v0.94.1: 锯齿/方波→triangle 去刺)
        this.sweep(300, 1200, 0.18, 'triangle', 0.42, t);
        this.sweep(450, 1600, 0.18, 'triangle', 0.3, t + 0.02);
        this.note(1200, 0.12, 'triangle', 0.26, t + 0.18);
        break;
      case 'victory':
        // 胜利: 低音双根(气势) + 宽大调琶音 + 高频闪耀 (v0.94.1: 琶音方波→triangle 去刺)
        this.note(131, 1.2, 'sine', 0.65, t);   // C3 根音
        this.note(262, 0.9, 'sine', 0.35, t);   // C4 八度加厚
        this.note(523, 0.12, 'triangle', 0.32, t);
        this.note(659, 0.12, 'triangle', 0.32, t + 0.1);
        this.note(784, 0.12, 'triangle', 0.32, t + 0.2);
        this.note(1046, 0.2, 'triangle', 0.4, t + 0.3);
        this.note(1319, 0.5, 'triangle', 0.36, t + 0.42);
        this.note(2093, 0.35, 'sine', 0.1, t + 0.4); // 空气闪耀
        break;
      case 'defeat':
        // 失败: 沉双根 + 小调下行 + 沉底滑音
        this.note(110, 1.4, 'sine', 0.62, t);   // A2
        this.note(55, 1.4, 'sine', 0.4, t);     // A1 极低 sub
        this.note(440, 0.16, 'triangle', 0.32, t);
        this.note(349, 0.16, 'triangle', 0.32, t + 0.16);
        this.note(294, 0.24, 'sine', 0.34, t + 0.32);
        this.sweep(220, 110, 0.5, 'sine', 0.3, t + 0.7); // 沉到底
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
    p.start(safe); // 同素材连发 (如 skill+kill 共用 metalHeavy) 时间递增, 不触发 Tone 时间轴断言
  }

  /** Tone 合成单音 (快起 + 指数衰减包络, 一次性实例用完销毁) */
  private note(freq: number, dur: number, type: OscillatorType, gain: number, at: number): void {
    if (!this.chainIn) return;
    const s = new Tone.Synth({
      oscillator: { type },
      envelope: { attack: 0.003, decay: Math.max(dur, 0.05), sustain: 0, release: 0.05 },
    });
    const g = new Tone.Gain(gain);
    s.connect(g).connect(this.chainIn);
    s.triggerAttackRelease(freq, dur, at);
    setTimeout(() => { s.dispose(); g.dispose(); }, (dur + 0.4) * 1000);
  }

  /** Tone 合成滑音 (频率指数渐变) */
  private sweep(f0: number, f1: number, dur: number, type: OscillatorType, gain: number, at: number): void {
    if (!this.chainIn) return;
    const osc = new Tone.Oscillator(f0, type);
    const g = new Tone.Gain(0.0001);
    osc.connect(g).connect(this.chainIn);
    osc.frequency.exponentialRampToValueAtTime(f1, at + dur);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    osc.start(at);
    osc.stop(at + dur + 0.05);
    setTimeout(() => { osc.dispose(); g.dispose(); }, (dur + 0.4) * 1000);
  }

  /** Tone 噪声层 (低通滤波, 一次性实例用完销毁) */
  private noiseTone(dur: number, gain: number, filterFreq: number, at: number): void {
    if (!this.chainIn) return;
    const n = new Tone.Noise('white');
    const f = new Tone.Filter(filterFreq, 'lowpass');
    const g = new Tone.Gain(0.0001);
    n.connect(f).connect(g).connect(this.chainIn);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    n.start(at);
    n.stop(at + dur + 0.05);
    setTimeout(() => { n.dispose(); f.dispose(); g.dispose(); }, (dur + 0.4) * 1000);
  }

  /**
   * 技能专属音效 (v0.93.0): 每技能独有, 走 Tone 合成 + 素材 (classic 主题下技能音同样专属)
   * 由 main.ts 事件流 skillId 驱动; 无匹配 skillId 时静默 (主调方保证有值)
   */
  playSkill(skillId: string): void {
    if (this._muted) return;
    if (!this._toneReady || !this.chainIn) return;
    const t = Tone.now();
    // v0.94.1 去刺铁律: 1kHz 以上仅 sine/triangle; 方波/锯齿 ≤300Hz; 噪声 ≤2500Hz; 每音 ≤2 层; gain ≤0.5; 素材优先
    switch (skillId) {
      case 'wj-s1': // 掠影疾冲: 冲刺呼啸 (triangle 上滑 + 低频风噪声)
        this.sweep(400, 1200, 0.22, 'triangle', 0.3, t);
        this.noiseTone(0.2, 0.1, 1800, t);
        break;
      case 'wj-s2': // 瞬锋淬势: 火刃摩擦 (金属素材 + 低频 triangle 刃鸣)
        this.sample('metalMedium', t, 1, -60);
        this.note(500, 0.15, 'triangle', 0.28, t + 0.01);
        break;
      case 'wj-ult': // 蚀骨羁敌: 烈焰爆发 (双低频 sine 重砸)
        this.note(58, 0.25, 'sine', 0.5, t);
        this.note(34, 0.3, 'sine', 0.4, t);
        break;
      case 'zx-s1': // 磐石重击: 地震重锤 (极低 sine 重砸 + 碎石噪声)
        this.note(50, 0.3, 'sine', 0.5, t);
        this.noiseTone(0.25, 0.18, 800, t);
        break;
      case 'zx-s2': // 坚韧护盾: 石盾凝成 (低频实心咚 + 岩层噪声)
        this.note(90, 0.16, 'sine', 0.5, t);
        this.noiseTone(0.2, 0.12, 400, t);
        break;
      case 'zx-ult': // 大地回春: 生命涌泉 (triangle 上行琶音 + 柔和低频噪声)
        this.note(262, 0.18, 'triangle', 0.32, t);
        this.note(330, 0.18, 'triangle', 0.32, t + 0.1);
        this.note(392, 0.3, 'triangle', 0.36, t + 0.2);
        this.noiseTone(0.4, 0.07, 1200, t);
        break;
      case 'hyf-s1': // 击退弹: 冲击枪响 (素材爆裂 + triangle 弹壳)
        this.sample('genericLight', t, 1, -80);
        this.note(900, 0.06, 'triangle', 0.25, t);
        break;
      case 'hyf-s2': // 疾风骤雨: 风刃连斩 (金属素材 ×3 错峰)
        this.sample('metalLight', t, 1, -100);
        this.sample('metalLight', t + 0.06, 1, -100);
        this.sample('metalLight', t + 0.12, 1, -100);
        break;
      case 'hyf-ult': // 致命狙击: 狙击重响 (重素材 + triangle 长尾)
        this.sample('metalHeavy', t, 1, -60);
        this.note(523, 0.4, 'triangle', 0.32, t + 0.02);
        break;
      case 'whz-s1': // 影袭: 暗影穿梭 (金属素材 ×4 密发切割)
        for (let i = 0; i < 4; i++) this.sample('metalLight', t + i * 0.045, 1, -120);
        break;
      case 'whz-s2': // 破军斩: 斩杀巨响 (低频方波重斩 ≤300Hz + triangle 刃鸣长尾)
        this.sweep(200, 80, 0.15, 'square', 0.4, t);
        this.note(1800, 0.3, 'triangle', 0.3, t + 0.03);
        break;
      case 'whz-ult': // 绝影: 瞬移幻响 (triangle 上滑 + sine 嗡嗡)
        this.sweep(300, 900, 0.15, 'triangle', 0.28, t);
        this.note(400, 0.25, 'sine', 0.18, t);
        break;
      default:
        break; // 未知 skillId: 静默 (不打扰)
    }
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
