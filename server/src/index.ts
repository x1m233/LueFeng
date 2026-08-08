// 掠锋 — 在线对战服务器入口 (TS 权威, 主开发线 game-60)
// 职责: 托管 dist 静态文件 + WebSocket 网关 (匹配/对局)
// v0.73.0 转正: 5560 测试服 → 5555 正式服 (替代 Rust), 静态响应 no-store + gzip
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs';
import { existsSync, statSync } from 'node:fs';
import { join, extname, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { setupGateway } from './gateway';
import { Matchmaking } from './matchmaking';

// 正式服 (TS 权威): 5555 端口 — 替代 Rust 服务器, 与前端同端口托管
const PORTS: { port: number; distName: string; ws: boolean; tag: string }[] = [
  { port: 5555, distName: 'dist', ws: true, tag: '掠锋 正式服 (TS 权威 60架构)' },
];

// dist 静态目录: 从 server 所在位置逐级向上探测 (兼容 deploy 扁平/嵌套多种结构)
// 候选: {根}/{distName}, {根}/server/{distName} (向上最多 4 级), 或 {根} 本身
const SRC_DIR = fileURLToPath(new URL('.', import.meta.url));
const PROJECT_ROOT = resolve(SRC_DIR, '../..');
function findDist(start: string, distName: string): string {
  const cands: string[] = [];
  let p = start;
  for (let i = 0; i < 4; i++) {
    cands.push(resolve(p, distName), resolve(p, 'server', distName));
    p = resolve(p, '..');
  }
  cands.push(start);
  return cands.find((c) => existsSync(join(c, 'index.html'))) ?? start;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

/** 静态文件处理器 (多端口共享同一逻辑, 每端口绑定自己的 dist 目录) */
const makeHandler = (DIST_DIR: string) => (req: IncomingMessage, res: ServerResponse) => {
  if (!existsSync(DIST_DIR)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('dist 目录不存在，请先在项目根目录执行 npm run build');
    return;
  }

  let urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = normalize(join(DIST_DIR, urlPath));
  // 防目录穿越
  if (!filePath.startsWith(resolve(DIST_DIR))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500);
      res.end('Internal Error');
      return;
    }
    // 禁止缓存: 每次部署后浏览器立即拿到最新版 (version.json 由前端版本检测使用)
    // gzip (v0.73.0 转正加固): 文本资源压缩传输, 静态总量 53MB → ~10MB, 手机加载大幅提速
    const ct = MIME[extname(filePath)] ?? 'application/octet-stream';
    const acceptGzip = (req.headers['accept-encoding'] ?? '').includes('gzip');
    const compressible =
      extname(filePath) === '.html' || extname(filePath) === '.js' ||
      extname(filePath) === '.css' || extname(filePath) === '.json' ||
      extname(filePath) === '.svg' || extname(filePath) === '.woff2' ||
      extname(filePath) === '.webmanifest';
    if (acceptGzip && compressible && data.length > 512) {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': 'no-store',
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
      });
      res.end(gzipSync(data));
    } else {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': 'no-store',
      });
      res.end(data);
    }
  });
};

// 每个端口独立 server + (可选)WebSocket 网关，共享同一匹配池
const matchmaking = new Matchmaking();
for (const cfg of PORTS) {
  const distDir = findDist(PROJECT_ROOT, cfg.distName);
  const srv = createServer(makeHandler(distDir));
  if (cfg.ws) {
    const wss = new WebSocketServer({ server: srv, path: '/ws' });
    setupGateway(wss, matchmaking); // 心跳/失联扫描在 matchmaking 内 (P0-4 协议层 ping)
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
    if (cfg.ws) console.log(`  WebSocket: ws://localhost:${cfg.port}/ws`);
  });
}
