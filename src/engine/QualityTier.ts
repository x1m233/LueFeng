// 画质分档检测 — 手机端优先，自动识别设备能力，选择最佳画质档位
// ADR-0002: 性能第一，帧率稳定优先于画质
// 手机端为主：主流手机命中 high，分辨率随设备像素比提升，避免画面模糊
// (还原 60 版: 移除 custom 自定义档)

import type { QualityTier, QualityConfig } from '@core/types';
import { QUALITY_PRESETS } from '@core/types';

/** 检测设备能力，返回推荐画质档位 (移动端优先) */
export function detectQualityTier(): QualityTier {
  const cores = navigator.hardwareConcurrency || 4;
  // deviceMemory 为非标准属性 (仅 Chrome/部分浏览器), 用类型扩展代替 as any
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory || 4; // GB
  const dpr = window.devicePixelRatio || 1;
  // 物理像素尺寸 (CSS 像素 × 像素比) — 判断屏幕是否高清屏
  const screen = Math.max(window.screen.width, window.screen.height) * dpr;

  // 旗舰: 8 核 + 大内存 (主流手机均满足)
  if (cores >= 8 && memory >= 4) return 'high';
  // 主流: 4 核 + 2GB 以上
  if (cores >= 4 && memory >= 2) return 'medium';
  // 低端: 老设备 / 内存不足 / 低分辨率屏
  if (screen < 1080 || cores < 4 || memory < 2) return 'low';

  return 'medium';
}

/** 获取画质配置 (带 localStorage 覆盖) */
export function getQualityConfig(): QualityConfig {
  const saved = localStorage.getItem('yjh-quality') as QualityTier | null;
  const tier = saved && saved in QUALITY_PRESETS ? saved : detectQualityTier();
  return QUALITY_PRESETS[tier];
}

/** 手动切换画质档位 (设置界面调用) */
export function setQualityTier(tier: QualityTier): void {
  localStorage.setItem('yjh-quality', tier);
}
