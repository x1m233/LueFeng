/* =========================================================
   混搭版追加脚本：大厅（idle / matching / found）、选人、竖屏·加载
   接入 1.4 初版（掠锋1.4-UI设计Demo.html）的 DOM + CSS + 数据；
   其余 3 屏（HUD / 结算 / 暂停·设置）沿用原版基底的 build* 函数。
   ========================================================= */
(function(){
  'use strict';

  var V1_CSS = document.getElementById('v1-css').textContent;
  /*__V1_DATA__*/

  function iconInner(id){
    return (SKILL_ICONS[id] || '').replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  }

  var V1_RESET = 'html{height:390px}body{margin:0;width:844px;height:390px;overflow:hidden}.viewport{border-radius:0}';

  function docV1(body, extraCss){
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<style>' + V1_CSS + '</style>' +
      '<style>' + V1_RESET + '</style>' +
      '<style>' + (extraCss || '') + '</style>' +
      '</head><body>' + body + '</body></html>';
  }

  /* 初版 iframe 内小运行时：大厅分段控件切 CTA 文案；选人名单点击回传父页 */
  var V1_RUNTIME =
    '<script>' +
    'document.querySelectorAll(".ro-item").forEach(function(b){b.addEventListener("click",function(){parent.postMessage({lf:"hero",id:b.getAttribute("data-hero")},"*");});});' +
    '(function(){var root=document.getElementById("scr-lobby");if(!root)return;' +
    'var seg={mode:"真人在线",size:"1v1",kind:"排位"};' +
    'function renderCta(){var st=root.dataset.state;var m=document.getElementById("lobbyCtaMain"),s=document.getElementById("lobbyCtaSide"),h=document.getElementById("playHint");' +
    'if(st==="matching"){m.textContent="取消匹配";s.textContent="点击取消";h.textContent="匹配中… 可随时取消";return;}' +
    'if(st==="found"){m.textContent="已找到对手";s.textContent="准备进入…";h.textContent="3 秒后进入选人";return;}' +
    'if(seg.mode==="AI 对决"){m.textContent="开始人机 · "+seg.kind;s.textContent="单机 AI →";h.textContent=seg.kind==="排位"?"排位人机 · 计入段位，加分低于真人":"匹配人机 · 不计段位";}' +
    'else{m.textContent="开始"+seg.kind+" · "+seg.size;s.textContent="在线匹配 →";h.textContent=seg.kind==="排位"?"排位 · 计入 ELO 与 30 天赛季":"匹配 · 不计段位与战绩";}}' +
    'root.querySelectorAll(".seg").forEach(function(g){g.addEventListener("click",function(e){var b=e.target.closest("button");if(!b||b.disabled)return;' +
    'g.querySelectorAll("button").forEach(function(x){x.classList.remove("on");});b.classList.add("on");seg[g.dataset.seg]=b.textContent.trim();renderCta();});});' +
    '})();' +
    '<\/script>';

  /* ---------------- 02 大厅（1.4 初版） ---------------- */
  function buildLobby(st){
    if (['idle','matching','found'].indexOf(st) < 0) st = 'idle';
    var main = '开始排位 · 1v1', side = '在线匹配 →', hint = '排位 · 计入 ELO 与 30 天赛季';
    if (st === 'matching'){ main = '取消匹配'; side = '点击取消'; hint = '匹配中… 可随时取消'; }
    else if (st === 'found'){ main = '已找到对手'; side = '准备进入…'; hint = '3 秒后进入选人'; }

    var body =
      '<div class="viewport">' +
      '<div class="scr scr-lobby on" id="scr-lobby" data-state="' + st + '">' +
        '<div class="lobby-bg" aria-hidden="true"><img src="assets/lobby/lobby-blue.webp" alt=""></div>' +
        '<div class="lobby-veil"></div>' +
        '<header class="lb-top">' +
          '<div class="lb-brand">掠锋<small>1.4</small></div>' +
          '<nav class="lb-nav">' +
            '<button class="on">游戏</button><button>个人中心</button><button>商城</button><button>好友</button><button>设置</button>' +
          '</nav>' +
          '<div class="lb-me">' +
            '<img src="assets/heroes/wuxiaojun-avatar.webp" alt="">' +
            '<div class="lb-me-txt"><b>X1m</b><span><img class="rk" src="assets/ranks/rank-a.svg" alt="">A 段 · 128</span></div>' +
            '<div class="lb-me-cur"><span><i class="ic-coin"></i>2,480</span><span><i class="ic-gem"></i>60</span></div>' +
          '</div>' +
        '</header>' +
        '<div class="lb-left">' +
          '<div class="lb-kicker">X1M STUDIO · 1.4 大版本更新</div>' +
          '<h1 class="lb-title">掠锋</h1>' +
          '<div class="lb-sub">2D 俯视竞技 · 1v1 先取三杀 / 2v2 先取 10 分</div>' +
          '<div class="lb-rule"></div>' +
          '<div class="lb-cards">' +
            '<div class="lb-card season">' +
              '<img class="rk-lg" src="assets/ranks/rank-a.svg" alt="">' +
              '<div style="flex:1;min-width:0">' +
                '<div class="c-k">当前段位 · S3 赛季</div>' +
                '<div class="c-v">A 段<em>128 分</em></div>' +
                '<div class="c-bar"><i style="width:64%"></i></div>' +
                '<div class="c-s">赛季剩余 12 天 · 结算按段位发放奖励</div>' +
              '</div>' +
            '</div>' +
            '<div class="lb-card unlock">' +
              '<div style="flex:1;min-width:0">' +
                '<div class="u-head"><span class="c-k">胜场解锁</span><b>3 / 5</b></div>' +
                '<div class="u-heroes">' +
                  '<img src="assets/heroes/wuxiaojun-avatar.webp" alt=""><img src="assets/heroes/zhangxuanhao-avatar.webp" alt=""><img src="assets/heroes/huyufan-avatar.webp" alt="">' +
                  '<span class="u-lock">王浩哲 · 再胜 1 场</span><span class="u-lock">刘泽中</span>' +
                '</div>' +
                '<div class="c-s">每赢 1 局有效对局解锁 1 名英雄 · <b>不再用金币购买</b></div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<section class="lb-play">' +
          '<div class="play-head"><span>对局设置</span><em>联机只走线上服务器</em></div>' +
          '<div class="seg-row"><label>模式</label>' +
            '<div class="seg" data-seg="mode"><button class="on">真人在线</button><button>AI 对决</button></div>' +
          '</div>' +
          '<div class="seg-row"><label>人数</label>' +
            '<div class="seg" data-seg="size"><button class="on">1v1</button><button>2v2</button></div>' +
          '</div>' +
          '<div class="seg-row"><label>类型</label>' +
            '<div class="seg" data-seg="kind"><button class="on">排位</button><button>匹配</button></div>' +
          '</div>' +
          '<div class="play-hint" id="playHint">' + hint + '</div>' +
          '<div class="mm-strip searching"><i class="mm-radar"></i><span>正在匹配同段位对手…</span><b>00:12</b></div>' +
          '<div class="mm-strip found"><i class="mm-ok"></i><span>已找到对手 · 张轩浩（A 段）</span><b>3</b></div>' +
          '<button class="cta" id="lobbyCta">' +
            '<span class="cta-main" id="lobbyCtaMain">' + main + '</span>' +
            '<span class="cta-side" id="lobbyCtaSide">' + side + '</span>' +
          '</button>' +
          '<div class="play-sec">' +
            '<button class="ghost-btn">训练营</button>' +
            '<button class="ghost-btn">更新日志</button>' +
          '</div>' +
        '</section>' +
        '<div class="lb-foot">LUE FENG 1.4 · 横屏体验 · 可添加到主屏（PWA） · 无需下载</div>' +
      '</div>' +
      '</div>' + V1_RUNTIME;
    return { body: body, v1: true, palette: 'A', cls: '', css: '' };
  }

  /* ---------------- 03 选人（1.4 初版） ---------------- */
  function buildHs(heroId){
    var h = null;
    for (var i = 0; i < V1_HEROES.length; i++) if (V1_HEROES[i].id === heroId) h = V1_HEROES[i];
    if (!h) h = V1_HEROES[0];
    var locked = !h.unlocked;

    var roster = V1_HEROES.map(function(x){
      return '<button class="ro-item' + (x.unlocked ? '' : ' locked') + (x.id === h.id ? ' sel' : '') + '" data-hero="' + x.id + '">' +
        '<img src="assets/heroes/' + x.id + '-avatar.webp" alt="">' +
        '<span class="ro-txt"><b>' + x.name + '</b><span>' + x.role + '</span></span>' +
        (x.unlocked ? '' : '<span class="ro-lock">再胜 ' + x.winNeed + ' 场</span>') +
        '</button>';
    }).join('');

    var stats = Object.keys(h.stats).map(function(k){
      var v = h.stats[k];
      var pct = Math.min(100, Math.round(v / V1_STAT_MAX[k] * 100));
      return '<div class="hs-stat"><div class="st-k"><span>' + k + '</span><b>' + v + '</b></div>' +
        '<div class="st-bar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('');

    var skills = h.skills.map(function(s){
      return '<div class="sk-btn' + (s.ult ? ' ult' : '') + '" title="' + s.name + '">' +
        '<span class="sk-ic"><svg viewBox="0 0 48 48">' + iconInner(s.id) + '</svg></span>' +
        '<span class="sk-n">' + s.name + '</span>' +
        '<span class="sk-cd">' + (s.p ? '被动' : 'CD ' + s.cd) + '</span>' +
        '</div>';
    }).join('');

    var ctaMain = locked ? '尚未解锁' : '锁定出战';
    var ctaSide = locked ? '再看一眼' : (h.name + ' →');
    var note = locked ? ('未解锁 · 再胜 ' + h.winNeed + ' 场解锁（胜场解锁顺序：胡宇帆 → 王浩哲 → 刘泽中）') : '';
    var stamp = locked ? ('未解锁 · 再胜 ' + h.winNeed + ' 场') : '';

    var body =
      '<div class="viewport">' +
      '<div class="scr scr-hs on' + (locked ? ' locked' : '') + '" id="scr-hs" data-hero="' + h.id + '" style="--ha:' + h.accent + '">' +
        '<header class="hs-top">' +
          '<div class="hs-title"><i></i>选择英雄</div>' +
          '<div class="hs-ctx">排位 · 1v1 · 标准竞技场</div>' +
          '<div class="hs-timer"><b>12</b><span>锁定倒计时</span></div>' +
        '</header>' +
        '<div class="hs-roster" id="hsRoster">' + roster + '</div>' +
        '<section class="hs-stage" id="hsStage">' +
          '<div class="hs-info">' +
            '<div class="hs-role" id="hsRole">' + h.role + '</div>' +
            '<h2 class="hs-name" id="hsName">' + h.name + '</h2>' +
            '<div class="hs-subtitle" id="hsTitle">' + h.title + '</div>' +
            '<p class="hs-counter" id="hsCounter">' + h.counter + '</p>' +
            '<div class="hs-stats" id="hsStats">' + stats + '</div>' +
            '<div class="hs-skills" id="hsSkills">' + skills + '</div>' +
            '<div class="hs-locknote" id="hsLockNote">' + note + '</div>' +
            '<button class="cta hs-cta" id="hsCta"' + (locked ? ' disabled' : '') + '>' +
              '<span class="cta-main" id="hsCtaMain">' + ctaMain + '</span>' +
              '<span class="cta-side" id="hsCtaSide">' + ctaSide + '</span>' +
            '</button>' +
          '</div>' +
          '<div class="hs-art">' +
            '<div class="hs-art-glow"></div>' +
            '<div class="hs-art-slash"></div>' +
            '<div class="hs-frame"><div class="hs-frame-img"><img id="hsPortrait" src="assets/heroes/' + h.id + '-portrait.webp" alt="' + h.name + '"></div></div>' +
            '<div class="hs-lockstamp" id="hsLockStamp">' + stamp + '</div>' +
          '</div>' +
        '</section>' +
        '<div class="hs-progress">' +
          '<div class="hp-row1"><span class="c-k">胜场解锁</span><b>3 / 5</b></div>' +
          '<div class="hs-pips" id="hsPips"><i class="on"></i><i class="on"></i><i class="on"></i><i></i><i></i></div>' +
          '<div class="c-s">每胜 1 局 +1 · 再胜 1 场解锁 <b style="color:#ffd27a">王浩哲</b></div>' +
        '</div>' +
      '</div>' +
      '</div>' + V1_RUNTIME;
    // 布局优化（按 game-ui-frontend：清晰层级 / 信息居中成组 / CTA 不压立绘）：
    // 1) 信息列垂直居中，属性与技能加大间距与高度，填掉原来下半屏的空洞
    // 2) 立绘框收矮，底部让出 46px CTA 的独立一行，不再被按钮盖住
    // 3) CTA 贴屏幕右下角（右 44 / 底 21 安全区），与立绘右缘同宽对齐
    var css = [
      '.scr-hs .hs-stage{gap:12px}',
      '.scr-hs .hs-info{justify-content:center;padding-top:0}',
      '.scr-hs .hs-role{height:20px;padding:0 9px;font-size:10px}',
      '.scr-hs .hs-name{font-size:40px;margin-top:7px}',
      '.scr-hs .hs-subtitle{font-size:12.5px;margin-top:4px}',
      '.scr-hs .hs-counter{margin-top:7px;font-size:10.5px;line-height:1.5;max-width:330px;min-height:0}',
      '.scr-hs .hs-stats{margin-top:13px;gap:7px 18px}',
      '.scr-hs .hs-stat .st-k{font-size:9.5px}',
      '.scr-hs .hs-stat .st-bar{height:5px}',
      '.scr-hs .hs-skills{margin-top:15px;gap:6px}',
      '.scr-hs .sk-btn{height:60px;padding-top:4px}',
      '.scr-hs .sk-btn .sk-ic{width:23px;height:23px}',
      '.scr-hs .sk-btn .sk-n{font-size:9px}',
      '.scr-hs .hs-locknote{margin-top:10px}',
      '.scr-hs .hs-frame{top:12px;height:254px}',
      '.scr-hs .hs-frame-img{object-position:50% 18%}',
      '.scr-hs .hs-art-glow{top:0;height:236px}',
      '.scr-hs .hs-art-slash{top:-24px;height:440px}',
      '.scr-hs .hs-lockstamp{top:41%}',
      '.scr-hs .hs-cta{position:absolute;right:0;bottom:11px;margin:0;width:246px;height:46px;z-index:8;box-shadow:0 10px 26px rgba(0,0,0,.55)}'
    ].join('\n');
    return { body: body, v1: true, palette: 'A', cls: '', css: css };
  }

  /* ---------------- 06 竖屏引导 + 首屏加载（1.4 初版） ---------------- */
  function buildSys(){
    var body =
      '<div class="viewport">' +
      '<div class="scr scr-sys on" id="scr-sys">' +
        '<div class="sys-grid">' +
          '<div class="mini-phone">' +
            '<div class="mp-notch"></div>' +
            '<div class="mp-content">' +
              '<div class="rot-mark">掠锋</div>' +
              '<div class="rot-phone"><i></i></div>' +
              '<b>请横屏游玩</b>' +
              '<span>掠锋 1.4 仅支持横屏</span>' +
              '<em>旋转设备，或关闭系统竖屏锁定<br>横屏后自动恢复当前界面</em>' +
            '</div>' +
          '</div>' +
          '<div class="mini-load">' +
            '<div class="ld-brand">掠锋<span>1.4</span></div>' +
            '<div class="ld-status">预加载英雄与地图资源…</div>' +
            '<div class="ld-bar"><i style="width:42%"></i></div>' +
            '<div class="ld-pct">42%</div>' +
            '<div class="ld-tags">' +
              '<span>首屏 JS + WASM ≤ 3 MB（gzip）</span>' +
              '<span>4G 首屏可操作 ≤ 5s</span>' +
              '<span>PWA 可添加到主屏 · 全屏</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '</div>';
    return { body: body, v1: true, palette: 'A', cls: '', css: '' };
  }

  /* ---------------- 说明文案（1.4 初版原文） ---------------- */
  var legacyNotesFor = notesFor;
  function hybridNotesFor(screen, st){
    if (screen === 'hs'){
      return { title: '选人', sub: '1.4 初版 · 英雄 + 胜场解锁', html: V1_NOTES.hs };
    }
    if (screen === 'sys'){
      return { title: '竖屏引导 + 首屏加载', sub: '1.4 初版 · 两个必经边缘态', html: V1_NOTES.sys };
    }
    return legacyNotesFor(screen, st);
  }
  notesFor = hybridNotesFor;

  /* ---------------- 屏列表（02 / 03 / 06 换为初版状态） ---------------- */
  SCREENS = [
    { id:'hud',      num:'01', label:'对局 HUD',    states:[['normal','常态 2 : 1'],['low','低血 108/650'],['2v2','2v2']] },
    { id:'lobby',    num:'02', label:'大厅',        states:[['casual','AI · 匹配'],['ranked','排位'],['multi','真人在线 · 匹配中'],['red','无畏红主题']] },
    { id:'hs',       num:'03', label:'选人',        heroes:true },
    { id:'result',   num:'04', label:'结算',        states:[['win','胜'],['lose','负']] },
    { id:'settings', num:'05', label:'暂停 / 设置',  states:[['quality','画质（默认）']] },
    { id:'sys',      num:'06', label:'竖屏 · 加载',  hint:'初版：左侧竖屏引导卡 + 右侧首屏加载，同屏展示' }
  ];

  /* ---------------- 渲染（原版屏走 doc()，初版屏走 docV1()） ---------------- */
  function hybridRender(){
    var s = screenDef(ST.screen);
    if (s.states && !ST.state) ST.state = s.states[0][0];
    if (s.id === 'hs'){
      var okHero = false;
      for (var i = 0; i < V1_HEROES.length; i++) if (V1_HEROES[i].id === ST.hero) okHero = true;
      if (!okHero) ST.hero = 'wuxiaojun';
    }
    // 大厅 / HUD / 结算 / 设置 走原版基底 build()；选人与竖屏·加载走 1.4 初版
    var out = s.id === 'hs' ? buildHs(ST.hero)
            : s.id === 'sys' ? buildSys()
            : build();
    ST.palette = out.palette || 'A';
    doc.bodyClass = out.cls || '';
    var html = out.v1 ? docV1(out.body, out.css) : doc(out.body, out.css);
    frame.srcdoc = html;

    tabsEl.innerHTML = SCREENS.map(function(x){
      return '<button class="tab' + (x.id === ST.screen ? ' on' : '') + '" data-scr="' + x.id + '"><b>' + x.num + '</b>' + x.label + '</button>';
    }).join('');

    var sub = '<span class="lbl">状态</span>';
    if (s.states){
      sub += s.states.map(function(st){
        return '<button class="sbtn' + (st[0] === ST.state ? ' on' : '') + '" data-st="' + st[0] + '">' + st[1] + '</button>';
      }).join('');
    }
    if (s.heroes){
      sub += V1_HEROES.map(function(h){
        return '<button class="sbtn' + (h.id === ST.hero ? ' on' : '') + '" data-hero="' + h.id + '">' + h.name + (h.unlocked ? '' : ' · 缺' + h.winNeed + '胜') + '</button>';
      }).join('');
    }
    if (s.hint){
      sub += '<span class="lbl" style="letter-spacing:.02em;color:#8195b8">' + s.hint + '</span>';
    }
    subEl.innerHTML = sub;

    var n = notesFor(ST.screen, ST.state);
    notesEl.innerHTML = '<h2>' + n.title + '</h2><div class="ns">' + n.sub + '</div>' + n.html;

    frame.onload = function(){
      try {
        var d = frame.contentDocument;
        if (!d) return;
        if (out.v1) return; // 初版屏交互由 iframe 内 V1_RUNTIME 处理
        d.querySelectorAll('.hs2-item').forEach(function(el){
          el.addEventListener('click', function(){
            window.postMessage({ lf: 'hero', id: el.getAttribute('data-id') }, '*');
          });
        });
        d.querySelectorAll('#lb-kind .lb-diff-btn, .lb-diff-btn').forEach(function(el){
          el.addEventListener('click', function(){
            var txt = el.textContent.trim();
            if (txt === '排位') window.postMessage({ lf: 'lobby', st: 'ranked' }, '*');
            if (txt === '匹配') window.postMessage({ lf: 'lobby', st: 'casual' }, '*');
            if (txt === '1v1' || txt === '2v2') window.postMessage({ lf: 'lobby', st: 'multi' }, '*');
          });
        });
        d.querySelectorAll('.lb-mode').forEach(function(el){
          el.addEventListener('click', function(){
            var on = el.classList.contains('selected');
            if (on) return;
            var solo = el.textContent.indexOf('AI') >= 0;
            window.postMessage({ lf: 'lobby', st: solo ? 'casual' : 'multi' }, '*');
          });
        });
      } catch (e) {}
    };
  }
  render = hybridRender;

  // 初始进入大厅；若 URL 带 screen/state/hero 已在主脚本读取，这里只重绘
  render();
})();
