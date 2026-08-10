// 第 1 章战役数据 — 垂直切片 (工单-战役模式核心-AI3-20260810)
// 节点图 + 战斗配置 + 敌人数值模板; 剧情脚本 (storyId) 由 AI-4 过场工单消费
// 数值对齐 PRD: 杂兵 500血/40攻 (1 人队伍) / ×1.2 校准 2 人队伍; Boss 2200血/65攻 + 狂暴

import type { HeroDef } from '../core/types';
import type { CampaignBattleDef } from '../core/CampaignSim';
import { HEROES } from '../config/heroes';

/** 敌人/Boss 占位立绘 — AI-1 原创形象素材到位后替换引用 (玩法不阻塞) */
const PLACEHOLDER_PORTRAIT = '/assets/heroes/zhangxuanhao-portrait.webp';
const PLACEHOLDER_AVATAR = '/assets/heroes/zhangxuanhao-avatar.webp';

/** 我方队伍 (剧情渐进: 武小钧 → 张轩浩) */
export const WUXIAOJUN_DEF: HeroDef = HEROES.wuxiaojun;
export const ZHANGXUANHAO_DEF: HeroDef = HEROES.zhangxuanhao;

/** 杂兵模板 (1 人队伍校准) — 无技能 (Skills.execute 按 id 分发, campaign-* 走默认只普攻) */
function makeMob(maxHp: number): HeroDef {
  return {
    id: 'campaign-mob',
    name: '军团兵',
    title: '掠锋军团',
    portrait: PLACEHOLDER_PORTRAIT,
    avatar: PLACEHOLDER_AVATAR,
    role: 'sustain',
    counterText: '',
    stats: { maxHp, hpRegen: 2, moveSpeed: 300, attackDamage: 40, attackRange: 250, attackSpeed: 1.0, armor: 0.1, lifesteal: 0 },
    skills: [
      { id: 'cm-mob-0', name: '整备', type: 'passive', cooldown: 0, manaCost: 0, description: '' },
      { id: 'cm-mob-1', name: '整备', type: 'passive', cooldown: 0, manaCost: 0, description: '' },
      { id: 'cm-mob-2', name: '整备', type: 'passive', cooldown: 0, manaCost: 0, description: '' },
    ],
  };
}

/** Boss 模板 (id = CAMPAIGN_BOSS_ID 触发狂暴) — 无技能, 高血量 + 狂暴 (<50% 攻速/移速 ×1.5) */
function makeBoss(maxHp: number): HeroDef {
  return {
    id: 'campaign-boss',
    name: '暗影统帅',
    title: '掠锋之敌',
    portrait: PLACEHOLDER_PORTRAIT,
    avatar: PLACEHOLDER_AVATAR,
    role: 'sustain',
    counterText: '',
    stats: { maxHp, hpRegen: 3, moveSpeed: 280, attackDamage: 65, attackRange: 260, attackSpeed: 1.1, armor: 0.15, lifesteal: 0 },
    skills: [
      { id: 'cm-boss-0', name: '碾压', type: 'passive', cooldown: 0, manaCost: 0, description: '' },
      { id: 'cm-boss-1', name: '碾压', type: 'passive', cooldown: 0, manaCost: 0, description: '' },
      { id: 'cm-boss-2', name: '碾压', type: 'passive', cooldown: 0, manaCost: 0, description: '' },
    ],
  };
}

// —— 数值校准: 1 人队伍 ×1.0, 2 人队伍 ×1.2 (PRD 三) ——
const MOB_1P = makeMob(500);   // 教学战斗 (1 人)
const MOB_2P = makeMob(600);   // 队伍战/Boss 战前波 (2 人, ×1.2)
const BOSS_2P = makeBoss(2640); // Boss (2 人, 2200×1.2)

// —— 战斗定义 ——
/** 战斗① 教学: 武小钧 solo vs 1 杂兵 (旧城烽火) */
export const BATTLE_TUTORIAL: CampaignBattleDef = {
  mapId: 'campaign',
  allies: [WUXIAOJUN_DEF],
  waves: [{ enemies: [MOB_1P] }],
  difficulty: 'rookie',
};

/** 战斗② 清剿 (选择 A 路线): 2 人队伍 vs 2 杂兵 (旧城烽火) */
export const BATTLE_CLEAR: CampaignBattleDef = {
  mapId: 'campaign',
  allies: [WUXIAOJUN_DEF, ZHANGXUANHAO_DEF],
  waves: [{ enemies: [MOB_2P, MOB_2P] }],
  difficulty: 'normal',
};

/** Boss 战: 2 人队伍, 波1×1 → 波2×2 → Boss (狂暴) — 遗迹祭坛 */
export const BATTLE_BOSS: CampaignBattleDef = {
  mapId: 'bossarena',
  allies: [WUXIAOJUN_DEF, ZHANGXUANHAO_DEF],
  waves: [
    { enemies: [MOB_2P] },
    { enemies: [MOB_2P, MOB_2P] },
    { enemies: [BOSS_2P] },
  ],
  difficulty: 'hard',
};

// —— 节点图 ——

export type CampaignNodeType = 'battle' | 'event' | 'story';

export interface CampaignNode {
  id: string;
  type: CampaignNodeType;
  title: string;
  /** battle: 战斗配置 */
  battle?: CampaignBattleDef;
  /** event: 选择分支 (label → 下一节点 id) */
  choices?: { label: string; next: string }[];
  /** story: 剧情脚本 id (AI-4 过场消费) */
  storyId?: string;
  /** 顺序推进的下一节点 */
  next?: string;
}

/** 第 1 章节点图 (6 节点: 剧情×3 + 战斗×3 + 选择事件) */
export const CHAPTER1: CampaignNode[] = [
  {
    id: 'n1',
    type: 'story',
    title: '序幕',
    storyId: 'ch1-open',
    next: 'n2',
  },
  {
    id: 'n2',
    type: 'battle',
    title: '初战',
    battle: BATTLE_TUTORIAL,
    next: 'n3',
  },
  {
    id: 'n3',
    type: 'story',
    title: '援军',
    storyId: 'ch1-ally',
    next: 'n4',
  },
  {
    id: 'n4',
    type: 'event',
    title: '抉择',
    choices: [
      { label: '稳健清剿', next: 'n5' },
      { label: '直捣敌营', next: 'n6' },
    ],
  },
  {
    id: 'n5',
    type: 'battle',
    title: '清剿',
    battle: BATTLE_CLEAR,
    next: 'n6',
  },
  {
    id: 'n6',
    type: 'battle',
    title: '决战',
    battle: BATTLE_BOSS,
    next: 'n7',
  },
  {
    id: 'n7',
    type: 'story',
    title: '终局',
    storyId: 'ch1-end',
  },
];

/** 按 id 查节点 */
export function chapterNode(id: string): CampaignNode | undefined {
  return CHAPTER1.find((n) => n.id === id);
}

/** 章节起始节点 */
export const CHAPTER1_START = 'n1';
