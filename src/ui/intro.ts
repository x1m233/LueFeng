// 片头动画域 (ADR-0006): 由 AI-4 开场动画独占, 其他域只读
// 组成: ① HTML 注入  ② Canvas 极淡白尘  ③ 背景音乐(分段流式)  ④ 全屏入口  ⑤ 退场进大厅
// v0.58: 合入 intro-copy 测试版「对峙碰撞」戏 —— 剪影对峙 → 冲刺 → 碰撞(震屏/白闪/裂线) → 恢复真人
// 修正: 裂线用 scaleX(不触发 reflow)、剪影用 opacity 分层(替代 filter)、标题推后到碰撞静场后
// v0.69: 开场曲 → 大厅曲 crossfade —— 进入大厅时开场曲渐弱 + 大厅曲(独立素材)渐入叠加;
//        大厅曲素材未到位时降级(开场曲续播/重播); 接口扩展 fadeToLobby(), 由 main.ts 触发
import './intro.css';
import { enterFullscreenLandscape, fullscreenSupported, showIosFullscreenTip } from './fullscreen';

/** 全局 BGM 控制器句柄 (v0.81.0: 收敛散落的 window.__introBgm 强转; 由本模块挂载/访问) */
export interface IntroBgmHandle {
  start(): Promise<void>;
  stop(): void;
  stopNow(): void;
  setVolume(v: number): void;
  fadeToLobby(): void;
  getTime?(): number; // v0.74: 当前开场曲播放进度 (秒), 供新开场节拍闪烁同步
}

/** 读取全局 BGM 控制器 (未初始化时返回 undefined, 调用方用 ?. 防护) */
export function getIntroBgm(): IntroBgmHandle | undefined {
  return (window as unknown as { __introBgm?: IntroBgmHandle }).__introBgm;
}

/** 片头 HTML 结构 (原 index.html #intro 段, 拆分后由本模块注入) */
const INTRO_HTML = `
  <!-- 片头动画 v4.4: 入口按钮 → 全屏横屏 → 缓冲2s → 电影感开场 (实装自 intro-copy) -->
  <div id="intro" class="hidden">
    <!-- 全屏入口层（打开页面先显示） -->
    <div id="intro-entry">
      <div class="entry-logo">掠<span class="brand-blue">锋</span></div>
      <div class="entry-sub">双人对决 · 先击杀 3 次获胜</div>
      <button class="entry-btn" id="btn-intro-fullscreen">点击全屏开始</button>
      <div class="entry-spinner"></div>
    </div>

    <!-- 片头动画主体（点击全屏按钮, 缓冲 2 秒后显示, 动画从头开始） -->
    <div id="intro-content">
      <!-- 极淡白色微尘 + 中心微光 -->
      <canvas id="intro-bg"></canvas>
      <div class="bg-vignette"></div>

      <!-- 工作室 Logo: 黑幕渐隐后、双人浮现前 -->
      <div class="studio-logo">
        <img src="assets/intro/studio-logo.svg" alt="X1m 游戏工作室" />
      </div>

      <!-- 对峙碰撞冲击镜头: 白闪一帧 + 中心裂线 (v0.58 合入测试版) -->
      <div class="flash-overlay"></div>
      <div class="impact-line"></div>

      <!-- 左: 武小钧（蓝眼） -->
      <div class="hero hero-ally">
        <div class="hero-figure">
          <img class="hero-sil" src="assets/intro/wuxiaojun-intro-silhouette.webp" alt="" />
          <img class="hero-img" src="assets/intro/wuxiaojun-intro.webp" alt="武小钧" />
          <img class="hero-eye" src="assets/intro/wuxiaojun-intro-glow.webp" alt="" />
        </div>
      </div>

      <!-- 右: 张轩浩（红眼） -->
      <div class="hero hero-enemy">
        <div class="hero-figure">
          <img class="hero-sil" src="assets/intro/zhangxuanhao-intro-silhouette.webp" alt="" />
          <img class="hero-img" src="assets/intro/zhangxuanhao-intro.webp" alt="张轩浩" />
          <img class="hero-eye" src="assets/intro/zhangxuanhao-intro-glow.webp" alt="" />
        </div>
      </div>

      <!-- 中心: LOGO + 开始 -->
      <div class="center">
        <h1 class="intro-title">掠<span class="brand-blue">锋</span></h1>
        <div class="intro-start">点击开始</div>
        <div class="intro-sub">双人对决 · 先击杀 3 次获胜</div>
      </div>

      <!-- 纯黑开场遮罩（0.5s 全黑, 3s 内渐隐） -->
      <div class="fade-in"></div>
    </div>
  </div>
`;

/** 片头样式键 (localStorage): new=新开场(默认, 五人黑脸发光阵列) / old=老开场(双人对峙碰撞) */
const INTRO_STYLE_KEY = 'yjh-intro-style';
/** 读取开场样式 (未设置默认新开场) */
export function readIntroStyle(): 'new' | 'old' {
  // v0.74 回归默认老开场; 新开场作为测试版(设置·主题页可切换)
  return localStorage.getItem(INTRO_STYLE_KEY) === 'new' ? 'new' : 'old';
}
/** 写入开场样式 */
export function setIntroStyle(v: 'new' | 'old'): void {
  localStorage.setItem(INTRO_STYLE_KEY, v);
}

/** v0.74 进大厅抑制开场曲续播标志 — 从开场进大厅时置 true, fadeToLobby 据此本次不重播(用户: 进大厅音乐应停) */
let introExitToLobby = false;
export function setIntroExitToLobby(v: boolean): void { introExitToLobby = v; }
/** v1.3.20 火花粒子句柄 (initParticles 返回; 新开场大鼓强拍经此喷发火花) */
let introParticles: { sparkBurst: (count: number) => void } | null = null;
/** v1.3.21 新开场音乐是否已播完一次 (ended) — 播完则停止节拍闪烁, 转入持续呼吸灯 */
let introMusicEnded = false;

/** 新开场 HTML (五人黑脸发光阵列): 复用 #intro-entry(全屏入口) / #intro-bg(粒子) 结构,
    替换 #intro-content 为五英雄斜线错落阵列 + 节拍闪烁 + 烟雾前景 + 主标题 + 开始按钮。
    v0.74: 五英雄黑脸底图+发光层两张叠加, 斜线错落, 大鼓/爆闪转移烟雾, 背景纯黑, 双视频烟雾 crossfade */
