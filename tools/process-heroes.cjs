// 一决钧浩 —— 英雄素材处理脚本 v4
// 输入: 武小钧纯净版.png / 张轩浩纯净版 .png
// 输出: assets/heroes/ 下的透明立绘与头像（PNG + WebP）
// v4 核心: 放弃肤色检测，直接用抠图 alpha 掩码定位头顶 → 从头项向下裁头像
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const sharp = require('sharp');
const { removeBackground } = require('@imgly/background-removal-node');

const HEROES = [
  { file: '武小钧纯净版.png', key: 'wuxiaojun', name: '武小钧' },
  { file: '张轩浩纯净版 .png', key: 'zhangxuanhao', name: '张轩浩' },
];

const OUT = path.join(__dirname, '..', 'assets', 'heroes');
fs.mkdirSync(OUT, { recursive: true });

const PORTRAIT_MAX_H = 1024; // 立绘最大高度
const AVATAR_SIZE = 256;     // 头像尺寸
const INFER_MAX_H = 1600;    // 抠图推理输入的最大高度

// 用 alpha 掩码定位人物区域：返回包围盒 + 头顶（人物区域最上方像素行）
async function findPersonOnCutout(buf) {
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
  if (n < 100) return { found: false };
  return {
    found: true,
    top: minY, bottom: maxY, left: minX, right: maxX,
    width: maxX - minX + 1, height: maxY - minY + 1,
    imgW: w, imgH: h,
  };
}

async function main() {
  for (const hero of HEROES) {
    const input = path.join(__dirname, '..', hero.file);
    console.log(`[${hero.name}] 1/3 降采样 + 全图抠图...`);

    const prepPath = path.join(OUT, `.tmp-${hero.key}.png`);
    await sharp(input).resize({ height: INFER_MAX_H, withoutEnlargement: true }).png().toFile(prepPath);

    const blob = await removeBackground(pathToFileURL(prepPath), {
      model: 'medium',
      progress: (key, cur, total) => {
        if (total) console.log(`[${hero.name}] 抠图进度 ${key}: ${Math.round((cur / total) * 100)}%`);
      },
    });
    await fs.promises.unlink(prepPath).catch(() => {});
    const png = Buffer.from(await blob.arrayBuffer());

    // 透明底 + 裁剪到人物包围盒
    const trimmedBuf = await sharp(png).trim().png().toBuffer();
    const tm = await sharp(trimmedBuf).metadata();
    console.log(`[${hero.name}] 2/3 人物包围盒 ${tm.width}x${tm.height}，定位头顶...`);

    const person = await findPersonOnCutout(trimmedBuf);
    if (!person.found) {
      console.error(`[${hero.name}] 未找到人物区域，跳过`);
      continue;
    }
    console.log(`[${hero.name}] 人物区域 top=${person.top} bottom=${person.bottom} (${person.width}x${person.height})`);

    // 立绘：保留原始长宽比，高 1024
    const portraitBuf = await sharp(trimmedBuf)
      .resize({ height: PORTRAIT_MAX_H, withoutEnlargement: true })
      .png()
      .toBuffer();

    // 头像：从头项向下裁正方形（头顶 = 人物最上方像素，眼睛必在窗口内）
    // 边长 = 人物宽度的 0.9（覆盖头+肩），封顶到人物高度
    const side = Math.min(
      Math.round(person.width * 0.9),
      person.bottom - person.top + 1
    );
    const cx = Math.round((person.left + person.right) / 2);
    const top = Math.min(person.top, person.imgH - side);
    const left = Math.max(0, Math.min(cx - Math.round(side / 2), person.imgW - side));
    console.log(`[${hero.name}] 头像窗口 ${side}x${side} @ (${left},${top})`);

    const avatarBuf = await sharp(trimmedBuf)
      .extract({ left, top, width: side, height: side })
      .resize({ width: AVATAR_SIZE, height: AVATAR_SIZE })
      .png()
      .toBuffer();

    // 落盘 PNG + WebP
    const base = path.join(OUT, hero.key);
    await Promise.all([
      fs.promises.writeFile(`${base}-portrait.png`, portraitBuf),
      fs.promises.writeFile(`${base}-avatar.png`, avatarBuf),
      fs.promises.writeFile(`${base}-portrait.webp`, await sharp(portraitBuf).webp({ quality: 88 }).toBuffer()),
      fs.promises.writeFile(`${base}-avatar.webp`, await sharp(avatarBuf).webp({ quality: 88 }).toBuffer()),
    ]);

    console.log(`[${hero.name}] 3/3 完成: portrait / avatar ${AVATAR_SIZE}px（PNG+WebP）`);
  }
  console.log('全部素材处理完毕 →', OUT);
}

main().catch((e) => {
  console.error('处理失败:', e);
  process.exit(1);
});
