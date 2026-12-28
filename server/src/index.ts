// 掠锋 — 在线对战服务器入口 / 启动引导 (bootstrap)
// 职责: 进程兜底 → 初始化 DB/鉴权/匹配池 → 启动定时清理 → 装配 HTTP (api + 静态) 与 WebSocket 网关
// 业务 handler 在 ./api.ts, 静态资源在 ./static.ts, 赛季结算在 ./seasonSettle.ts (2026-12 P2 按边界拆分)
import { createServer } from 'node:http';
import { existsSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { setupGateway } from './gateway';
import { AuthDb } from './db';
import { AuthService } from './auth';
import { Matchmaking } from './matchmaking';
import { createApiHandler } from './api';
import { findDist, makeStaticHandler } from './static';

// v0.99.0: 进程级兜底 — 未预期异常记录后退出, 由部署侧监督脚本自动拉起 (崩溃不再无声下线)
process.on('uncaughtException', (e) => {
  console.error('[fatal] uncaughtException', e);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  console.error('[fatal] unhandledRejection', e);
  process.exit(1);
});

// 端口参数化 (v0.99.0 测试服): PORT 环境变量指定监听端口, 未设置时默认 5555 正式服行为不变
// 用法: PORT=5560 TAG='掠锋 测试服' node src/index.ts → 独立进程跑测试服 (与正式服隔离匹配池)
const PORT = Number(process.env.PORT) || 5555;
const TAG = process.env.TAG || '掠锋 正式服 (TS 权威 60架构)';
const PORTS: { port: number; distName: string; ws: boolean; tag: string }[] = [
  { port: PORT, distName: 'dist', ws: true, tag: TAG },
];

const SRC_DIR = fileURLToPath(new URL('.', import.meta.url));
const PROJECT_ROOT = resolve(SRC_DIR, '../..');

// 每个端口独立 server + (可选)WebSocket 网关，共享同一匹配池
// v1.0.0 账号系统: 鉴权服务 + sqlite 落盘 (AUTH_DB_PATH 可覆盖, 默认 server/data/users.db; 两服各自 server/ 天然隔离)
const authDbPath = process.env.AUTH_DB_PATH || resolve(SRC_DIR, '..', 'data', 'users.db');
const AVATAR_DIR = resolve(SRC_DIR, '..', 'data', 'avatars'); // v1.1.0 头像存储
const authDb = new AuthDb(authDbPath);
const auth = new AuthService(authDb);
const matchmaking = new Matchmaking(auth, authDb);

// v1.2.1 游客孤儿数据清理: 启动时 + 每 6 小时 (未绑定账号且 7 天未活跃的游客行 + 头像文件)
const ORPHAN_GUEST_MS = 7 * 24 * 3600 * 1000;
function cleanupOrphans(): void {
  try {
    const { removed, avatars } = authDb.cleanupOrphanGuests(ORPHAN_GUEST_MS);
    for (const a of avatars) {
      try { const f = join(AVATAR_DIR, a.slice('avatars/'.length)); if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
    if (removed > 0) console.log(`[清理] 游客孤儿数据: 删除 ${removed} 行`);
  } catch (e) {
    console.error('[清理] 游客孤儿数据失败', e);
  }
}
// v1.3.11 修复: 启动时游客孤儿清理必须在 authDb 初始化之后 (此前顶层调用早于 authDb 声明, TDZ 抛错被 catch, 启动清理从未生效)
cleanupOrphans();
setInterval(cleanupOrphans, 6 * 3600 * 1000).unref();
// v1.2.1: 清理过期 session (token 30 天 TTL 滑动续期; 每日清理防 sessions 表无限增长)
setInterval(() => {
  try {
    const n = authDb.deleteExpiredSessions();
    if (n > 0) console.log(`[清理] 过期 session: ${n} 条`);
  } catch (e) {
    console.error('[清理] 过期 session 失败', e);
  }
}, 24 * 3600 * 1000).unref();

const apiHandler = createApiHandler({ authDb, matchmaking, avatarDir: AVATAR_DIR });

// v1.3 管理后台由 admin/ 独立 React+Express 工程接管 (端口 5566), 旧内置 startAdminServer 已废弃不再启动
for (const cfg of PORTS) {
  const distDir = findDist(PROJECT_ROOT, cfg.distName);
  const serveStatic = makeStaticHandler(distDir, AVATAR_DIR);
  const srv = createServer((req, res) => {
    if (apiHandler(req, res)) return; // 命中 /api/* → api.ts 已应答
    serveStatic(req, res);
  });
  if (cfg.ws) {
    // v0.94.5-fix: 开 WS 压缩 (permessage-deflate) — 快照 JSON 高度可压缩, 带宽降 70%+ (小带宽服务器多人对局不拥塞)
    // v0.99.0: maxPayload 16KB (最大合法消息仅 ~1KB 的 input; 此前缺省 ws 默认 100MB, 恶意大包可直通 JSON.parse 吃满内存)
    const wss = new WebSocketServer({
      server: srv,
      path: '/ws',
      maxPayload: 16 * 1024,
      perMessageDeflate: { threshold: 128 },
    });
    setupGateway(wss, matchmaking, auth); // 心跳/失联扫描在 matchmaking 内 (P0-4 协议层 ping)
  }

  // 端口被占用时给出明确提示（如 5555 被旧静态服务占用）
  srv.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`[错误] 端口 ${cfg.port} 已被占用，请先停止该端口的其他服务`);
    } else {
      console.error(`[错误] 端口 ${cfg.port}:`, e.message);
    }
  });

  srv.listen(cfg.port, () => {
    console.log(`[掠锋] ${cfg.tag} 已启动 (端口 ${cfg.port})`);
    console.log(`  静态页面: http://localhost:${cfg.port}/`);
    console.log(`  [静态] 目录: ${distDir} (存在: ${existsSync(distDir)})`);
    console.log(`  [账号] DB: ${authDbPath}`);
    if (cfg.ws) console.log(`  WebSocket: ws://localhost:${cfg.port}/ws`);
  });
}