const INTRO_HTML_NEW = `
  <div id="intro" class="hidden">
    <!-- 全屏入口层（打开页面先显示, 复用老开场入口结构） -->
    <div id="intro-entry">
      <div class="entry-logo">掠<span class="brand-blue">锋</span></div>
      <div class="entry-sub">双人对决 · 先击杀 3 次获胜</div>
      <button class="entry-btn" id="btn-intro-fullscreen">点击全屏开始</button>
      <div class="entry-spinner"></div>
    </div>

    <!-- 新开场主体: 五人黑脸发光阵列 -->
    <div id="intro-content" class="new-intro">
      <!-- 极淡白色微尘（复用 initParticles） -->
      <canvas id="intro-bg"></canvas>

      <!-- 五人阵列: 左→右 王(紫) 刘(蓝) 武(红) 张(绿) 胡(黄), 斜线错落, 黑脸+发光两张叠加 -->
      <div class="new-row">
        <div class="nhero nhero-l1"><img class="base" src="assets/intro/wanghaozhe-intro-base.webp" alt="王浩哲"><img class="eye" src="assets/intro/wanghaozhe-intro-glow.webp" alt=""></div>
        <div class="nhero nhero-l2"><img class="base" src="assets/intro/liuzezhong-intro-base.webp" alt="刘泽中"><img class="eye" src="assets/intro/liuzezhong-intro-glow.webp" alt=""></div>
        <div class="nhero nhero-c"><img class="base" src="assets/intro/wuxiaojun-intro-base.webp" alt="武小钧"><img class="eye" src="assets/intro/wuxiaojun-intro-glow.webp" alt=""></div>
        <div class="nhero nhero-r1"><img class="base" src="assets/intro/zhangxuanhao-intro-base.webp" alt="张轩浩"><img class="eye" src="assets/intro/zhangxuanhao-intro-glow.webp" alt=""></div>
        <div class="nhero nhero-r2"><img class="base" src="assets/intro/huyufan-intro-base.webp" alt="胡宇帆"><img class="eye" src="assets/intro/huyufan-intro-glow.webp" alt=""></div>
      </div>

      <!-- 烟雾前景层: 双视频交叉淡化(smoke.mp4, 黑底 screen 混合只增亮不遮; muted+playsinline 杜绝原生视频控件"三个小球") -->
      <div class="new-smoke">
        <video id="sA" src="assets/intro/smoke.mp4" autoplay loop muted playsinline disablepictureinpicture></video>
        <video id="sB" src="assets/intro/smoke.mp4" loop muted playsinline disablepictureinpicture></video>
      </div>

      <!-- 主标题 + 开始按钮 (对齐正式 .title 位置: 垂直居中) -->
      <div class="new-title">
        <h1>掠<span class="brand-blue">锋</span></h1>
        <div class="intro-start" id="btn-intro-start">开始游戏</div>
        <div class="intro-sub">锋起 · 五阵</div>
      </div>
      <!-- 新开场不复用老开场 .fade-in 缓冲黑幕(老开场为给 SVG 工作室 Logo 留 6s 全黑,
           新开场无此 Logo; 复用它会让音乐起播后画面仍黑 6s, 人物入场被盖住 → 两套彻底分开) -->
    </div>
  </div>
`;

/** 注入片头动画 HTML 到 body (#game 之后, 与拆分前位置一致; 仅一次) */
export function mountIntro(): void {
  if (document.getElementById('intro')) return;
  const host = document.createElement('div');
  const html = readIntroStyle() === 'new' ? INTRO_HTML_NEW : INTRO_HTML;
  host.innerHTML = html;
  const canvas = document.getElementById('game');
  if (canvas) {
    canvas.after(...Array.from(host.children));
  } else {
    document.body.appendChild(host.firstElementChild as Node);
  }
  // v0.69.1: 空闲时预解码片头大图 — 点击「点击全屏开始」瞬间 content 首次显示,
  //          8 张大图若届时才同步解码会卡主线程 (点击卡一下); 提前在后台解码
  const preDecode = (): void => {
    document.querySelectorAll<HTMLImageElement>('#intro-content img').forEach((img) => {
      try { img.decode?.().catch(() => {}); } catch { /* ignore */ }
    });
  };
  if ('requestIdleCallback' in window) {
    (window as unknown as { requestIdleCallback(cb: () => void): number }).requestIdleCallback(preDecode);
  } else {
    setTimeout(preDecode, 800);
  }
}

/* ---------- ① Canvas 粒子: 极淡白色微尘（慢速飘动） ---------- */
function initParticles(): { sparkBurst: (count: number) => void } {
  const canvas = document.getElementById('intro-bg') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d') ?? null;
  if (!canvas || !ctx) return { sparkBurst: () => {} };
  // 闭包内 TS 不保留收窄, 用非空别名
  const cv: HTMLCanvasElement = canvas;
  const cx: CanvasRenderingContext2D = ctx;
  let W = 0, H = 0, DPR = 1;
  const parts: { x: number; y: number; vx: number; vy: number; r: number; a: number; tw: number; tws: number; life: number }[] = [];
  const WHITE = '255,255,255';
  // v1.3.20 火花粒子 (金黄, 大鼓强拍喷发): 从底部向上散开 + 短寿命闪烁
  const sparks: { x: number; y: number; vx: number; vy: number; r: number; a: number; tw: number; tws: number; life: number }[] = [];

  function resize(): void {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * DPR; cv.height = H * DPR;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  function spawnDust(): void {
    parts.push({
      x: Math.random() * W,
      y: H + 10 + Math.random() * 40,
      vx: (Math.random() - 0.5) * 0.12,
      vy: -(0.1 + Math.random() * 0.3),      // 极慢上升
      r: 0.5 + Math.random() * 1.4,
      a: 0.05 + Math.random() * 0.12,         // 极淡
      tw: Math.random() * Math.PI * 2,
      tws: 0.01 + Math.random() * 0.03,
      life: 1,
    });
  }

  /** 喷发一批金黄火花 (从底部中央散开向上, 短寿命) — 新开场大鼓强拍调用 */
  function sparkBurst(count: number): void {
    for (let i = 0; i < count; i++) {
      const x = W / 2 + (Math.random() - 0.5) * W * 0.75;
      const y = H + 6;
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.1; // 向上为主, 左右散开
      const sp = 2.0 + Math.random() * 3.4;
      sparks.push({
        x, y,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp,              // 负 = 向上
        r: 1.0 + Math.random() * 2.0,
        a: 0.65 + Math.random() * 0.4,
        tw: Math.random() * Math.PI * 2,
        tws: 0.06 + Math.random() * 0.18,
        life: 0.6 + Math.random() * 0.5,
      });
    }
  }

  const t0 = performance.now();
  function frame(now: number): void {
    const t = (now - t0) / 1000;
    cx.clearRect(0, 0, W, H);
    if (t > 2.5 && parts.length < 46 && Math.random() < 0.3) spawnDust();
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.x += p.vx; p.y += p.vy; p.tw += p.tws; p.life -= 0.0015;
      if (p.life <= 0 || p.y < -20) { parts.splice(i, 1); continue; }
      const alpha = p.a * p.life * (0.6 + 0.4 * Math.sin(p.tw));
      cx.beginPath();
      cx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      cx.fillStyle = 'rgba(' + WHITE + ',' + alpha.toFixed(3) + ')';
      cx.fill();
    }
    // 火花: 金黄, 闪烁, 短寿命
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i];
      p.x += p.vx; p.y += p.vy; p.tw += p.tws; p.life -= 0.009;
      if (p.life <= 0 || p.y < -20) { sparks.splice(i, 1); continue; }
      const alpha = p.a * p.life * (0.55 + 0.45 * Math.sin(p.tw));
      cx.beginPath();
      cx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      cx.fillStyle = 'rgba(255,185,90,' + alpha.toFixed(3) + ')';
      cx.fill();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return { sparkBurst };
}

