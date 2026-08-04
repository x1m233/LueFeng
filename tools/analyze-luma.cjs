// 原图亮度热力图（不抠图），用于确认构图
const path = require('path');
const sharp = require('sharp');

async function main() {
  for (const f of process.argv.slice(2)) {
    console.log(`\n===== ${f} =====`);
    const buf = await sharp(path.join(__dirname, '..', f)).resize({ width: 60 }).png().toBuffer();
    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h } = info;
    for (let y = 0; y < h; y++) {
      let row = '';
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
        const ch = lum > 0.85 ? ' ' : lum > 0.65 ? '.' : lum > 0.45 ? ':' : lum > 0.25 ? '#' : '@';
        row += ch;
      }
      const pct = Math.round(y / h * 100);
      if (y % 2 === 0) console.log(`${String(pct).padStart(3)}% |${row}|`);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
