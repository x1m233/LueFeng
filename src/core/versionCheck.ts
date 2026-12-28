// 版本检测 (同步自正式版 0.73.1): 启动时对比服务器 version.json, 不一致则清缓存刷新
// 保留 localStorage 设置 (玩家名/BGM/画质等 yjh-* keys 不清), 只清 Cache Storage + 强制刷新
import { CURRENT_VERSION } from '@config/changelog';

const REFRESH_MARK = 'yjh-version-refreshed';

export async function checkVersionAndRefresh(): Promise<void> {
  try {
    // 只对部署环境生效: 本地 dev / 无 version.json 时 fetch 404 自动跳过
    const res = await fetch('./version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { version?: string };
    const serverVersion = data?.version ?? '';
    if (!serverVersion || serverVersion === CURRENT_VERSION) return;

    // 本次会话已刷新过仍不一致 → 放弃 (防死循环: 服务器文件可能尚未全部更新)
    if (sessionStorage.getItem(REFRESH_MARK)) return;
    sessionStorage.setItem(REFRESH_MARK, '1');

    console.warn(`[版本检测] 服务器 ${serverVersion} ≠ 本地 ${CURRENT_VERSION}，清除缓存并刷新（设置已保留）`);
    // 清 Cache Storage（若有）；localStorage 设置不动
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {
      /* 无 Cache Storage 则忽略 */
    }
    location.reload();
  } catch {
    // 离线 / 本地开发 / version.json 不可达: 跳过检测
  }
}
