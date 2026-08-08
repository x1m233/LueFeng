// 分析抠图后的人物结构：输出前景/肤色纵向分布热力图，辅助定位头部
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const sharp = require('sharp');
const { removeBackground } = require('@imgly/background-removal-node');

function isSkin(r, g, b, a) {
  if (a <= 128) return false;
  const Y = 0.299 * r + 0.587 * g + 0.114 * b;
  const Cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const Cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return Y > 80 && Cb >= 77 && Cb <= 127 && Cr >= 133 && Cr <= 173;
}

async function analyze(file) {
  console.log(`\n===== ${file} =====`);
  const input = path.join(__dirname, '..', file);
  const tmp = path.join(__dirname, '.analyze-tmp.png');
  await sharp(input).resize({ height: 800, withoutEnlargement: true }).png().toFile(tmp);
  const blob = await removeBackground(pathToFileURL(tmp), { model: 'medium' });
  await fs.promises.unlink(tmp).catch(() => {});
  const png = Buffer.from(await blob.arrayBuffer());
  const trimmedBuf = await sharp(png).trim().png().toBuffer();
  const tm = await sharp(trimmedBuf).metadata();
  console.log(`包围盒: ${tm.width}x${tm.height}`);

  const { data, info } = await sharp(trimmedBuf).resize({ width: 100 }).png().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const COLS = w;

  // 前景密度（alpha>128）+ 每行前景左右边界
  const fgPerRow = new Array(h).fill(0);
  const rowMinX = new Array(h).fill(-1);
  const rowMaxX = new Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] > 128) {
        fgPerRow[y]++;
        if (rowMinX[y] < 0) rowMinX[y] = x;
        rowMaxX[y] = x;
      }
    }
  }

  // 输出两列热力图：前景 | 宽度（每行最多 100 字符）
  console.log('前景(人物)                                                          | 左右边界(x)');
  for (let y = 0; y < h; y++) {
    const fgChar = Math.round(fgPerRow[y] / COLS * 100);
    const fgStr = '#'.repeat(fgChar).padEnd(100, ' ');
    const pct = Math.round(y / h * 100);
    const range = rowMinX[y] >= 0 ? `[${String(rowMinX[y]).padStart(3)}-${String(rowMaxX[y]).padEnd(3)}] w=${rowMaxX[y] - rowMinX[y] + 1}` : '        ';
    if (fgPerRow[y] > 0) {
      console.log(`${String(pct).padStart(3)}% |${fgStr}| ${range}`);
    }
  }
}

async function main() {
  for (const f of process.argv.slice(2)) {
    await analyze(f);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
