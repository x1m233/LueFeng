// 第 1 章战役对白脚本 — 原创台词 (AI-1 提供, AI-4 过场演出消费同一数据)
// 结构: CampaignScript { id, lines: CampaignLine[] }; 说话人立绘用 HEROES 配置引用

import type { HeroDef } from '../core/types';
import { HEROES } from '../config/heroes';

export interface CampaignLine {
  /** 说话人 (旁白 = 无立绘) */
  speaker: string;
  text: string;
  /** 立绘 (头像); 缺省用 HEROES 按 speaker 匹配, 旁白无 */
  portrait?: string;
}

export interface CampaignScript {
  id: string;
  lines: CampaignLine[];
}

const WJ: HeroDef = HEROES.wuxiaojun;
const ZX: HeroDef = HEROES.zhangxuanhao;

/** 第 1 章剧情脚本 (storyId → 对白); 正式过场演出由 AI-4 消费, 此处为 UI 骨架 + 原创台词 */
export const CAMPAIGN_SCRIPTS: Record<string, CampaignScript> = {
  'ch1-open': {
    id: 'ch1-open',
    lines: [
      { speaker: '旁白', text: '掠锋边境，风沙漫卷。军情急报：敌部集结于前线营地，意图突破防线。' },
      { speaker: '武小钧', text: '就我一个先锋探路。军令如山——开路！', portrait: WJ.portrait },
    ],
  },
  'ch1-ally': {
    id: 'ch1-ally',
    lines: [
      { speaker: '武小钧', text: '这批杂兵不顶用。前面还有硬仗……', portrait: WJ.portrait },
      { speaker: '张轩浩', text: '武小钧！赶上了。要塞军令：我随你同行，互为后盾。', portrait: ZX.portrait },
      { speaker: '武小钧', text: '张轩浩，有你顶着，我可放开手打了。', portrait: WJ.portrait },
      { speaker: '旁白', text: '队友加入：张轩浩入队。长按「切换」可自由操控任意一名队员。' },
    ],
  },
  'ch1-end': {
    id: 'ch1-end',
    lines: [
      { speaker: '旁白', text: '暗影统帅轰然倒下，前线营地重归寂静。' },
      { speaker: '武小钧', text: '赢了。兄弟，下一站……我们继续开路。', portrait: WJ.portrait },
      { speaker: '张轩浩', text: '同生共死，一路到底。', portrait: ZX.portrait },
    ],
  },
};

/** 按 storyId 取脚本 (缺失返回 null, 调用方显示骨架占位) */
export function campaignScript(id: string): CampaignScript | null {
  return CAMPAIGN_SCRIPTS[id] ?? null;
}
