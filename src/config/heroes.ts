// 英雄配置 — 两名英雄的定义数据
// 克制设计: 武小钧(爆发) vs 张轩浩(持续)
// 爆发克持续: 短窗口高伤害秒杀，不给回血机会
// 持续克爆发: 高血量+护甲+自疗，扛过爆发后消耗致胜

import type { HeroDef, HeroId } from '@core/types';

export const HEROES: Record<HeroId, HeroDef> = {
  wuxiaojun: {
    id: 'wuxiaojun',
    name: '武小钧',
    title: '嗜血狂戈',
    portrait: '/assets/heroes/wuxiaojun-portrait.webp',
    avatar: '/assets/heroes/wuxiaojun-avatar.webp',
    role: 'burst',
    counterText: '爆发型 — 短窗口高伤害，克制持续型英雄',
    color: 0xef4444, // 武小钧 · 红
    stats: {
      maxHp: 650,
      hpRegen: 3,
      moveSpeed: 320,
      attackDamage: 85,
      attackRange: 140,
      attackSpeed: 1.25,
      armor: 0.15,
      lifesteal: 8,
    },
    skills: [
      { id: 'wj-s1', name: '掠影疾冲', type: 'active-small', cooldown: 6, manaCost: 0, description: '向前冲刺，对路径上敌人造成伤害' },
      { id: 'wj-s2', name: '瞬锋淬势', type: 'active-small', cooldown: 8, manaCost: 0, description: '强化下次普攻，附带灼烧' },
      { id: 'wj-ult', name: '蚀骨羁敌', type: 'active-ultimate', cooldown: 10, manaCost: 0, description: '烈焰灼烧目标，2 秒内持续造成伤害并减速', directional: true },
      { id: 'wj-passive', name: '噬血', type: 'passive', cooldown: 0, manaCost: 0, description: '血量越低攻击力越高' },
    ],
  },

  zhangxuanhao: {
    id: 'zhangxuanhao',
    name: '张轩浩',
    title: '磐石之盾',
    portrait: '/assets/heroes/zhangxuanhao-portrait.webp',
    avatar: '/assets/heroes/zhangxuanhao-avatar.webp',
    role: 'sustain',
    counterText: '持续型 — 高血量自疗，克制爆发型英雄',
    color: 0x22c55e, // 张轩浩 · 绿
    stats: {
      maxHp: 850,
      hpRegen: 5,
      moveSpeed: 280,
      attackDamage: 48,
      attackRange: 110,
      attackSpeed: 0.9,
      armor: 0.22,
      lifesteal: 0,
    },
    skills: [
      { id: 'zx-s1', name: '磐石重击', type: 'active-small', cooldown: 5, manaCost: 0, description: '重击地面，减速周围敌人' },
      { id: 'zx-s2', name: '坚韧护盾', type: 'active-small', cooldown: 10, manaCost: 0, description: '获得护盾，吸收伤害' },
      { id: 'zx-ult', name: '大地回春', type: 'active-ultimate', cooldown: 15, manaCost: 0, description: '持续回复大量生命值' },
      { id: 'zx-passive', name: '不屈', type: 'passive', cooldown: 0, manaCost: 0, description: '受击时减少技能冷却' },
    ],
  },

  huyufan: {
    id: 'huyufan',
    name: '胡宇帆',
    title: '追猎之瞳',
    portrait: '/assets/heroes/huyufan-portrait.webp',
    avatar: '/assets/heroes/huyufan-avatar.webp',
    role: 'marksman',
    counterText: '射手型 — 远程压制与风筝，克制爆发型英雄',
    color: 0xfacc15, // 胡宇帆 · 黄
    stats: {
      maxHp: 400,
      hpRegen: 2,
      moveSpeed: 300,
      attackDamage: 60,
      attackRange: 320,
      attackSpeed: 1.8,
      armor: 0.1,
      lifesteal: 5,
    },
    skills: [
      { id: 'hyf-s1', name: '击退弹', type: 'active-small', cooldown: 6, manaCost: 0, description: '对目标造成伤害并击退，打断突进' },
      { id: 'hyf-s2', name: '疾风骤雨', type: 'active-small', cooldown: 10, manaCost: 0, description: '攻速与移速大幅提升，持续 3 秒' },
      { id: 'hyf-ult', name: '致命狙击', type: 'active-ultimate', cooldown: 12, manaCost: 0, description: '对目标造成大量伤害并减速' },
      { id: 'hyf-passive', name: '猎手本能', type: 'passive', cooldown: 0, manaCost: 0, description: '普攻命中后短暂提升移速' },
    ],
  },

  wanghaozhe: {
    id: 'wanghaozhe',
    name: '王浩哲',
    title: '绝命猎手',
    portrait: '/assets/heroes/wanghaozhe-portrait.webp',
    avatar: '/assets/heroes/wanghaozhe-avatar.webp',
    role: 'assassin',
    counterText: '刺客型 — 高机动秒杀收割，克制射手型英雄',
    color: 0x8b5cf6, // 王浩哲 · 紫
    stats: {
      maxHp: 550,
      hpRegen: 3,
      moveSpeed: 340,
      attackDamage: 70,
      attackRange: 160,
      attackSpeed: 1.4,
      armor: 0.12,
      lifesteal: 8,
    },
    skills: [
      { id: 'whz-s1', name: '影袭', type: 'active-small', cooldown: 6, manaCost: 0, description: '向目标方向连续穿插4次，每次造成40点伤害' },
      { id: 'whz-s2', name: '破军斩', type: 'active-small', cooldown: 7, manaCost: 0, description: '目标血量低于30%时造成斩杀伤害，低于20%直接击杀' },
      { id: 'whz-ult', name: '绝影', type: 'active-ultimate', cooldown: 12, manaCost: 0, description: '瞬移至目标身后，短时间攻速大幅提升并隐身' },
      { id: 'whz-passive', name: '猎杀', type: 'passive', cooldown: 0, manaCost: 0, description: '普攻命中后造成额外20%伤害' },
    ],
  },

  // 刘泽中 · 魅惑型 (v0.95.0 新英雄): 幻术分身/假身 + 魅惑控制 — 首个召唤物英雄 (用户拍板方案)
  // 占位立绘: AI-1 抠图素材到位后替换 (素材/英雄原图/刘泽中原图.jpg 已有)
  liuzezhong: {
    id: 'liuzezhong',
    name: '刘泽中',
    title: '魅影幻术',
    portrait: '/assets/heroes/liuzezhong-portrait.webp',
    avatar: '/assets/heroes/liuzezhong-avatar.webp',
    role: 'illusion',
    counterText: '魅惑型 — 幻术分身与魅惑控制，克制爆发型英雄',
    color: 0x3b82f6, // 刘泽中 · 蓝
    stats: {
      maxHp: 450,
      hpRegen: 2,
      moveSpeed: 310,
      attackDamage: 55,
      attackRange: 260,
      attackSpeed: 1.3,
      armor: 0.08,
      lifesteal: 0,
    },
    skills: [
      { id: 'lzz-s1', name: '幻影分身', type: 'active-small', cooldown: 10, manaCost: 0, description: '召唤 1 个分身，自动攻击当前目标（本体 50% 伤害），持续 5 秒' },
      { id: 'lzz-s2', name: '诱饵幻象', type: 'active-small', cooldown: 4, manaCost: 0, description: '原地留假身骗敌，本体向摇杆方向位移脱身；充能 3 次，每 4 秒回充 1 格' },
      { id: 'lzz-ult', name: '魅影乱舞', type: 'active-ultimate', cooldown: 14, manaCost: 0, description: '魅惑目标 1.5 秒，并召唤 2 个分身围攻（本体 40% 伤害）' },
      { id: 'lzz-passive', name: '幻心', type: 'passive', cooldown: 0, manaCost: 0, description: '分身/假身在场时，本体伤害提升 12%' },
    ],
  },
};

