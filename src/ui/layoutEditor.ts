// AI-1 独占 (ADR-0006): 自定义按键编辑场景 (静态地图 + 可拖动按钮, 保存到 localStorage)
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { createStandardMap } from '@core/MapDef';
import { MapRenderer } from '@engine/MapRenderer';
import { HudButtons } from '@engine/HudButtons';
import { Hero } from '@core/Hero';
import { HEROES } from '@config/heroes';
import { cleanupMatch } from './matchScene';
import { showOverlay } from './lobby';
import { gameApp, input, setLastHud } from '../main';

/** 自定义按键编辑场景: 静态地图 + 可拖动按钮，保存到 localStorage */
export function createLayoutEditor(): void {
  cleanupMatch();
  showOverlay('settings', false);
  document.getElementById('layout-toolbar')!.style.display = 'flex';

  // 静态竞技场背景
  const mapDef = createStandardMap();
  const mapRenderer = new MapRenderer(mapDef, gameApp.quality);
  gameApp.world.addChild(mapRenderer.container);

  // 假英雄 (仅用于构建按钮，不参与战斗)
  const dummy = new Hero(HEROES.wuxiaojun, 'blue', mapDef.blueSpawn);
  const hudButtons = new HudButtons(dummy, input, gameApp);
  // 先重建常驻摇杆 (cleanupMatch 已清空 HUD 层并销毁原摇杆图形), 再进入编辑模式:
  // setEditMode 需要拿到存活的可拖动摇杆容器, 顺序颠倒会导致摇杆无法拖动
  input.ensureJoystickVisible();
  // 编辑模式: 暂停对局摇杆输入, 摇杆只作为整体移动键拖动定位
  input.setEditing(true);
  hudButtons.setEditMode(true);
  setLastHud(hudButtons); // 退出编辑器时随 cleanupMatch 释放监听
  gameApp.hud.addChild(hudButtons.container);

  let exited = false;
  const exit = (): void => {
    if (exited) return;
    exited = true;
    document.getElementById('layout-toolbar')!.style.display = 'none';
    cleanupMatch();
    input.setEditing(false); // 恢复对局摇杆输入
    showOverlay('settings', true);
  };
  document.getElementById('btn-layout-save')!.onclick = () => {
    localStorage.setItem('yjh-button-layout', JSON.stringify(hudButtons.getLayout()));
    localStorage.setItem('yjh-joystick-offset', JSON.stringify(input.getJoystickOffset()));
    exit();
  };
  document.getElementById('btn-layout-cancel')!.onclick = exit;
}
