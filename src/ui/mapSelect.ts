// 选地图界面 (ADR-0006): 由 AI-1 美术/UI 域独占, 其他域只读
// 地图数据列表属 UI 展示层; 实际地图定义(布局/血包/环形)在 @core/MapDef (AI-2 域, 只读引用)
import type { MapId } from '@core/MapDef';

/** 与集成者(main.ts)的交互回调 */
export interface MapSelectCallbacks {
  /** 确认开战: 携带选中地图 id, 由 main.ts 启动对局 */
  onConfirm(mapId: MapId): void;
  /** 返回选英雄 */
  onBack(): void;
  /** 提示消息 */
  toast(msg: string): void;
}

/** 当前选中地图 (localStorage 持久化, v0.55.9) */
let selectedMapId: MapId = (localStorage.getItem('yjh-selected-map') as MapId | null) ?? 'standard';

/** 供集成者(main.ts)读取当前选中地图 */
export function getSelectedMapId(): MapId {
  return selectedMapId;
}

let callbacks: MapSelectCallbacks | null = null;

/** 构建选地图界面 (v0.55.9): 左侧地图列表 + 右侧大地图预览/信息 (幂等) */
export function initMapSelect(cb: MapSelectCallbacks): void {
  callbacks = cb;
  const list = document.getElementById('ms2-list');
  if (!list || list.childElementCount > 0) {
    // 子元素已存在，只刷新选中态
    refreshMapSelection();
    return;
  }

  const maps: { id: MapId; name: string; desc: string; cls: string; label: string; tags: string[] }[] = [
    {
      id: 'standard',
      name: '标准竞技场',
      desc: '2600×1400 开阔场地，自由走位无限制，正面硬刚与拉扯都合适',
      cls: 'map-standard',
      label: '开阔',
      tags: ['开阔地形', '无遮挡', '正面交锋'],
    },
    {
      id: 'ring',
      name: '环形竞技场',
      desc: '中央岛 + 环形跑道 + 4 座连通桥，中央超级血包必争之地',
      cls: 'map-ring',
      label: '环形',
      tags: ['环形跑道', '中央岛屿', '超级血包'],
    },
    {
      id: 'epoch',
      name: '时光裂隙',
      desc: '远古遗迹 / 时间裂隙 / 赛博都市三时代交错，中央时间水晶提供超级回复',
      cls: 'map-epoch',
      label: '三时代',
      tags: ['三区交错', '固定血包', '时间水晶'],
    },
    {
      id: 'canyon',
      name: '断崖峡谷',
      desc: '上下峡谷脊围出中央高台：中路强攻或绕脊包抄，占中者得超级回复',
      cls: 'map-canyon',
      label: '峡谷',
      tags: ['多路径走位', '中央高台', '绕后包抄'],
    },
  ];

  const preview = document.getElementById('ms2-preview');
  const nameEl = document.getElementById('ms2-name');
  const descEl = document.getElementById('ms2-desc');
  const tagsEl = document.getElementById('ms2-tags');

  /** 渲染右侧舞台: 大地图预览 + 名称/描述/特色标签 */
  const render = (m: (typeof maps)[number]): void => {
    if (!preview || !nameEl || !descEl || !tagsEl) return;
    preview.className = `ms2-preview ${m.cls}`;
    // 实拍高清缩影图 (素材交付, 已压缩至 1280 长边 webp; 文件名与 cls 一致 map-standard/map-ring)
    preview.innerHTML = `<img src="/assets/map-preview/${m.cls}.webp" alt="${m.name}" draggable="false" />`;
    nameEl.textContent = m.name;
    descEl.textContent = m.desc;
    tagsEl.innerHTML = '';
    for (const t of m.tags) {
      const tag = document.createElement('span');
      tag.className = 'ms2-tag';
      tag.textContent = t;
      tagsEl.appendChild(tag);
    }

    // 舞台切换淡入 (列表点击后地图预览灵动出现)
    preview.style.animation = 'none';
    void preview.offsetWidth;
    preview.style.animation = 'pageIn 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
  };

  maps.forEach((m, i) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'ms2-item' + (m.id === selectedMapId || (i === 0 && !selectedMapId) ? ' active' : '');
    item.dataset.mapId = m.id;
    item.innerHTML = `<span><span class="ms2i-name">${m.name}</span><span class="ms2i-tag">${m.label}地形</span></span>`;
    item.addEventListener('click', () => {
      selectedMapId = m.id;
      localStorage.setItem('yjh-selected-map', m.id);
      refreshMapSelection();
      render(m);
    });
    list.appendChild(item);
  });

  // 默认渲染本地存储的选中地图 (无则第一张)
  const active = maps.find((m) => m.id === selectedMapId) ?? maps[0];
  render(active);
  if (!selectedMapId) {
    selectedMapId = active.id;
    localStorage.setItem('yjh-selected-map', active.id);
  }

  // 确认开战 → 回调集成者 (main.ts 启动对局)
  const confirmBtn = document.getElementById('btn-map-confirm');
  if (confirmBtn && !confirmBtn.dataset.bound) {
    confirmBtn.dataset.bound = '1';
    confirmBtn.addEventListener('click', () => {
      callbacks?.onConfirm(selectedMapId);
    });
  }
  // 返回选英雄按钮 (顶部导航 + 信息区底部共用)
  const backBtns = [document.getElementById('btn-map-back'), document.getElementById('btn-map-back2')];
  for (const backBtn of backBtns) {
    if (backBtn && !backBtn.dataset.bound) {
      backBtn.dataset.bound = '1';
      backBtn.addEventListener('click', () => callbacks?.onBack());
    }
  }
}

/** 刷新选地图列表的选中高亮 */
function refreshMapSelection(): void {
  const items = document.querySelectorAll<HTMLElement>('#ms2-list .ms2-item');
  items.forEach((c) => {
    c.classList.toggle('active', c.dataset.mapId === selectedMapId);
  });
}
