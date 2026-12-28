// 静态资源服务 — 从 index.ts 抽出 (2026-12 P2)
// 托管 dist (gzip 缓存 / immutable hash 资源 / no-store 入口) + /avatars/ 头像读取
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

/** dist 静态目录: 从 server 所在位置逐级向上探测 (兼容 deploy 扁平/嵌套多种结构)
 *  候选: {根}/{distName}, {根}/server/{distName} (向上最多 4 级), 或 {根} 本身 */
export function findDist(start: string, distName: string): string {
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

// v0.75.0 卡顿修复: ① gzip 结果按文件 mtime 缓存, 不再每次请求同步 gzipSync 阻塞事件循环
//                      ② vite 带 hash 产物 (assets/index-xxx.js 等) 改 long-cache immutable
const gzipCache = new Map<string, { mtimeMs: number; data: Buffer }>();
const MAX_GZIP_CACHE = 200; // 防内存无限增长
const HASHED_RE = /-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2)$/;
const AVATAR_CT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** 静态文件处理器 (每端口绑定自己的 dist 目录; 头像目录用于 /avatars/{file} 读取) */
export const makeStaticHandler = (DIST_DIR: string, AVATAR_DIR: string) => (req: IncomingMessage, res: ServerResponse): void => {
  if (!existsSync(DIST_DIR)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('dist 目录不存在，请先在项目根目录执行 npm run build');
    return;
  }

  let urlPath: string;
  try {
    urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  } catch {
    // v0.99.0: 畸形 URL 编码 (如 /%zz) 不再抛 URIError 打崩进程
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';

  // v1.1.0 头像静态访问: /avatars/{file} → server/data/avatars/ (仅白名单文件)
  if (urlPath.startsWith('/avatars/')) {
    const fname = urlPath.slice('/avatars/'.length);
    if (!/^[A-Za-z0-9-]+\.(?:png|jpe?g|webp)$/.test(fname)) { res.writeHead(404); res.end('Not Found'); return; }
    const file = join(AVATAR_DIR, fname);
    if (!existsSync(file)) { res.writeHead(404); res.end('Not Found'); return; }
    const data = readFileSync(file);
    const ct = AVATAR_CT[extname(file)] ?? 'application/octet-stream';
    // v1.1.0: 头像 URL 固定 (avatars/{userId}.{ext}), 必须 no-store 防旧图缓存 (上传新头像后立即生效)
    res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'no-store' });
    res.end(data);
    return;
  }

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
    // v0.75.0: gzip 结果缓存 (mtime 校验), 避免重复同步压缩阻塞事件循环
    let gz: Buffer | null = null;
    if (acceptGzip && compressible && data.length > 512) {
      const hit = gzipCache.get(filePath);
      if (hit && hit.mtimeMs === statSync(filePath).mtimeMs) {
        gz = hit.data;
      } else {
        gz = gzipSync(data);
        gzipCache.set(filePath, { mtimeMs: statSync(filePath).mtimeMs, data: gz });
        if (gzipCache.size > MAX_GZIP_CACHE) {
          const oldest = gzipCache.keys().next().value;
          if (oldest) gzipCache.delete(oldest);
        }
      }
    }
    // v0.75.0: vite 带 hash 产物 → 长缓存 (内容不可变); index.html/version.json → no-store (版本检测用)
    const cacheControl = HASHED_RE.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-store';
    if (gz) {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': cacheControl,
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
      });
      res.end(gz);
    } else {
      res.writeHead(200, {
        'Content-Type': ct,
        'Cache-Control': cacheControl,
      });
      res.end(data);
    }
  });
};