/* ---------- ③ 背景音乐: 开场曲 + 大厅曲 双流式 (每段≤512KB) ----------
   开场曲: assets/intro/bgm/bgm-000~016.mp3 (17 段)
   大厅曲: assets/intro/lobby/lobby-000~023.mp3 (24 段, 与开场同风格不同曲调, 循环播放)
   v0.69: 进入大厅(入场动画结束/对局结束回大厅/大厅开关开) → 开场曲 2s 渐弱 + 大厅曲渐入叠加;
          大厅曲素材未到位(404/4s 超时)时降级: 开场曲延续中则保持, 已停则从头起播 */
function initBgm(): void {
  const BGM_SEGMENTS = Array.from({ length: 17 }, (_, i) =>
    'assets/intro/bgm/bgm-' + String(i).padStart(3, '0') + '.mp3');
  const LOBBY_SEGMENTS = Array.from({ length: 24 }, (_, i) =>
    'assets/intro/lobby/lobby-' + String(i).padStart(3, '0') + '.mp3');
  // v0.69.7: 完整版大厅曲 (单文件无缝循环, 音乐流式传输开关关时使用)
  const LOBBY_FULL = 'assets/intro/lobby/lobby-full.mp3';
  // v0.72.4: 完整版开场曲 (单文件无缝循环, 音乐流式传输开关关时使用 — 开场曲/大厅曲两首均受开关控制)
  const BGM_FULL = 'assets/intro/bgm/bgm-full.mp3';
  // v0.74: 新开场短曲 (五英雄阵列开场用, 单文件循环, 不切分 — 用户拍板原文件小)
  const BGM_NEW = 'assets/intro/bgm/intro-bgm-new.mp3';
  if (!BGM_SEGMENTS.length || !LOBBY_SEGMENTS.length) return;

  // v0.69.4: 段时长清单 — 纯帧流 MP3 在浏览器中 duration=Infinity(不可用于段尾预起播),
  //          改由切分工具生成的 meta json 提供各段精确时长 (失败则退化为 ended 衔接兜底)
  let bgmDurs: number[] | null = null;
  let lobbyDurs: number[] | null = null;
  try {
    fetch('assets/intro/bgm/bgm-meta.json').then((r) => (r.ok ? r.json() : null)).then((m) => { bgmDurs = m?.durs ?? null; }).catch(() => {});
    fetch('assets/intro/lobby/lobby-meta.json').then((r) => (r.ok ? r.json() : null)).then((m) => { lobbyDurs = m?.durs ?? null; }).catch(() => {});
  } catch { /* ignore */ }

  let cur: HTMLAudioElement | null = null;
  let nxt: HTMLAudioElement | null = null;
  let bgmFull: HTMLAudioElement | null = null;   // v0.72.4: 开场曲完整版(流式关时使用)
  let newBgm: HTMLAudioElement | null = null;    // v0.74: 新开场短曲(单文件循环)
  let lobbyCur: HTMLAudioElement | null = null;   // 大厅曲当前段(或完整版单文件)
  let lobbyNext: HTMLAudioElement | null = null;  // 大厅曲下一段(预加载)
  let fadeTimer: ReturnType<typeof setInterval> | null = null; // crossfade 步进器
  // v0.72.5: 渐出中的旧音频 (stop 600ms 渐出期间仍会出声) — 新的 fadeToLobby/切换起播前必须停掉,
  //          否则旧曲渐出 + 新曲渐入重叠 = 两首同时响 (用户反馈"大厅曲播出来两次")
  let fadeOutTargets: HTMLAudioElement[] = [];
  // v0.68.4: 播放状态标志 — start 幂等(已在播不重复起播), stop 重置(对局结束回大厅可重新起播)
  let started = false;
  // v0.72.2: 开场曲 play 失败重试计数 (防无限重试创建叠加实例 → 与大厅曲双播)
  let segRetry = 0;
  // v0.69.1: 音频生命周期版本号 — stop() 递增; 异步回调(探测/预加载/重试)按版本号作废,
  //          防止"进大厅 crossfade 中/后切对局 → 旧回调又起播音频"的竞态叠加
  let bgmGen = 0;
  // v0.68.6: 背景音乐音量 (0~1, 设置页「音乐音量」控制, 独立于音效 WebAudio; 初始读 localStorage 持久值)
  // v0.73: 正式版第一次上线默认 80% (与 main.ts readBgmVolume 默认 80 对齐), 不静音
  let bgmVol = (() => {
    const v = Number(localStorage.getItem('yjh-bgm-volume'));
    return Number.isFinite(v) && v >= 0 && v <= 100 ? v / 100 : 0.8;
  })();

  /** 段首快速淡入 (约 150ms): 消除 MP3 帧切分点在非零波形处起播的爆音/杂音 */
  function fadeInStep(el: HTMLAudioElement | null, target: number, done?: () => void): void {
    let s = 0;
    const step = (): void => {
      if (!el || el.paused || el.ended) { done?.(); return; }
      s++;
      el.volume = Math.min(target, (target * s) / 6);
      if (s >= 6) { done?.(); return; }
      setTimeout(step, 25);
    };
    step();
  }

  /** 通用音量过渡 (线性 steps 步, 每步 25ms) — 段尾快速淡出用 */
  function rampTo(el: HTMLAudioElement | null, target: number, steps: number): void {
    if (!el) return;
    const from = el.volume;
    const diff = target - from;
    let s = 0;
    const step = (): void => {
      if (!el || el.paused || el.ended) return;
      s++;
      el.volume = Math.min(1, Math.max(0, from + (diff * s) / steps));
      if (s < steps) setTimeout(step, 25);
    };
    step();
  }

  // v0.69.4: 段衔接轮询清理器 (开场曲/大厅曲各一, stop 时一并清理)
  let seamClean: (() => void) | null = null;
  let lobbySeamClean: (() => void) | null = null;

  /** v0.69.4→v0.69.5 无缝段衔接: 50ms 轮询当前段剩余时长, 剩 ~150ms 时提前预起播下一段并短交叉淡入淡出。
   *  纯帧流 MP3 在浏览器 duration=Infinity 且**播到末尾不触发 ended** — 因此:
   *  ① 预起播的 play() 一旦就绪(resolve)即转正接管新段, 不再依赖旧段 ended;
   *  ② 播放头停滞在"已下载数据末尾"(=无时长信息段的真实结尾)时同样触发预起播 — 兜底 meta 时长缺失场景;
   *  ③ ended 仅作最后兜底 (duration 可读的浏览器)。
   *  curEl 当前段; totalDur 段精确时长 (meta 清单; null 时靠 ② 停滞兜底);
   *  getNext() 取预加载的下一段; onNext(ok) 转正回调 (ok=true 下一段已起播应复用, false 应新建重试) */
  function watchSeam(
    curEl: HTMLAudioElement,
    totalDur: number | null,
    getNext: () => HTMLAudioElement | null,
    onNext: (ok: boolean) => void,
  ): () => void {
    let prestarted = false;
    let done = false;
    let stall = 0;
    let lastCt = -1;   // v0.72.3: 播放头冻结检测 — 上一轮 currentTime
    let frozen = 0;    // v0.72.3: 连续冻结计数 (50ms/次)
    const finish = (): void => {
      if (done) return;
      done = true;
      clearInterval(t);
      curEl.removeEventListener('ended', onEnd);
    };
    const tryPrestart = (): void => {
      if (prestarted || done) return;
      const n = getNext();
      if (!n) return;
      prestarted = true;
      n.volume = 0;
      Promise.resolve(n.play()).then(() => {
        if (done) return;
        finish();
        onNext(true); // play 就绪立即转正, 不依赖旧段 ended
      }).catch(() => {
        prestarted = false;
        finish();
        onNext(false); // 起播失败: 让调用方新建重试
      });
      fadeInStep(n, bgmVol);
      if (!fadeTimer) rampTo(curEl, 0, 6); // 非全局 crossfade: 段尾快速淡出, 衔接更顺
    };
    const t = setInterval(() => {
      if (done) return;
      const ct = curEl.currentTime;
      const remain = (totalDur ?? curEl.duration) - ct;
      if (isFinite(remain) && remain > 0 && remain <= 0.15) { tryPrestart(); return; }
      // v0.72.3: 播放头冻结兜底 — currentTime 连续停滞(≥300ms)视为段尾/无时长段真实结尾, 强制预起播
      //          不依赖 duration/buffered (纯帧流 Chrome duration=Infinity 且 buffered 异常时仍可无缝衔接)
      if (!curEl.paused && !curEl.ended) {
        if (ct === lastCt) {
          frozen++;
          if (frozen >= 6 && ct > 0.2) { tryPrestart(); return; }
        } else {
          frozen = 0;
          lastCt = ct;
        }
      }
      // 停滞兜底: 播放头到达已下载数据末尾且不再推进 = 无时长信息段的真实结尾 (Chrome 不触发 ended)
      if (!curEl.paused && !curEl.ended && curEl.buffered.length) {
        const bufEnd = curEl.buffered.end(curEl.buffered.length - 1);
        if (ct >= bufEnd - 0.05) {
          stall++;
          if (stall >= 3) { tryPrestart(); return; }
        } else {
          stall = 0;
        }
      }
    }, 50);
    const onEnd = (): void => {
      if (done) return;
      finish();
      onNext(false); // 正常 ended: 新建下一段
    };
    curEl.addEventListener('ended', onEnd, { once: true });
    return () => finish();
  }

  /** v0.72.4: 开场曲完整版 — 单文件无缝循环 (音乐流式传输开关关时使用); 音量渐入消爆音 */
  function playBgmFull(): void {
    // 清分段残留 (完整↔流式模式切换)
    if (seamClean) { seamClean(); seamClean = null; }
    if (nxt) { nxt.pause(); nxt = null; }
    if (cur) { cur.pause(); cur = null; }
    if (bgmFull) { bgmFull.pause(); bgmFull = null; }
    bgmFull = new Audio(BGM_FULL);
    bgmFull.preload = 'auto';
    bgmFull.loop = true; // 完整版循环: 同文件 loop 无缝, 无分段衔接问题
    bgmFull.volume = 0;
    bgmFull.play().catch(() => { /* 起播被拒: 由后续手势/重试兜底 */ });
    fadeInStep(bgmFull, bgmVol);
  }

  /** v0.74: 新开场短曲 — 单文件循环 (五英雄阵列开场; 清分段/完整版残留)
   *  v1.3.21 不循环: 播完一次即 ended 停, 转入呼吸灯 (用户: 新开场动画不要循环播放) */
  function playBgmNew(): void {
    if (seamClean) { seamClean(); seamClean = null; }
    if (nxt) { nxt.pause(); nxt = null; }
    if (cur) { cur.pause(); cur = null; }
    if (bgmFull) { bgmFull.pause(); bgmFull = null; }
    if (newBgm) { newBgm.pause(); newBgm = null; }
    introMusicEnded = false; // 重新起播: 重置"已播完"标志
    newBgm = new Audio(BGM_NEW);
    newBgm.preload = 'auto';
    newBgm.loop = false; // v1.3.21 不循环: 播完一次即停
    newBgm.volume = 0;
    // v1.3.21 音乐播完一次 → 置标志, 由 flashLoop 转入持续呼吸灯
    newBgm.addEventListener('ended', () => { introMusicEnded = true; });
    newBgm.play().catch(() => { /* 起播被拒: 由后续手势/重试兜底 */ });
    fadeInStep(newBgm, bgmVol);
  }

  /** 开场曲起播一段 (reuse=复用已预起播的下一段: 不重置音量、不重复 play) */
  function startSeg(i: number, reuse?: HTMLAudioElement): void {
    if (i < 0 || i >= BGM_SEGMENTS.length) return;
    const gen = bgmGen;
    if (nxt && nxt !== reuse) { nxt.pause(); nxt = null; } // 清残留预载
    // 预加载下一段 (延迟 300ms: 避免点击起播瞬间多音频并行下载/解码造成卡顿)
    if (i + 1 < BGM_SEGMENTS.length) {
      const ni = i + 1;
      setTimeout(() => {
        if (bgmGen !== gen || cur === null || nxt) return; // 已停止/已换代/已有预载
        nxt = new Audio(BGM_SEGMENTS[ni]);
        nxt.preload = 'auto';
        nxt.volume = 0;
        nxt.addEventListener('error', () => { nxt = null; });
      }, 300);
    }
    cur = reuse ?? new Audio(BGM_SEGMENTS[i]);
    if (!reuse) {
      cur.preload = 'auto';
      cur.volume = 0; // 从 0 淡入, 消除起播爆音
      cur.play().then(() => { segRetry = 0; }).catch(() => {
        // 自动播放被拒(个别 WebView 手势窗口收窄)时, 短暂延时重试;
        // v0.72.2: 仅开场阶段(started)重试 + 上限 5 次 — 防止 fade 到专属音乐后重试继续起播开场曲 → 双播叠加
        //          计数只在 play 成功时重置, 重试路径不重置, 保证上限生效
        if (bgmGen !== gen) return;
        if (!started) { cur?.pause(); cur = null; return; } // 已 fade/停: 不再重试开场曲
        segRetry++;
        if (segRetry > 5) return; // 重试耗尽: 放弃, 避免无限创建实例
        setTimeout(() => startSeg(i), 400);
      });
      fadeInStep(cur, bgmVol);
    }
    if (seamClean) seamClean();
    seamClean = watchSeam(cur, bgmDurs?.[i] ?? null, () => nxt, (ok) => {
      if (ok && nxt) {
        const nx = nxt; nxt = null;
        startSeg(i + 1, nx); // 转正复用: 已提前在播, 无缝续播
      } else {
        startSeg(i + 1); // 未预起播/起播失败: 新建下一段
      }
    });
  }

  /** 大厅曲起播一段 (first=true 首段由 crossfade 渐入; reuse=复用已预起播的下一段) */
  function startLobbySeg(i: number, first: boolean, reuse?: HTMLAudioElement): Promise<boolean> {
    if (i < 0 || i >= LOBBY_SEGMENTS.length) return Promise.resolve(false);
    const gen = bgmGen;
    // 起播前停掉旧段 — 重复 fadeToLobby / 循环切换时防止多实例叠加 (两首同时响/杂音)
    if (lobbyCur && lobbyCur !== reuse) { lobbyCur.pause(); lobbyCur = null; }
    if (lobbyNext && lobbyNext !== reuse) { lobbyNext.pause(); lobbyNext = null; }
    // 预加载下一段
    if (i + 1 < LOBBY_SEGMENTS.length) {
      lobbyNext = new Audio(LOBBY_SEGMENTS[i + 1]);
      lobbyNext.preload = 'auto';
      lobbyNext.volume = 0;
      lobbyNext.addEventListener('error', () => { lobbyNext = null; }); // 忽略: 循环处兜底
    }
    lobbyCur = reuse ?? new Audio(LOBBY_SEGMENTS[i]);
    if (!reuse) {
      lobbyCur.preload = 'auto';
      lobbyCur.volume = 0; // 从 0 起播: first 由 crossfade 渐入, 后续段快速淡入消爆音
      if (!first) fadeInStep(lobbyCur, bgmVol);
    }
    if (lobbySeamClean) lobbySeamClean();
    lobbySeamClean = watchSeam(lobbyCur, lobbyDurs?.[i] ?? null, () => lobbyNext, (ok) => {
      const ni = i + 1 >= LOBBY_SEGMENTS.length ? 0 : i + 1; // 最后一段循环回第 0 段
      if (ok && lobbyNext) {
        const nx = lobbyNext; lobbyNext = null;
        void startLobbySeg(ni, false, nx); // 转正复用: 已提前在播, 无缝续播
      } else {
        void startLobbySeg(ni, false); // 未预起播/起播失败: 新建下一段
      }
    });
    return lobbyCur.play().then(() => {
      if (bgmGen !== gen) { lobbyCur?.pause(); lobbyCur = null; return false; } // stop 后作废
      return true;
    }).catch(() => { lobbyCur = null; return false; });
  }

  /** v0.69.7: 完整版大厅曲 — 单文件无缝循环 (流式传输关时使用); 音量由 crossfade 渐入 */
  function playLobbyFull(): Promise<boolean> {
    const gen = bgmGen;
    // 清掉分段残留 (完整↔流式模式切换)
    if (lobbyNext) { lobbyNext.pause(); lobbyNext = null; }
    if (lobbySeamClean) { lobbySeamClean(); lobbySeamClean = null; }
    if (lobbyCur) { lobbyCur.pause(); lobbyCur = null; }
    lobbyCur = new Audio(LOBBY_FULL);
    lobbyCur.preload = 'auto';
    lobbyCur.loop = true; // 完整版循环: 同文件 loop 无缝, 无分段衔接问题
    lobbyCur.volume = 0; // 由 crossfade 渐入
    return lobbyCur.play().then(() => {
      if (bgmGen !== gen) { lobbyCur?.pause(); lobbyCur = null; return false; } // stop 后作废
      return true;
    }).catch(() => { lobbyCur = null; return false; });
  }

  function start(): Promise<void> {
    if (started) return Promise.resolve(); // 已在播放: 不重复起播 (回大厅 resume 不双开)
    started = true;
    // v0.74: 新开场短曲 / 否则走老开场 (流式开关: 关=完整版单文件无缝循环 / 开=分段流式)
    try {
      if (readIntroStyle() === 'new') playBgmNew();
      else if (localStorage.getItem('yjh-lobby-stream') === '1') startSeg(0);
      else playBgmFull();
    } catch (e) { /* ignore */ }
    // v0.69.3: 大厅专属音乐开关(测试版)开启 → 进场阶段延后预载专属曲素材,
    //          使进大厅 crossfade 时素材已缓存 (默认关: 完全不下载/预载专属素材)
    // v0.69.7: 预载源随流式开关 (完整版单文件 / 分段首段)
    if (localStorage.getItem('yjh-lobby-bgm') === '1') {
      const preSrc = localStorage.getItem('yjh-lobby-stream') === '1' ? LOBBY_SEGMENTS[0] : LOBBY_FULL;
      setTimeout(() => {
        if (!started) return; // 已停止, 作废
        const pre = new Audio(preSrc);
        pre.preload = 'auto';
        pre.volume = 0;
        pre.load();
        pre.addEventListener('error', () => { /* 忽略: 进大厅时 probe 会兜底 */ });
      }, 1500);
    }
    // 返回 Promise: 首段音频可播放(loadeddata)时 resolve;
    // 兜底 4s 超时也放行, 避免弱网下一直卡在加载小圆圈
    return new Promise((resolve) => {
      const seg = cur ?? bgmFull ?? newBgm; // v0.74: 新开场短曲也参与就绪探测
      if (!seg || seg.readyState >= 3) { resolve(); return; }
      const done = () => resolve();
      seg.addEventListener('loadeddata', done, { once: true });
      setTimeout(done, 4000);
    });
  }

  /** 清除 crossfade 步进器 (stop / 再次 fade 时调用, 防止残留回调操作已释放的 audio) */
  function clearFade(): void {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
  }

  function stop(): void {
    bgmGen++; // 作废进行中的探测/预加载/重试回调
    clearFade();
    if (seamClean) { seamClean(); seamClean = null; }         // 停掉开场曲段衔接轮询
    if (lobbySeamClean) { lobbySeamClean(); lobbySeamClean = null; } // 停掉大厅曲段衔接轮询
    started = false; // 允许下次 start 重新起播 (对局结束回大厅恢复音乐)
    if (nxt) { nxt.pause(); nxt = null; }
    if (lobbyNext) { lobbyNext.pause(); lobbyNext = null; }
    // v0.69.8: 进对局音乐渐出 — 开场曲/大厅曲同步线性淡出后停止, 避免戛然而止
    // v0.72.4: 开场曲完整版(bgmFull)同样参与渐出; 且立即释放引用(渐出仅操作 targets),
    //          防止 fadeToLobby 的幂等判断误把"渐出中的旧音频"当成仍在播 → 切换流式不生效
    const targets = [cur, bgmFull, newBgm, lobbyCur].filter((el): el is HTMLAudioElement => !!el && !el.paused);
    cur = null;
    bgmFull = null;
    newBgm = null;
    lobbyCur = null;
    if (!targets.length) return;
    fadeOutTargets = targets; // v0.72.5: 记录渐出中的旧音频, 新起播前必须停掉 (防双播)
    const steps = 12; // 50ms × 12 ≈ 600ms 渐出
    let s = 0;
    fadeTimer = setInterval(() => {
      s++;
      const p = 1 - s / steps;
      targets.forEach((el) => { el.volume = Math.max(0, bgmVol * p); });
      if (s >= steps) {
        clearFade();
        targets.forEach((el) => { el.pause(); });
        fadeOutTargets = [];
      }
    }, 50);
  }

  /** v0.72.5: 立即停止全部音乐 (切换流式/专属音乐开关用 — 不等 600ms 渐出, 避免新旧叠播) */
  function stopNow(): void {
    bgmGen++;
    clearFade();
    if (seamClean) { seamClean(); seamClean = null; }
    if (lobbySeamClean) { lobbySeamClean(); lobbySeamClean = null; }
    started = false;
    const all = [cur, nxt, bgmFull, newBgm, lobbyCur, lobbyNext, ...fadeOutTargets];
    all.forEach((el) => { if (el) { el.pause(); el.volume = 0; } });
    cur = null;
    nxt = null;
    bgmFull = null;
    newBgm = null;
    lobbyCur = null;
    lobbyNext = null;
    fadeOutTargets = [];
  }
  /** v0.68.6: 设置音乐音量 (0~1, 即时作用于当前/预加载段, 新段创建时沿用) */
  function setVolume(v: number): void {
    bgmVol = Math.max(0, Math.min(1, v));
    if (cur) cur.volume = bgmVol;
    if (nxt) nxt.volume = bgmVol;
    if (bgmFull) bgmFull.volume = bgmVol;   // v0.72.4: 开场曲完整版同步音量
    if (newBgm) newBgm.volume = bgmVol;     // v0.74: 新开场短曲同步音量
    if (lobbyCur) lobbyCur.volume = bgmVol;   // 大厅曲同步音量
    if (lobbyNext) lobbyNext.volume = bgmVol;
  }

  /** 淡出开场曲 (约 2s, 每 50ms 步进), 完成后停止开场段并允许大厅曲接管 (兼容完整版 bgmFull / 新短曲 newBgm) */
  function fadeOutIntro(): void {
    if (!cur && !bgmFull && !newBgm) return;
    clearFade();
    const steps = 40;
    let s = 0;
    fadeTimer = setInterval(() => {
      s++;
      const p = s / steps;
      if (cur) cur.volume = bgmVol * (1 - p);
      if (nxt) nxt.volume = 0;
      if (bgmFull) bgmFull.volume = bgmVol * (1 - p);
      if (newBgm) newBgm.volume = bgmVol * (1 - p); // v0.74
      if (s >= steps) {
        clearFade();
        if (seamClean) { seamClean(); seamClean = null; } // 开场曲停止: 停掉段衔接轮询
        if (cur) { cur.pause(); cur = null; }
        if (nxt) { nxt.pause(); nxt = null; }
        if (bgmFull) { bgmFull.pause(); bgmFull = null; } // v0.72.4
        if (newBgm) { newBgm.pause(); newBgm = null; }     // v0.74
        started = false;
      }
    }, 50);
  }

  /**
   * v0.69: 进入大厅 → 开场曲与大厅曲 crossfade (约 2s 叠加过渡)。
   * - 大厅开关关(yjh-bgm-lobby=0): 只淡出开场曲, 不引入大厅曲 (修复"关开关开场曲仍在播"隐患)
   * - 大厅曲素材未到位(404/4s 超时): 降级 — 开场曲延续中则保持现状, 已停则 start() 从头起播
   * - 开场曲已停(对局结束回大厅): 素材可用则大厅曲直接淡入
   * v0.69.1 幂等: 大厅曲已在播且开场曲已停 → 直接保持 (resumeLobbyBgm 每次进大厅都会触发,
   *   不再重复起播, 防止多实例叠加); 开场曲仍在播(首次进大厅/crossfade 中断) → 正常重做渐变
   * v0.69.3 专属音乐开关(yjh-lobby-bgm, 测试版默认关): 关 → 开场曲延续(在播保持/停了重播),
   *   不下载不预载专属素材 (0.68 旧行为); 开 → 下方 crossfade 到专属音乐
   */
  function fadeToLobby(): void {
    clearFade();
    // v0.74 首次从开场进大厅 — 旧逻辑「停音乐后静音」。v1.3.18 开场音乐与大厅音乐分开:
    //   这里只清标志放行到下方风格一/二分支, 由它们停止开场曲并切播「大厅音乐」, 开场曲不延续进大厅。
    //   (onEnter/stopIntroVideo 已 stop 开场曲, 无需再 fadeOutIntro 后静音)
    if (introExitToLobby) {
      introExitToLobby = false;
    }
    // v0.72.5: 停掉渐出中的旧音频 — 进大厅/切换瞬间若上一个 stop 的 600ms 渐出没完成,
    //          旧曲还在响, 新曲一起播 = "大厅曲播出来两次"
    fadeOutTargets.forEach((el) => { el.pause(); el.volume = 0; });
    fadeOutTargets = [];
    const gen = bgmGen;
    const lobbyOn = localStorage.getItem('yjh-bgm-lobby') !== '0'; // 大厅播放音乐开关
    const lobbyBgmOn = localStorage.getItem('yjh-lobby-bgm') === '1'; // 大厅专属音乐开关 (v0.69.3 测试版)
    const introPlaying = started && (cur !== null || bgmFull !== null || newBgm !== null); // v0.72.4: 含完整版开场曲; v0.74: 含新短曲

    // ① 大厅播放音乐关: 只淡出开场曲
    if (!lobbyOn) {
      if (cur || bgmFull || newBgm) fadeOutIntro();
      return;
    }

    // ② 音乐风格一(大厅专属音乐关, yjh-lobby-bgm≠1): 大厅音乐 = 开场曲完整版 bgm-full (用户定: bgm-full 兼作大厅音乐风格一).
    //    v1.3.18 开场音乐与大厅音乐分开 — 新片头曲 newBgm 专属「新开场动画」, 进大厅必须停, 切播大厅曲 bgm-full:
    //      · newBgm 在播(新开场) → 停掉, 播 bgm-full(作为大厅音乐)
    //      · bgm-full 在播(老开场, 即大厅曲) → 无缝延续, 不动
    //      · 已停(进对局结束回大厅) → 播 bgm-full(作为大厅音乐)
    if (!lobbyBgmOn) {
      if (newBgm) { newBgm.pause(); newBgm = null; } // 停新片头曲(不与大厅共用)
      const lobbyPlaying = started && !!bgmFull && !bgmFull.paused;
      if (!lobbyPlaying) {
        started = true;
        playBgmFull(); // 播大厅曲 bgm-full (fresh + 渐入)
      }
      return;
    }

    // ③ v0.69.1 幂等: 大厅曲正在播且开场曲已停 → 保持现状, 不重新起播
    //    (resumeLobbyBgm 每次进大厅都会触发, 重复起播会造成多实例叠加 = 两首同时响/杂音)
    if (!introPlaying && lobbyCur && !lobbyCur.paused && !lobbyCur.ended) return;

    // ④ v0.69.7: 音乐流式传输开关 — 关=完整版单文件循环(连续性最佳); 开=分段流式
    //    v0.69.9: 素材探测改为 HEAD 请求(不下载音频, 大文件也能即时判断);
    //    失败只降级本次, 不置全局锁 (避免一次失败永久卡死所有模式)
    const streaming = localStorage.getItem('yjh-lobby-stream') === '1';
    const probeSrc = streaming ? LOBBY_SEGMENTS[0] : LOBBY_FULL;
    let ready = false;
    const proceed = (ok: boolean): void => {
      if (ready) return;
      ready = true;
      if (gen !== bgmGen) return; // stop 后作废
      if (!ok) {
        // 素材缺失: 降级 — 开场曲已停 → 从头起播开场曲; 延续中 → 保持现状
        if (!introPlaying) start();
        return;
      }
      // 起播专属曲(音量 0 由 crossfade 渐入); 起播被拒则保持开场曲现状
      const startPromise = streaming ? startLobbySeg(0, true) : playLobbyFull();
      startPromise.then((ok2) => {
        if (!ok2 || !lobbyCur || gen !== bgmGen) return;
        const steps = 36; // v0.87.1: 渐入 1.8s (≤2s)
        let s = 0;
        fadeTimer = setInterval(() => {
          s++;
          const p = s / steps;
          if (cur) cur.volume = bgmVol * (1 - p);
          if (nxt) nxt.volume = 0;
          if (bgmFull) bgmFull.volume = bgmVol * (1 - p); // v0.72.4: 完整版开场曲同步渐隐
          if (newBgm) newBgm.volume = bgmVol * (1 - p);   // v0.74: 新开场短曲同步渐隐
          if (lobbyCur) lobbyCur.volume = bgmVol * p;
          if (s >= steps) {
            clearFade();
            if (seamClean) { seamClean(); seamClean = null; } // 开场曲停止: 停掉段衔接轮询
            if (cur) { cur.pause(); cur = null; }
            if (nxt) { nxt.pause(); nxt = null; }
            if (bgmFull) { bgmFull.pause(); bgmFull = null; } // v0.72.4
            if (newBgm) { newBgm.pause(); newBgm = null; }     // v0.74
            started = false;
          }
        }, 50);
      });
    };
    fetch(probeSrc, { method: 'HEAD' }).then((r) => proceed(r.ok)).catch(() => proceed(false));
    setTimeout(() => proceed(false), 4000); // 弱网兜底
  }

  // 启动时机由全屏入口按钮控制(点击按钮后缓冲再 start), 见 ④。
  // 注意: 手机浏览器拦截带声音的自动播放, 但按钮点击是用户手势,
  // 点击后调用 start() 可正常播放。
  // 挂载全局 BGM 控制器 (main.ts 经 getIntroBgm() 访问)
  (window as unknown as { __introBgm?: IntroBgmHandle }).__introBgm = {
    start, stop, stopNow, setVolume, fadeToLobby,
    // v0.74: 读当前开场曲播放进度 — newBgm(新开场短曲) / bgmFull(完整版) / cur(分段首段)
    getTime: () => {
      const el = newBgm ?? bgmFull ?? cur;
      return el && !el.paused ? el.currentTime : 0;
    },
  };
}

