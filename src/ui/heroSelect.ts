// 选人界面 (ADR-0006): 由 AI-1 美术/UI 域独占, 其他域只读
// 依赖: 只读引用 @config/heroes (AI-3 域英雄数值) 与 @core/types (共享类型)
import { HEROES } from '@config/heroes';
import { loadAssets, isHeroUnlocked, heroUnlockCost, buyHero } from '@ui/assets';
import type { HeroDef, HeroId, SkillDef } from '@core/types';

/** 未解锁英雄金钱格式化 */
function fmt(n: number): string { return n >= 1000 ? (n / 1000).toFixed(n % 1000 ? 1 : 0) + 'k' : String(n); }

/** 与集成者(main.ts)的交互回调 */
export interface HeroSelectCallbacks {
  /** 确认出战: 携带所选英雄 id, 由 main.ts 决定在线/离线后续流程 */
  onConfirm(heroId: HeroId): void;
  /** 提示消息 (请先选择英雄等) */
  toast(msg: string): void;
}

const ROLE_LABEL: Record<string, string> = { burst: '爆发型', sustain: '持续型', marksman: '射手型', assassin: '刺客型', illusion: '魅惑型' };
const STAT_MAX: Record<string, number> = { maxHp: 1000, attackDamage: 100, attackSpeed: 1.6, moveSpeed: 400 };

