// 分析照片肤色分布：输出 ASCII 热力图（60 列），帮助定位脸部
const path = require('path');
const sharp = require('sharp');

const HEROES = [
  { file: '武小钧.jpg', key: 'wuxiaojun', name: '武小钧' },
  { file: '张轩浩.jpg', key: 'zhangxuanhao', name: '张轩浩' },
];

function isSkinWarm(r, g, b) {
  // 宽松暖肤色：R 明显高于 B，且整体不是太暗
  return r > 70 && r > b + 18 && g > b && r > 90;
}

async function analyze(file) {
  const buf = await sharp(path.join(__dirname, '..', file)).resize({ width: 60 }).png().toBuffer();
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const cols = w, rows = h;
  // 每格 3x3 内的肤色计数，输出密度字符
  let out = '';
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = (y * w + x) * 4;
      const c = isSkinWarm(data[i], data[i + 1], data[i + 2]) ? 1 : 0;
      out += c ? '#' : '.';
    }
    out += '\n';
  }
  return out;
}

async function main() {
  for (const hero of HEROES) {
    console.log(`===== ${hero.name} (${hero.file}) 肤色分布 =====`);
    console.log(await analyze(hero.file));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
