// 掠锋 — 个人主页标签页 (AI-01 派工单: 个人主页标签页实装 20260814)
// 复用共享大厅背景; ① 身份区走 refreshAccountUi 刷新链 (游客/已登录两态);
// ②③④⑤ 为占位区块 (标注「按战绩自动计算/即将上线/示例数据」); ⑥ 账号操作复用现有流程
import { HEROES } from '@config/heroes';
import { sound } from '@engine/SoundManager';
import { displayName, isLoggedIn, signOutLocal } from '@ui/account';
import { refreshAccountUi, uploadAvatar, openAccountDialog } from './settings';
import { showOverlay, setNavTab, setSettingsReturnTo, currentNetMatch } from './lobby';
import { toast } from './misc';

/** ② 最拿手角色 (占位): 按战绩自动计算 — 战绩系统接入前固定展示 武小钧 (立绘路径来自 HEROES 表) */
function renderTopHero(): void {
  const hero = HEROES.wuxiaojun;
  const img = document.getElementById('pf-hero-portrait') as HTMLImageElement | null;
  if (img) img.src = hero.portrait.replace(/^\//, '');
  const name = document.getElementById('pf-hero-name');
  if (name) name.textContent = hero.name;
  const sub = document.getElementById('pf-hero-sub');
  if (sub) sub.textContent = `${hero.title} · 使用 128 场 · 胜率 61%`;
}

/** 打开主页: 顶栏 tab 联动 + 页面互斥 (showOverlay 自动收起主页的例外逻辑见 lobby.ts) */
function openProfile(): void {
  sound.init();
  setSettingsReturnTo('lobby'); // 主页 → 设置 → 返回: 回大厅 (与大厅进设置一致)
  setNavTab('profile');
  showOverlay('lobby', false);
  showOverlay('settings', false);
  renderTopHero();
  refreshAccountUi(); // 身份区随账号链刷新 (昵称/uid/头像/账号态)
  showOverlay('profile', true);
}

/** ⑥ 上传头像 (复用 settings.uploadAvatar; 文件校验与设置页一致) */
function bindAvatarUpload(): void {
  const btn = document.getElementById('pf-btn-avatar');
  const fileInput = document.getElementById('pf-avatar-file') as HTMLInputElement | null;
  if (!fileInput) return;
  btn?.addEventListener('click', () => {
    sound.init();
    if (!isLoggedIn()) {
      toast('请先注册或绑定账号'); // 游客引导: 上传头像需账号
      return;
    }
    fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { toast('头像图片过大（≤2MB）'); return; }
    const ext = (f.name.split('.').pop() ?? '').toLowerCase();
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) { toast('仅支持 png/jpg/webp 格式'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result ?? '');
      void uploadAvatar(data, ext).then((r) => {
        toast(r.ok ? '头像已更新' : (r.error ?? '上传失败'));
        if (r.ok) refreshAccountUi();
      });
    };
    reader.readAsDataURL(f);
  });
}

/** 个人主页初始化: tab 切换 + 六要素中的账号操作 (main.ts 调用) */
export function setupProfile(): void {
  renderTopHero();

  // 顶栏「个人主页」tab (与 游戏/设置 并列, 三标签联动)
  document.getElementById('nav-profile')?.addEventListener('click', openProfile);

  // ⑥ 账号操作: 改昵称 (复用 rename-dialog, 确认链含 refreshAccountUi → 主页同步)
  document.getElementById('pf-btn-rename')?.addEventListener('click', () => {
    sound.init();
    const input = document.getElementById('rename-input') as HTMLInputElement | null;
    if (input) input.value = displayName();
    showOverlay('rename-dialog', true);
  });
  bindAvatarUpload();
  // 退出登录 (与设置页一致: 只清本地, 保留 guestId; 主页回落游客态)
  document.getElementById('pf-btn-logout')?.addEventListener('click', () => {
    signOutLocal();
    if (currentNetMatch) {
      currentNetMatch.authed = false;
      currentNetMatch.accountNickname = null;
    }
    refreshAccountUi();
    toast('已退出登录');
  });
  // 游客引导: 注册/绑定 (复用设置页账号面板)
  document.getElementById('pf-btn-register')?.addEventListener('click', () => openAccountDialog('register'));
  document.getElementById('pf-btn-login')?.addEventListener('click', () => openAccountDialog('login'));
}