// 第三套 · 双色意象风技能图标 (V3 设计稿内联 SVG, viewBox 0-48; 与对局 HUD HudButtons 同源)
const IC = (inner: string): string => `<svg viewBox="0 0 48 48" aria-hidden="true">${inner}</svg>`;
const SKILL_ICONS: Record<string, string> = {
  // 武小钧 · 烈焰 (橙 #ff6a00 / 暗 #c75a00 / 高光 #ffd9a0)
  'wj-s1': IC('<polygon points="13,25 29,13 22,24 29,35 13,25" fill="#ff6a00"/><polygon points="13,25 22,24 29,35 18,32 13,25" fill="#c75a00"/><polygon points="6,15 10,15 8,19" fill="#ff6a00"/><polygon points="4,24 8,24 6,28" fill="#ff6a00"/><polygon points="6,33 10,33 8,37" fill="#ff6a00"/>'),
  'wj-s2': IC('<polygon points="11,40 25,26 31,32 17,46" fill="#ff6a00"/><polygon points="17,46 31,32 27,36 23,46" fill="#c75a00"/><polygon points="25,16 28,9 31,19" fill="#ff6a00"/><polygon points="29,20 34,15 34,23" fill="#ff6a00"/><polygon points="32,25 38,22 36,29" fill="#ff6a00"/>'),
  'wj-ult': IC('<polygon points="24,4 33,9 41,16 44,26 40,36 32,42 24,44 16,42 8,36 4,26 7,16 15,9" fill="none" stroke="#fbbf24" stroke-width="1.5"/><circle cx="24" cy="23" r="8" fill="#ff6a00"/><circle cx="21" cy="20" r="3.5" fill="#ffd9a0"/><polygon points="24,13 27,19 21,19" fill="#c75a00"/><polygon points="24,33 27,27 21,27" fill="#c75a00"/><polygon points="14,23 20,20 20,26" fill="#c75a00"/><polygon points="34,23 28,20 28,26" fill="#c75a00"/>'),
  'wj-passive': IC('<polygon points="24,5 33,20 30,26 24,32 18,26 15,20" fill="#ff6a00"/><polygon points="24,5 33,20 24,32 24,20" fill="#c75a00"/><circle cx="22" cy="16" r="2.5" fill="#ffd9a0"/><line x1="13" y1="39" x2="35" y2="39" stroke="#ff6a00" stroke-width="2"/>'),
  // 张轩浩 · 大地 (绿 #60a060 / 暗 #3f7a3f / 中 #4a8f4a / 高光 #b0d8b0)
  'zx-s1': IC('<polygon points="24,7 37,19 24,32 11,19" fill="#60a060"/><polygon points="24,7 37,19 24,32 24,19" fill="#3f7a3f"/><polygon points="20,13 26,13 23,17" fill="#b0d8b0"/><line x1="24" y1="32" x2="24" y2="39" stroke="#3f7a3f" stroke-width="2.5"/><line x1="16" y1="34" x2="11" y2="40" stroke="#3f7a3f" stroke-width="2.5"/><line x1="32" y1="34" x2="37" y2="40" stroke="#3f7a3f" stroke-width="2.5"/>'),
  'zx-s2': IC('<polygon points="24,5 38,11 38,25 24,43 10,25 10,11" fill="#60a060"/><polygon points="24,5 38,11 38,25 24,43 24,11" fill="#3f7a3f"/><polygon points="24,13 33,17 33,25 24,35" fill="#4a8f4a"/><polygon points="21,26 28,21 26,24 31,24 24,31 27,26" fill="#b0d8b0"/>'),
  'zx-ult': IC('<polygon points="24,4 33,9 41,16 44,26 40,36 32,42 24,44 16,42 8,36 4,26 7,16 15,9" fill="none" stroke="#fbbf24" stroke-width="1.5"/><rect x="22" y="14" width="4" height="20" fill="#60a060"/><rect x="14" y="22" width="20" height="4" fill="#60a060"/><polygon points="32,8 35,12 32,16 29,12" fill="#4a8f4a"/><polygon points="16,32 19,36 16,40 13,36" fill="#4a8f4a"/><polygon points="16,8 19,12 16,16 13,12" fill="#4a8f4a"/><polygon points="32,32 35,36 32,40 29,36" fill="#4a8f4a"/>'),
  'zx-passive': IC('<polygon points="24,9 35,14 35,24 24,37 13,24 13,14" fill="none" stroke="#60a060" stroke-width="3"/><path d="M 35 22 A 9 9 0 1 1 25 31" stroke="#60a060" stroke-width="3" fill="none"/><polygon points="29,34 37,32 33,37" fill="#3f7a3f"/>'),
  // 胡宇帆 · 猎手 (金 #ffc84a / 暗 #c78a1a / 亮 #ffd166)
  'hyf-s1': IC('<polygon points="10,24 22,14 22,34" fill="#ffc84a"/><polygon points="10,24 22,34 22,29 14,24" fill="#c78a1a"/><line x1="24" y1="16" x2="36" y2="11" stroke="#ffc84a" stroke-width="2.5"/><line x1="24" y1="24" x2="38" y2="24" stroke="#ffc84a" stroke-width="2.5"/><line x1="24" y1="32" x2="36" y2="37" stroke="#ffc84a" stroke-width="2.5"/>'),
  'hyf-s2': IC('<line x1="9" y1="16" x2="34" y2="28" stroke="#ffc84a" stroke-width="2.5"/><polygon points="36,25 42,32 34,31" fill="#ffc84a"/><line x1="13" y1="20" x2="38" y2="32" stroke="#c78a1a" stroke-width="2.5"/><polygon points="40,29 46,36 38,35" fill="#c78a1a"/><line x1="17" y1="24" x2="40" y2="35" stroke="#ffd166" stroke-width="2.5"/><polygon points="42,32 47,39 40,38" fill="#ffd166"/>'),
  'hyf-ult': IC('<polygon points="24,4 33,9 41,16 44,26 40,36 32,42 24,44 16,42 8,36 4,26 7,16 15,9" fill="none" stroke="#fbbf24" stroke-width="1.5"/><circle cx="22" cy="22" r="9" fill="#c78a1a"/><circle cx="22" cy="22" r="7" fill="#ffc84a"/><line x1="13" y1="22" x2="17" y2="22" stroke="#c78a1a" stroke-width="2"/><line x1="27" y1="22" x2="31" y2="22" stroke="#c78a1a" stroke-width="2"/><line x1="22" y1="13" x2="22" y2="17" stroke="#c78a1a" stroke-width="2"/><line x1="22" y1="27" x2="22" y2="31" stroke="#c78a1a" stroke-width="2"/><circle cx="22" cy="22" r="2.2" fill="#c78a1a"/><line x1="33" y1="36" x2="40" y2="42" stroke="#ffc84a" stroke-width="2.5"/><polygon points="38,37 43,44 36,43" fill="#ffc84a"/>'),
  'hyf-passive': IC('<polygon points="24,6 39,24 24,42 9,24" fill="#c78a1a"/><polygon points="24,6 39,24 24,42 24,24" fill="#ffc84a"/><circle cx="24" cy="24" r="5" fill="#0f172a"/><circle cx="24" cy="24" r="2.5" fill="#ffc84a"/>'),
  // 王浩哲 · 刺客 (紫 #9a4dff / 暗 #6f2fbf / 高光 #c9a3ff; 与 Rust 特效色 0x9a4dff 一致)
  'whz-s1': IC('<polygon points="13,25 29,13 22,24 29,35 13,25" fill="#9a4dff"/><polygon points="13,25 22,24 29,35 18,32 13,25" fill="#6f2fbf"/><line x1="6" y1="15" x2="11" y2="15" stroke="#c9a3ff" stroke-width="2"/><line x1="4" y1="24" x2="9" y2="24" stroke="#c9a3ff" stroke-width="2"/><line x1="6" y1="33" x2="11" y2="33" stroke="#c9a3ff" stroke-width="2"/>'),
  'whz-s2': IC('<polygon points="12,40 26,26 32,32 18,46" fill="#9a4dff"/><polygon points="18,46 32,32 28,36 24,46" fill="#6f2fbf"/><line x1="30" y1="20" x2="38" y2="12" stroke="#c9a3ff" stroke-width="2"/><line x1="34" y1="24" x2="42" y2="18" stroke="#c9a3ff" stroke-width="2"/><line x1="38" y1="30" x2="44" y2="24" stroke="#c9a3ff" stroke-width="2"/>'),
  'whz-ult': IC('<polygon points="24,4 33,9 41,16 44,26 40,36 32,42 24,44 16,42 8,36 4,26 7,16 15,9" fill="none" stroke="#fbbf24" stroke-width="1.5"/><polygon points="14,14 22,10 22,26 14,30" fill="#6f2fbf"/><polygon points="26,18 34,14 34,30 26,34" fill="#9a4dff"/><line x1="22" y1="20" x2="26" y2="22" stroke="#c9a3ff" stroke-width="2"/><line x1="22" y1="25" x2="26" y2="27" stroke="#c9a3ff" stroke-width="2"/><circle cx="34" cy="14" r="1.8" fill="#c9a3ff"/>'),
  'whz-passive': IC('<circle cx="24" cy="24" r="11" stroke="#9a4dff" stroke-width="2"/><line x1="13" y1="24" x2="17" y2="24" stroke="#9a4dff" stroke-width="2"/><line x1="31" y1="24" x2="35" y2="24" stroke="#9a4dff" stroke-width="2"/><line x1="24" y1="13" x2="24" y2="17" stroke="#9a4dff" stroke-width="2"/><line x1="24" y1="31" x2="24" y2="35" stroke="#9a4dff" stroke-width="2"/><circle cx="24" cy="24" r="3.5" fill="#9a4dff"/><line x1="24" y1="24" x2="31" y2="17" stroke="#c9a3ff" stroke-width="2"/>'),
  // 刘泽中 · 幻术 (冰蓝 #55b8ff / 暗 #2f7fb0 / 高光 #a8ddff; 与 HUD HudButtons 同源)
  'lzz-s1': IC('<polygon points="12,38 12,18 20,10 20,38" fill="#55b8ff"/><polygon points="24,38 24,16 32,8 32,38" fill="#2f7fb0"/><line x1="16" y1="21" x2="19" y2="23" stroke="#a8ddff" stroke-width="2"/><circle cx="30" cy="12" r="2" fill="#a8ddff"/>'),
  'lzz-s2': IC('<polygon points="8,38 8,22 16,14 16,38" fill="#2f7fb0"/><circle cx="22" cy="20" r="3.5" fill="#55b8ff"/><circle cx="27" cy="28" r="2.5" fill="#2f7fb0"/><line x1="31" y1="16" x2="40" y2="8" stroke="#a8ddff" stroke-width="2.5"/><polygon points="38,6 43,12 35,12" fill="#a8ddff"/>'),
  'lzz-ult': IC('<polygon points="24,4 33,9 41,16 44,26 40,36 32,42 24,44 16,42 8,36 4,26 7,16 15,9" fill="none" stroke="#fbbf24" stroke-width="1.5"/><circle cx="20" cy="24" r="5.5" fill="#55b8ff"/><circle cx="28" cy="24" r="5.5" fill="#55b8ff"/><polygon points="15,27 33,27 24,39" fill="#55b8ff"/><circle cx="22" cy="21" r="2" fill="#a8ddff"/><circle cx="27" cy="28" r="1.6" fill="#a8ddff"/><line x1="8" y1="11" x2="14" y2="15" stroke="#a8ddff" stroke-width="2"/><line x1="40" y1="11" x2="34" y2="15" stroke="#a8ddff" stroke-width="2"/>'),
  'lzz-passive': IC('<circle cx="24" cy="24" r="12" stroke="#55b8ff" stroke-width="2"/><circle cx="24" cy="24" r="7" fill="#2f7fb0"/><path d="M 20 21 A 5 5 0 0 1 28 21 L 24 28 Z" fill="#55b8ff"/><line x1="24" y1="24" x2="31" y2="18" stroke="#a8ddff" stroke-width="2"/>'),
};

