// 英雄配置 — 两名英雄的定义数据
// 克制设计: 武小钧(爆发) vs 张轩浩(持续)
// 爆发克持续: 短窗口高伤害秒杀，不给回血机会
// 持续克爆发: 高血量+护甲+自疗，扛过爆发后消耗致胜

import type { HeroDef, HeroId } from '@core/types';

export const HEROES: Record<HeroId, HeroDef> = {
  wuxiaojun: {
    id: 'wuxiaojun',
    name: '武小钧',
    title: '烈焰突袭',
    portrait: '/assets/heroes/wuxiaojun-portrait.webp',
    avatar: '/assets/heroes/wuxiaojun-avatar.webp',
    role: 'burst',
    counterText: '爆发型 — 短窗口高伤害，克制持续型英雄',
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
      { id: 'wj-s1', name: '烈焰冲锋', type: 'active-small', cooldown: 6, manaCost: 0, description: '向前冲刺，对路径上敌人造成伤害' },
      { id: 'wj-s2', name: '灼烧之击', type: 'active-small', cooldown: 8, manaCost: 0, description: '强化下次普攻，附带灼烧' },
      { id: 'wj-ult', name: '焚天烈焰', type: 'active-ultimate', cooldown: 10, manaCost: 0, description: '烈焰灼烧目标，2 秒内持续造成伤害并减速', directional: true },
      { id: 'wj-passive', name: '燃血', type: 'passive', cooldown: 0, manaCost: 0, description: '血量越低攻击力越高' },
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
      { id: 'zx-ult', name: '大地回春', type: 'active-ultimate', cooldown: 25, manaCost: 0, description: '持续回复大量生命值' },
      { id: 'zx-passive', name: '不屈', type: 'passive', cooldown: 0, manaCost: 0, description: '受击时减少技能冷却' },
    ],
  },
};

export function getHeroDef(id: HeroId): HeroDef {
  return HEROES[id];
}
