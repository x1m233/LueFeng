// 刘泽中二技能 v0.97.4 验证: 充能3次 + 瞬间位移到摇杆方向 + 无摇杆用最后移动方向
// 用法: npx tsx tools/verify-lzz-s2.ts
import { TSMatch } from '../src/core/TSMatch';
import { Hero } from '../src/core/Hero';
import { HEROES } from '../src/config/heroes';
import { createStandardMap } from '../src/core/MapDef';

const map = createStandardMap();
const player = new Hero(HEROES.liuzezhong, 'blue', map.blueSpawn);
// trainingDummy: 关掉 AI, 消除随机干扰 (原先偶发: AI 击杀玩家→死亡期间不回充, 第 6 步假红)
const match = new TSMatch({ playerId: 'liuzezhong', mapId: 'standard', difficulty: 'normal', trainingDummy: true, enemyHeroId: 'wuxiaojun' }, player);

// 1) 先向右移动 (记录最后移动方向=右)
const x0 = player.pos.x, y0 = player.pos.y;
for (let i = 0; i < 10; i++) match.step(1 / 60, { moveX: 1, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {});
const movedRight = player.pos.x > x0 + 1;
console.log('1. 右移生效:', movedRight ? '✓' : '✗');

// 2) 无摇杆点二技能 (方向=最后移动方向=右) → 假身 + 本体向右逃
const x1 = player.pos.x;
match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: true, skillUlt: false, attack: false }, () => {});
const decoy1 = (match as unknown as { summons: { list: { kind: string }[] } }).summons.list.some((s) => s.kind === 'decoy');
let chargesAfter1 = player._lzzCharges;
// 跑 20 帧看位移方向
const xs: number[] = [];
for (let i = 0; i < 20; i++) { match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {}); xs.push(player.x); }
const escapedRight = player.pos.x > x1 + 20;
console.log('2. 假身+无摇杆逃向(最后方向=右):', decoy1 ? '假身✓' : '假身✗', escapedRight ? '向右逃✓' : `向右逃✗(dx=${(player.x - x1).toFixed(1)})`, `充能=${chargesAfter1}`);

// 3) 按住摇杆(向下)再放二技能 → 向下降位移
const y2 = player.pos.y;
match.step(1 / 60, { moveX: 0, moveY: 1, skill1: false, skill2: true, skillUlt: false, attack: false }, () => {});
for (let i = 0; i < 20; i++) match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {});
const escapedDown = player.pos.y > y2 + 20;
console.log('3. 摇杆方向(下)逃跑:', escapedDown ? '✓' : `✗(dy=${(player.y - y2).toFixed(1)})`, `充能=${player._lzzCharges}`);

// 4) 第三次释放 (充能 3→2→1 后, 还能放 = 充能 1) + 时长累加 (释放时已在逃跑中 → 累加)
const chargesBefore3 = player._lzzCharges;
const x3 = player.pos.x;
match.step(1 / 60, { moveX: 1, moveY: 0, skill1: false, skill2: true, skillUlt: false, attack: false }, () => {});
const chargesAfter3 = player._lzzCharges;
const dash3 = Math.abs(player.pos.x - x3) > 100;
console.log('4. 第三次释放(充能累减):', chargesAfter3 < chargesAfter1 ? `✓(→${chargesAfter3})` : `✗(→${chargesAfter3})`, '瞬间位移:', dash3 ? `✓(dx=${Math.round(player.pos.x - x3)})` : '✗');

// 5) 第 4 次 (充能 0) → canCastSkill 应 false (CD 9s 未好)
match.step(1 / 60, { moveX: 1, moveY: 0, skill1: false, skill2: true, skillUlt: false, attack: false }, () => {});
const can4 = player.canCastSkill(1);
console.log('5. 第4次(充能0→CD未好不可放):', !can4 ? '✓' : '✗');

// 6) 逐格回充: charges=0 后跑 4s → +1 格; 再 4s → +1 格 (不是一次满)
const c0 = player._lzzCharges;
for (let i = 0; i < 60 * 4; i++) match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {});
const c4 = player._lzzCharges;
for (let i = 0; i < 60 * 4; i++) match.step(1 / 60, { moveX: 0, moveY: 0, skill1: false, skill2: false, skillUlt: false, attack: false }, () => {});
const c8 = player._lzzCharges;
console.log('6. 逐格回充(每4s+1):', c4 === c0 + 1 && c8 === c0 + 2 ? `✓(0→${c4}→${c8})` : `✗(0→${c4}→${c8})`);

const ok = movedRight && decoy1 && escapedRight && escapedDown && chargesAfter3 < chargesAfter1 && dash3 && !can4 && c4 === c0 + 1 && c8 === c0 + 2;
console.log(ok ? '✓ 二技能新机制全部正常' : '✗ 异常');
process.exit(ok ? 0 : 1);

