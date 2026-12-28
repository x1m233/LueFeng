// 构建后生成 dist/version.json — 前端版本检测用 (src/core/versionCheck.ts 启动时对比)
// 用法: node tools/gen-version.cjs (在 npm run build 末尾调用)
const fs = require('fs');
const path = require('path');

const changelogPath = path.join(__dirname, '..', 'src', 'config', 'changelog.ts');
const src = fs.readFileSync(changelogPath, 'utf8');
const m = src.match(/CURRENT_VERSION\s*=\s*'([^']+)'/);
const version = m ? m[1] : '0.0.0';

const outDir = path.join(__dirname, '..', 'dist');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'version.json'),
  JSON.stringify({ version, updatedAt: new Date().toISOString() }, null, 2)
);
console.log(`[gen-version] v${version} → dist/version.json`);