// v1.3.31 平台区分: 网页版用 webp(体积优); Android APK(Capacitor WebView 不识别 webp MIME) → 换 png 保证头像/立绘显示
const isCapacitorNative = (): boolean => {
  try {
    const C = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    return typeof C?.isNativePlatform === 'function' && C.isNativePlatform();
  } catch { return false; }
};
if (isCapacitorNative()) {
  for (const h of Object.values(HEROES)) {
    h.portrait = h.portrait.replace('.webp', '.png');
    h.avatar = h.avatar.replace('.webp', '.png');
  }
}

// ============================================================
//  英雄解锁/资产配置 (v1.3.3): 默认开放两位, 其余金币解锁
// ============================================================
/** 默认免费英雄 (选择即玩) */
export const FREE_HEROES: readonly HeroId[] = ['wuxiaojun', 'zhangxuanhao'];
/** 英雄金币解锁价 (gold); 免费英雄为 0 */
export const HERO_COST_GOLD: Record<HeroId, number> = {
  wuxiaojun: 0, zhangxuanhao: 0,
  huyufan: 2000, wanghaozhe: 2500, liuzezhong: 3000,
};
/** 是否默认免费 */
export function isFreeHero(id: HeroId): boolean { return FREE_HEROES.includes(id); }
/** 英雄金币价 (免费=0) */
export function heroCostGold(id: HeroId): number { return HERO_COST_GOLD[id] ?? 0; }