/* ---------- v0.74 新开场: 五人黑脸发光阵列 — 节拍闪烁(发光层opacity) + 烟雾双视频crossfade + 开始按钮
   时间轴对齐新 BGM intro-bgm-new.mp3 (16.58s): 2.62 第一高潮 / 7.77 二次高潮+低音鼓点 / 12.83 收尾 */
function initNewIntro(): void {
  const heroes = Array.from(document.querySelectorAll<HTMLElement>('.nhero'));
  const smoke = document.querySelector<HTMLElement>('.new-smoke');
  if (!heroes.length) return;

  // v1.3.19 烟雾双视频交叉淡化 (参考 intro-demoJ): 主视频临近结尾时备视频从头淡入, 主淡出后 pause — 无缝循环
  const smokeA = document.getElementById('sA') as HTMLVideoElement | null;
  const smokeB = document.getElementById('sB') as HTMLVideoElement | null;
  let smokeActive: 0 | 1 | 2 = 0;
  let smokeXf = false;
  const SMOKE_FADE = 0.8; // 与 CSS transition(.8s) 对齐
  const sRd = (v: HTMLVideoElement | null): v is HTMLVideoElement => !!v && v.readyState >= 2 && v.duration > 0;
  const sPrime = (v: HTMLVideoElement): void => { v.currentTime = 0; v.play().catch(() => {}); };
  const smokeBegin = (): boolean => {
    if (!sRd(smokeA) || !sRd(smokeB)) return false;
    sPrime(smokeA); smokeB.pause();
    smokeA.style.opacity = '1'; smokeB.style.opacity = '0';
    smokeActive = 1; smokeXf = false;
    return true;
  };
  const smokeTick = (me: HTMLVideoElement, other: HTMLVideoElement, meIdx: 1 | 2, otherIdx: 1 | 2): void => {
    if (smokeActive !== meIdx || smokeXf) return;
    if (me.currentTime >= smokeA!.duration - SMOKE_FADE) {
      smokeXf = true;
      if (sRd(other)) {
        sPrime(other);
        other.style.opacity = '1'; me.style.opacity = '0';
        setTimeout(() => { me.pause(); smokeActive = otherIdx; smokeXf = false; }, SMOKE_FADE * 1000 + 60);
      }
    }
  };
  smokeA?.addEventListener('timeupdate', () => smokeTick(smokeA, smokeB!, 1, 2));
  smokeB?.addEventListener('timeupdate', () => smokeTick(smokeB, smokeA!, 2, 1));

  // v0.74 资源就绪 gate: 五英雄图(base+glow 共10张)未全部下载完 → 禁用「点击全屏开始」(显示加载中),
  // 就绪后恢复。确保人物切入时图片已就绪, 避免「只剩个别英雄/空白切入」。8s 兜底放行(个别图失败不卡死)。
  const gateBtn = document.getElementById('btn-intro-fullscreen') as HTMLButtonElement | null;
  if (gateBtn) {
    gateBtn.disabled = true;
    gateBtn.textContent = '资源加载中…';
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.nhero img'));
    const imgReady = (): boolean => {
      if (!imgs.length) return false;
      for (const i of imgs) { if (!(i.complete && i.naturalWidth > 0)) return false; }
      return true;
    };
    const t0 = Date.now();
    const poll = (): void => {
      if (imgReady() || Date.now() - t0 > 8000) {
        gateBtn.disabled = false;
        gateBtn.textContent = '点击全屏开始';
      } else {
        setTimeout(poll, 200);
      }
    };
    poll();
  }

  // 大鼓(强拍) 三次打拍平均 (92 BPM)
  const STRONG = [0.77,1.39,2.03,2.67,3.33,3.98,4.65,5.27,5.92,6.58,7.23,7.86,8.5,9.12,9.76,10.43,11.07,11.73,12.38,13.02,13.7,14.39,15.09,15.77];
  // 小鼓(弱拍) 相邻大鼓内 5 等分
  const WEAK = (() => {
    const w: number[] = [];
    for (let i = 0; i < STRONG.length - 1; i++) {
      const a = STRONG[i], b = STRONG[i + 1], gap = b - a;
      for (let k = 1; k <= 4; k++) w.push(+(a + gap * k / 5).toFixed(2));
    }
    return w;
  })();
  const LEAD = 0.06;          // 提前量 (抵消音频输出→人眼感知延迟)
  const FLASH_START = 2.62;   // 0-2.62s 只闪小鼓, 此点后才允许大鼓闪烁

  let flashTimer: ReturnType<typeof setInterval> | null = null;
  let breathOn = false;

  function hit(t: number, strongOk: boolean): 's' | 'w' | null {
    const tt = t + LEAD;
    if (strongOk) {
      for (let j = 0; j < STRONG.length; j++) {
        if (tt >= STRONG[j] && tt <= STRONG[j] + 0.11) return 's';
        if (STRONG[j] > tt) break;
      }
    }
    for (let k = 0; k < WEAK.length; k++) {
      if (tt >= WEAK[k] && tt <= WEAK[k] + 0.095) return 'w';
      if (WEAK[k] > tt) break;
    }
    return null;
  }

  // 闪烁用 BGM currentTime 驱动 (经 __introBgm.getTime() 读 newBgm 进度), 与音乐精确同步
  const getTime = (): number => (getIntroBgm()?.getTime?.() ?? 0);
  // v1.3.20 火花喷发防重复: 记录上一帧是否大鼓强拍(hit 's'), 上升沿才喷发一次
  let prevHitS = false;

  function flashLoop(): void {
    const t = getTime();
    if (t <= 0) return; // BGM 未起播不闪
    // v1.3.21 音乐播完(ended) → 停止节拍闪烁, 转入持续呼吸灯; 播完前全程节拍闪烁 (不再 12.83s 提前切呼吸灯)
    if (!introMusicEnded) {
      if (breathOn) breathOn = false;
      const h = hit(t, t >= FLASH_START);
      heroes.forEach((el) => {
        el.classList.remove('f-s', 'f-w', 'breathe');
        if (h === 's') el.classList.add('f-s');
        else if (h === 'w') el.classList.add('f-w');
      });
      smoke?.classList.toggle('boom', h === 's');
      // v1.3.20 火花粒子: 大鼓强拍(hit 's')上升沿喷发一批金黄火花
      if (h === 's' && !prevHitS) introParticles?.sparkBurst(14);
      prevHitS = h === 's';
    } else {
      // 音乐播完: 持续呼吸灯 (低亮度呼吸, 不再跟拍)
      if (!breathOn) {
        heroes.forEach((el) => { el.classList.remove('f-s', 'f-w'); el.classList.add('breathe'); });
        smoke?.classList.remove('boom');
        prevHitS = false;
        breathOn = true;
      }
    }
  }

  // 入场动画 + 节拍闪烁与音乐同步: 由 initEntry 在 BGM 起播(content 显示)时派发的 intro-ready 触发,
  // 使 .play(入场) 与 BGM currentTime(闪烁) 从同一时刻对齐 (对齐 Demo J「点击播放」同刻 start)。
  // 「开始游戏」按钮只进大厅(冒泡到 #intro → playIntro.onEnter), 不再绑定入场/闪烁。
  const newContent = document.getElementById('intro-content');
  const beginPlay = (): void => {
    newContent?.classList.add('play');
    if (flashTimer) clearInterval(flashTimer);
    flashTimer = setInterval(flashLoop, 30);
    // v1.3.19 启动烟雾视频交叉淡化 (视频未就绪则 120ms 轮询直至可播)
    if (!smokeBegin()) { const iv = setInterval(() => { if (smokeBegin()) clearInterval(iv); }, 120); }
  };
  newContent?.addEventListener('intro-ready', beginPlay);

  // v0.74 烟雾已改为纯 CSS 渐变雾(无 video 元素), 不再需要 JS crossfade; 保留 smoke.boom 大鼓提亮(上方 toggle)
}

