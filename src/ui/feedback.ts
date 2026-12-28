// AI-1 独占 (ADR-0006): 对局反馈系统 — 伤害飘字 / 击杀 toast / 操作提示
// 自 src/main.ts 纯搬移 (拆分瘦身工单 v0.90.0), 行为零变化 — 禁止顺手重构
import { Container, Text, Graphics } from 'pixi.js';
import { gameApp } from '../main';
import { uiFontFamily } from './heroStatus';

/** 伤害飘字系统 (世界层上飘 + 淡入淡出; v1.3.14 对象池化 — 原来每帧 new Text 无对象池, 高频交战频繁创建/销毁 Text 触发 GC 与纹理重建) */
export function createPopupSystem(): {
  spawn(x: number, y: number, dmg: number, color: number, big: boolean, heal?: boolean): void;
  update(): void;
} {
  const active: { text: Text; vy: number; timer: number }[] = [];
  /** 对象池: 已归还(不在 world) 的 Text 复用, 避免每帧 new/destroy */
  const free: Text[] = [];
  const MAX_POOL = 48; // 防极端泄漏
  /** 取一个 Text (池中有则复用, 否则新建) */
  const acquire = (): Text => {
    let t = free.pop();
    if (!t) {
      t = new Text({
        text: '',
        style: { fontFamily: 'monospace', fontSize: 18, fill: 0xffffff, fontWeight: 'bold', stroke: { color: 0x000000, width: 3 } },
      });
    }
    return t;
  };
  /** 归还 Text 到池 (从 world 摘下; 超过池上限才真正销毁) */
  const release = (t: Text): void => {
    gameApp.world.removeChild(t);
    if (free.length < MAX_POOL) free.push(t);
    else t.destroy();
  };
  return {
    spawn: (x, y, dmg, color, big, heal = false) => {
      const t = acquire();
      t.text = heal ? `+${dmg}` : `-${dmg}`;
      t.style.fontSize = big ? 26 : 18;
      t.style.fill = color;
      t.anchor.set(0.5, 1);
      t.x = x + (Math.random() * 30 - 15);
      t.y = y - 34;
      t.zIndex = 200;
      t.alpha = 1;
      gameApp.world.addChild(t);
      active.push({ text: t, vy: 46 + Math.random() * 20, timer: 0 });
    },
    update: () => {
      for (let i = active.length - 1; i >= 0; i--) {
        const p = active[i];
        p.timer += 1 / 60;
        p.text.y -= p.vy / 60;
        if (p.timer < 0.12) {
          p.text.alpha = p.timer / 0.12;
        } else if (p.timer > 0.85) {
          p.text.alpha = Math.max(0, 1 - (p.timer - 0.85) / 0.25);
        }
        if (p.timer >= 1.1) {
          release(p.text);
          active.splice(i, 1);
        }
      }
    },
  };
}

/** 击杀 toast 系统 (HUD 顶部浮动, 2 秒后淡出; y 为顶部偏移) */
export function createToastSystem(y: number): {
  spawn(msg: string, color: number): void;
  update(): void;
} {
  const toasts: { text: Text; timer: number }[] = [];
  return {
    spawn: (msg, color) => {
      const t = new Text({
        text: msg,
        style: { fontFamily: uiFontFamily(), fontSize: 18, fill: color, fontWeight: 'bold' },
      });
      t.anchor.set(0.5);
      t.x = gameApp.screen.width / 2;
      t.y = y;
      t.alpha = 0;
      gameApp.hud.addChild(t);
      toasts.push({ text: t, timer: 0 });
    },
    update: () => {
      for (let i = toasts.length - 1; i >= 0; i--) {
        const t = toasts[i];
        t.timer += 1 / 60;
        if (t.timer < 0.2) {
          t.text.alpha = t.timer / 0.2;
        } else if (t.timer > 2) {
          t.text.alpha = Math.max(0, 1 - (t.timer - 2));
        }
        if (t.timer >= 3) {
          t.text.destroy();
          toasts.splice(i, 1);
        }
      }
    },
  };
}

/** 操作提示 (屏幕中下部浮动, 5 秒后淡出) */
export function createHintTip(text: string): { container: Container; update(): void } {
  const tipText = new Text({ text, style: { fontFamily: uiFontFamily(), fontSize: 15, fill: 0xffffff } });
  tipText.anchor.set(0.5);
  const tipBg = new Graphics();
  tipBg.roundRect(0, 0, tipText.width + 32, 36, 18).fill({ color: 0x000000, alpha: 0.55 });
  tipText.x = tipBg.width / 2;
  tipText.y = 18;
  const hint = new Container();
  hint.addChild(tipBg, tipText);
  hint.pivot.set(tipBg.width / 2, 18);
  hint.x = gameApp.screen.width / 2;
  hint.y = gameApp.screen.height / 2 - 50;
  gameApp.hud.addChild(hint);
  let hintElapsed = false;
  let hintTimer = 0;
  return {
    container: hint,
    update: () => {
      if (hintElapsed) return;
      hintTimer += 1 / 60;
      if (hintTimer > 5) {
        hint.alpha = Math.max(0, 1 - (hintTimer - 5));
        if (hintTimer >= 6) {
          hint.destroy();
          hintElapsed = true;
        }
      }
    },
  };
}
