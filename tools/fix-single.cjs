// 构建后处理: 把 vite 多页面输出的 single.html 改名 index.html (服务器 5556 默认访问 /)
const fs = require('fs');
const path = require('path');
const outDir = path.resolve(__dirname, '../dist-single');
const single = path.join(outDir, 'single.html');
const index = path.join(outDir, 'index.html');
if (!fs.existsSync(single)) throw new Error(`dist-single/single.html 不存在: ${single}`);
fs.copyFileSync(single, index);
fs.rmSync(single);
console.log('FIX_SINGLE_DONE');
