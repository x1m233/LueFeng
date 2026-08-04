// 一决钧浩 — 在线对战服务器入口
// 职责: 托管 dist 静态文件 + WebSocket 网关 (匹配/对局)
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs';
import { existsSync, statSync } from 'node:fs';
import { join, extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { setupGateway } from './gateway';
import { Matchmaking } from './matchmaking';

const PORTS = [5555];

// dist 静态目录: 从 server 所在位置逐级向上探测 (兼容 deploy 扁平/嵌套多种结构)
// 候选: {根}/dist, {根}/server/dist (向上最多 4 级), 或 {根} 本身
const SRC_DIR = fileURLToPath(new URL('.', import.meta.url));
const PROJECT_ROOT = resolve(SRC_DIR, '../..');
function findDist(start: string): string {
  const cands: string[] = [];
  let p = start;
  for (let i = 0; i < 4; i++) {
    cands.push(resolve(p, 'dist'), resolve(p, 'server/dist'));
    p = resolve(p, '..');
  }
  cands.push(start);
  return cands.find((c) => existsSync(join(c, 'index.html'))) ?? start;
}
const DIST_DIR = findDist(PROJECT_ROOT);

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

// 静态文件处理器 (多端口共享同一逻辑)
const handler = (req: IncomingMessage, res: ServerResponse) => {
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
    res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream' });
    res.end(data);
  });
};

// 每个端口独立 server + WebSocket 网关，共享同一匹配池
const matchmaking = new Matchmaking();
for (const p of PORTS) {
  const srv = createServer(handler);
  const wss = new WebSocketServer({ server: srv, path: '/ws' });
  setupGateway(wss, matchmaking);

  // 端口被占用时给出明确提示（如 5555 被旧静态服务占用）
  srv.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`[错误] 端口 ${p} 已被占用，请先停止该端口的其他服务`);
    } else {
      console.error(`[错误] 端口 ${p}:`, e.message);
    }
  });

  srv.listen(p, () => {
    console.log(`[一决钧浩] 在线服务器已启动 (端口 ${PORTS.join(' / ')})`);
    console.log(`  静态页面: http://localhost:${p}/`);
    console.log(`  [静态] 目录: ${DIST_DIR} (存在: ${existsSync(DIST_DIR)})`);
    console.log(`  WebSocket: ws://localhost:${p}/ws`);
  });
}