/* ---------- ④ 全屏入口: 点击按钮 → 强制全屏横屏 → 起播音乐 → 加载小圆圈 →
   就绪后入口渐出 → 缓冲黑幕(开场黑幕) → 片头动画 ---------- */
function initEntry(): void {
  const entry = document.getElementById('intro-entry');
  const content = document.getElementById('intro-content');
  const btn = document.getElementById('btn-intro-fullscreen');
  if (!entry || !content || !btn) return;

  btn.addEventListener('click', (e) => {
    // 阻止冒泡到 #intro, 避免被退场点击误判 (入口阶段不响应退场)
    e.stopPropagation();

    // 1. 强制全屏 + 横屏锁定 (v0.64.1: 先 await 全屏成功再锁横屏 —
    //    orientation.lock 仅全屏状态可用, 旧版同步调用导致"只全屏不横屏")
    //    iPhone Safari 无全屏 API → 引导添加到主屏幕
    void enterFullscreenLandscape().then((entered) => {
      if (!entered && !fullscreenSupported()) showIosFullscreenTip();
    });

    // 2. 立即起播音乐: 必须在用户手势(click)内调用 play(),
    //    否则 setTimeout 内调用会被移动端自动播放策略静默拦截。
    //    返回 Promise: 首段音频就绪时 resolve(含 4s 兜底)。
    const ready = getIntroBgm()
      ? getIntroBgm()!.start()
      : Promise.resolve();

    // 3. 缓冲: 按钮 loading + 小圆圈转圈
    entry.classList.add('buffering');
    btn.textContent = '正在进入…';

    // 4. 就绪后: 入口渐出 → 过渡到片头内容(开场黑幕盖住=缓冲黑屏)
    ready.then(() => {
      // 先显示片头内容: 其开场黑幕(.fade-in)盖住整个画面 → 纯黑缓冲屏
      content.style.display = 'block';
      void content.offsetWidth; // 强制 reflow, 确保黑幕等 CSS 动画从头播放
      // v0.74 新开场: 音乐起播即派发 intro-ready → 同步入场动画(.play)+节拍闪烁 (对齐 Demo J)
      content.dispatchEvent(new Event('intro-ready'));
      // 入口层(小圆圈/LOGO/按钮)渐出, 露出下方黑幕
      entry.classList.add('leaving');
      const hideEntry = () => { entry.style.display = 'none'; };
      entry.addEventListener('transitionend', hideEntry, { once: true });
      setTimeout(hideEntry, 900); // 兜底 (transition .7s)
    });
  });
}