let callbacks: HeroSelectCallbacks | null = null;

/** 构建选人界面 (v0.55.9): 左侧英雄列表 + 右侧大立绘/技能按钮/属性 (幂等) */
export async function initHeroSelect(cb: HeroSelectCallbacks): Promise<void> {
  callbacks = cb;
  const list = document.getElementById('hs2-list');
  if (!list || list.childElementCount > 0) return;
  bindSkillPopClose();
  let assets = await loadAssets(); // v1.3.3 资产/解锁 (无 token→null→全解锁)

  const rootEl = document.getElementById('hero-select');
  const heroes = Object.values(HEROES) as HeroDef[];
  const art = document.getElementById('hs2-art');
  const nameEl = document.getElementById('hs2-name');
  const titleEl = document.getElementById('hs2-title');
  const roleEl = document.getElementById('hs2-role');
  const skillsEl = document.getElementById('hs2-skills');
  const statsEl = document.getElementById('hs2-stats');
  const subEl = document.getElementById('select-sub');
  const lockNoteEl = document.getElementById('hs-locknote');
  const confirmBtnEl = document.getElementById('btn-hs2-confirm') as HTMLButtonElement | null;

  /** 刷新左下「英雄解锁」进度卡 (已解锁数 + 斜切进度条) */
  const refreshProgress = (): void => {
    const unlockedCount = heroes.filter((h) => isHeroUnlocked(h.id as HeroId, assets)).length;
    const cntEl = document.getElementById('hs-unlock-count');
    if (cntEl) cntEl.textContent = `${unlockedCount}/${heroes.length}`;
    const pipsEl = document.getElementById('hs-pips');
    if (pipsEl) {
      if (pipsEl.childElementCount !== heroes.length) {
        pipsEl.innerHTML = heroes.map(() => '<i></i>').join('');
      }
      Array.from(pipsEl.children).forEach((el, i) => el.classList.toggle('on', i < unlockedCount));
    }
    const noteEl = document.getElementById('hs-progress-note');
    if (noteEl) {
      noteEl.textContent = unlockedCount >= heroes.length
        ? '全部英雄已解锁 · 随时锁定出战'
        : `还差 ${heroes.length - unlockedCount} 名英雄 · 未解锁可在商城用金币解锁`;
    }
  };

  /** 渲染右侧舞台: 大立绘 + 名称/称号/定位 + 技能按钮 + 属性 */
  const render = (hero: HeroDef, unlocked = true): void => {
    if (!art || !nameEl || !titleEl || !roleEl || !skillsEl || !statsEl) return;
    const hex = '#' + hero.color.toString(16).padStart(6, '0');
    rootEl?.style.setProperty('--ha', hex);
    rootEl?.classList.toggle('locked', !unlocked);
    art.innerHTML = `<div class="hs-frame"><img src="${hero.portrait.replace(/^\//, '')}" alt="${hero.name}" draggable="false" /></div><div class="hs-lockstamp">未解锁</div>`;
    nameEl.textContent = hero.name;
    titleEl.textContent = hero.title;
    roleEl.textContent = ROLE_LABEL[hero.role] ?? '';
    if (subEl) subEl.textContent = hero.counterText || '先击杀对方 3 次获胜';
    if (lockNoteEl) {
      lockNoteEl.textContent = unlocked
        ? ''
        : `未解锁 · 在左侧名册点击该英雄，可花 ${heroUnlockCost(hero.id as HeroId)} 金币购买`;
    }
    if (confirmBtnEl) {
      confirmBtnEl.disabled = !unlocked;
      confirmBtnEl.innerHTML = unlocked
        ? '<span class="cta-main">锁定出战</span><span class="cta-side">进入对局 →</span>'
        : '<span class="cta-main">未解锁</span><span class="cta-side">金币解锁</span>';
    }

    skillsEl.innerHTML = '';
    let small = 0;
    for (const s of hero.skills) {
      const key = s.type === 'active-ultimate' ? '大招' : s.type === 'passive' ? '被动' : `${++small}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hs2-skill-btn';
      btn.innerHTML =
        `<span class="hs2s-icon">${SKILL_ICONS[s.id] ?? ''}</span>` +
        `<span class="hs2s-key">${key}</span>` +
        `<span class="hs2s-name">${s.name}</span>`;
      btn.addEventListener('click', () => showSkillPop(btn, key, s));
      skillsEl.appendChild(btn);
    }

    statsEl.innerHTML = '';
    const st: [keyof HeroDef['stats'], string][] = [
      ['maxHp', '生命'], ['attackDamage', '攻击'], ['attackSpeed', '攻速'], ['moveSpeed', '移速'],
    ];
    for (const [k, label] of st) {
      const v = Number(hero.stats[k]) || 0;
      const max = STAT_MAX[k] ?? 1;
      const pct = Math.min(100, Math.round((v / max) * 100));
      const w = document.createElement('div');
      w.className = 'hs2-stat';
      w.innerHTML = `<div class="hs2st-k"><span>${label}</span><b>${v}</b></div><div class="hs2st-bar"><i style="width:${pct}%"></i></div>`;
      statsEl.appendChild(w);
    }

    // 舞台切换淡入 (列表点击后立绘灵动出现)
    art.style.animation = 'none';
    void art.offsetWidth;
    art.style.animation = 'pageIn 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
  };

  heroes.forEach((hero, i) => {
    const unlocked = isHeroUnlocked(hero.id as HeroId, assets);
    const cost = heroUnlockCost(hero.id as HeroId);
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'hs2-item' + (i === 0 ? ' active' : '') + (unlocked ? '' : ' locked');
    item.dataset.heroId = hero.id;
    const lockBadge = unlocked ? '' : `<span class="hs2i-lock"><span class="hs2i-lock-price">${fmt(cost)} 金</span></span>`;
    item.innerHTML =
      `<img class="hs2i-ava" src="${hero.avatar.replace(/^\//, '')}" alt="${hero.name}" draggable="false" />` +
      `<span><span class="hs2i-name">${hero.name}</span><span class="hs2i-role">${ROLE_LABEL[hero.role] ?? ''}</span>${lockBadge}</span>`;
    item.addEventListener('click', () => {
      hideSkillPop();
      list.querySelectorAll('.hs2-item').forEach((e) => e.classList.remove('active'));
      item.classList.add('active');
      const unlockedNow = isHeroUnlocked(hero.id as HeroId, assets);
      render(hero, unlockedNow);
      if (!unlockedNow) {
        // 未解锁: 点击尝试购买 (金币足→确认; 不足→提示)
        void (async () => {
          const costNow = heroUnlockCost(hero.id as HeroId);
          const a = await loadAssets(true);
          if (a && a.gold >= costNow) {
            if (window.confirm(`解锁「${hero.name}」需 ${costNow} 金币（当前 ${a.gold}），确认购买？`)) {
              const res = await buyHero(hero.id as HeroId);
              if (res === 'ok') {
                callbacks?.toast(`已解锁「${hero.name}」`);
                assets = await loadAssets(true);
                item.classList.remove('locked');
                item.querySelector('.hs2i-lock')?.remove();
                refreshProgress();
                render(hero, isHeroUnlocked(hero.id as HeroId, assets));
              } else if (res === 'insufficient') callbacks?.toast('金币不足');
              else callbacks?.toast('购买失败');
            }
          } else {
            callbacks?.toast(`解锁「${hero.name}」需 ${costNow} 金币，当前 ${a ? a.gold : 0}`);
          }
        })();
      }
    });
    list.appendChild(item);
  });

  // 默认选中第一个英雄
  render(heroes[0], isHeroUnlocked(heroes[0].id as HeroId, assets));
  refreshProgress();

  // 确认出战 → 回调集成者 (main.ts 决定在线/离线 + 地图流程)
  const confirmBtn = document.getElementById('btn-hs2-confirm');
  if (confirmBtn && !confirmBtn.dataset.bound) {
    confirmBtn.dataset.bound = '1';
    confirmBtn.addEventListener('click', () => {
      void (async () => {
        const active = list.querySelector<HTMLElement>('.hs2-item.active');
        const heroId = active?.dataset.heroId as HeroId | undefined;
        if (!heroId) {
          callbacks?.toast('请先选择英雄');
          return;
        }
        const a = await loadAssets();
        if (!isHeroUnlocked(heroId, a)) {
          callbacks?.toast(`「${HEROES[heroId]?.name ?? '该英雄'}」未解锁，需 ${heroUnlockCost(heroId)} 金币`);
          return;
        }
        hideSkillPop();
        callbacks?.onConfirm(heroId);
      })();
    });
  }
}

/** 技能详情弹窗 (v0.57.5): 从技能按钮处弹出, 内容完整且不超出视口 (小屏横屏适配方案核心) */
function showSkillPop(anchor: HTMLElement, key: string, skill: SkillDef): void {
  const pop = document.getElementById('skill-pop');
  const card = pop?.querySelector<HTMLElement>('.sp-card');
  const spKey = document.getElementById('sp-key');
  const spCd = document.getElementById('sp-cd');
  const spName = document.getElementById('sp-name');
  const spDesc = document.getElementById('sp-desc');
  if (!pop || !card || !spKey || !spCd || !spName || !spDesc) return;
  spKey.textContent = key;
  spCd.textContent = skill.cooldown > 0 ? `冷却 ${skill.cooldown}s` : '被动';
  spName.textContent = skill.name;
  spDesc.textContent = skill.description;
  pop.classList.remove('hidden');
  // 先量后定位: 卡片在按钮上方居中, 上方空间不足则翻到按钮下方, 最后钳制在视口内
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const br = anchor.getBoundingClientRect();
  const gap = 8;
  let top = br.top - ch - gap;
  if (top < gap) top = br.bottom + gap;
  const left = Math.max(gap, Math.min(br.left + br.width / 2 - cw / 2, window.innerWidth - cw - gap));
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

/** 关闭技能详情弹窗 */
export function hideSkillPop(): void {
  document.getElementById('skill-pop')?.classList.add('hidden');
}

/** 技能弹窗关闭绑定 (一次性): 关闭按钮 + 点击遮罩空白 */
function bindSkillPopClose(): void {
  const pop = document.getElementById('skill-pop');
  if (!pop || pop.dataset.bound) return;
  pop.dataset.bound = '1';
  document.getElementById('btn-sp-close')?.addEventListener('click', hideSkillPop);
  pop.addEventListener('click', (e) => {
    if (e.target === pop) hideSkillPop();
  });
}
