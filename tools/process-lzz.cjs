// 刘泽中素材加工 (对齐王浩哲规格): 纯净版已抠图 → 立绘 1024 高 + 头像 256
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const SRC = 'E:/掠锋/美术ai生成/原素材/刘泽中纯净版.png';
const OUTS = [
  path.join(__dirname, '..', 'public', 'assets', 'heroes'),
  path.join(__dirname, '..', 'assets', 'heroes'),
];
const PORTRAIT_MAX_H = 1024;
const AVATAR_SIZE = 256;

async function findPerson(buf) {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1, n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        n++;
      }
    }
  }
  if (n < 100) return null;
  return { top: minY, bottom: maxY, left: minX, right: maxX, width: maxX - minX + 1, height: maxY - minY + 1, imgW: w, imgH: h };
}

(async () => {
  const trimmedBuf = await sharp(SRC).trim().png().toBuffer();
  const person = await findPerson(trimmedBuf);
  if (!person) { console.error('未找到人物区域'); process.exit(1); }
  console.log(`人物区域 ${person.width}x${person.height} @ (${person.left},${person.top})`);

  const portraitBuf = await sharp(trimmedBuf).resize({ height: PORTRAIT_MAX_H, withoutEnlargement: true }).png().toBuffer();
  const pm = await sharp(portraitBuf).metadata();
  console.log(`立绘 ${pm.width}x${pm.height}`);

  const side = Math.min(Math.round(person.width * 0.9), person.bottom - person.top + 1);
  const cx = Math.round((person.left + person.right) / 2);
  const top = Math.min(person.top, person.imgH - side);
  const left = Math.max(0, Math.min(cx - Math.round(side / 2), person.imgW - side));
  console.log(`头像窗口 ${side}x${side} @ (${left},${top})`);
  const avatarBuf = await sharp(trimmedBuf).extract({ left, top, width: side, height: side }).resize({ width: AVATAR_SIZE, height: AVATAR_SIZE }).png().toBuffer();

  for (const OUT of OUTS) {
    fs.mkdirSync(OUT, { recursive: true });
    const base = path.join(OUT, 'liuzezhong');
    await Promise.all([
      fs.promises.writeFile(`${base}-portrait.png`, portraitBuf),
      fs.promises.writeFile(`${base}-avatar.png`, avatarBuf),
      fs.promises.writeFile(`${base}-portrait.webp`, await sharp(portraitBuf).webp({ quality: 88 }).toBuffer()),
      fs.promises.writeFile(`${base}-avatar.webp`, await sharp(avatarBuf).webp({ quality: 88 }).toBuffer()),
    ]);
    console.log('输出 →', OUT);
  }
  // 校验: 透明底
  const chk = await sharp(avatarBuf).png().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let opaque = 0;
  for (let i = 3; i < chk.data.length; i += 4) if (chk.data[i] > 250) opaque++;
  console.log(`头像不透明像素占比 ${(opaque / (chk.data.length / 4) * 100).toFixed(1)}%`);
  console.log('完成');
})().catch((e) => { console.error('失败:', e); process.exit(1); });
