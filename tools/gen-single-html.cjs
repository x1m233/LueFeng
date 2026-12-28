// 生成测试服独立入口 single.html: 从 index.html 剔除全部在线对战 DOM (online-lobby / challenge-dialog)
// 测试服与正式服是两份完全独立的 HTML 文件, 改测试服只动 single.html
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const mOnline = src.indexOf('  <!-- 在线大厅');
const mChallenge = src.indexOf('  <!-- 挑战弹窗');
if (mOnline < 0 || mChallenge < 0 || mChallenge < mOnline) throw new Error('在线 DOM 锚点未找到');

// 1) 删除 online-lobby 整块 (含前导注释) + 2) 保留 challenge 注释之后的全部, 稍后再删 challenge
let out = src.slice(0, mOnline) + src.slice(mChallenge);

// 3) 删除 challenge-dialog 块: 从注释到其闭合 </div> (以 "  </div>" 两空格缩进 + 底部 toast 注释为界)
const toastMarker = '\n  <!-- 底部 toast';
const dStart = out.indexOf('  <!-- 挑战弹窗');
const dEnd = out.indexOf(toastMarker);
if (dStart < 0 || dEnd < 0 || dEnd <= dStart) throw new Error('challenge-dialog 边界未找到');
out = out.slice(0, dStart) + out.slice(dEnd + 1); // 保留 toastMarker 前的换行

// 4) 测试服标题区分
out = out.replace('<title>掠锋</title>', '<title>掠锋 · 测试服</title>');

fs.writeFileSync(path.join(root, 'single.html'), out, 'utf8');
console.log('SINGLE_HTML_GENERATED');