/** 初始化片头动画 (HTML 注入后调用): 粒子 / BGM / 全屏入口 */
export function initIntro(): void {
  introParticles = initParticles();
  initBgm();
  initEntry();
  if (readIntroStyle() === 'new') initNewIntro();   // v0.74: 新开场 — 节拍闪烁/烟雾crossfade/开始按钮
}

/**
 * 播放片头动画: 显示开场(入口层/粒子/音乐由本模块控制)。
 * 点击"点击开始"或直接点击片头(非入口阶段) → 停止音乐 + 隐藏 + 回调 onEnter(进大厅)。
 */
export function playIntro(onEnter: () => void): void {
  const intro = document.getElementById('intro');
  if (!intro) {
    onEnter();
    return;
  }
  intro.classList.remove('hidden');

  // 点击片头: 进大厅 + 全屏 + 初始化音频 (由 onEnter 接管)
  // 入口阶段由"点击全屏开始"按钮接管(其 stopPropagation 拦截), 此处仅响应开场阶段
  intro.addEventListener('click', () => {
    if (intro.classList.contains('hidden')) return; // 防重复
    const entryEl = document.getElementById('intro-entry');
    if (entryEl && entryEl.style.display !== 'none') return; // 入口阶段不响应
    // 进大厅不停音乐: 背景音乐延续至大厅, 真正进入对局 (startMatch) 时才停止
    intro.classList.add('hidden');
    stopIntroVideo();               // v0.74 进大厅: 停止并脱离烟雾视频交互, 避免大厅/对局还能滑动/触摸控制视频
    onEnter();
  });
}

/** v0.74 进大厅时清理开场媒体: 停止开场音乐 + 暂停并彻底隐藏烟雾视频(含原生控件残留) */
function stopIntroVideo(): void {
  getIntroBgm()?.stop();   // 进大厅即停开场音乐 (用户: "进大厅音乐应暂停")
  introExitToLobby = true; // 抑制随后的 resumeLobbyBgm/fadeToLobby 重播(否则进大厅音乐又会响)
  document.querySelectorAll<HTMLVideoElement>('.new-smoke video').forEach((v) => {
    v.pause();
    v.style.display = 'none';            // 视频本身隐藏, 不残留"三个小球"视频控件
  });
  const intro = document.getElementById('intro');
  if (intro) intro.style.display = 'none';  // 双保险: 强制隐藏 intro 宿主, 杜绝任何控件/触摸残留
}
