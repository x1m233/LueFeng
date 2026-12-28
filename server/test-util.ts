// 轻量测试工具: 无第三方框架, 仅 node:assert/strict + 通过/失败计数
// 用法: test('名字', () => { assert.equal(a, b) }); 文件末尾 finish('标签')
// knownGap: 已知缺陷占位 — 期望断言失败; 若断言通过说明缺陷已修, 计入失败提醒转正
import { strict as assert } from 'node:assert';

const failures: string[] = [];
const gaps: string[] = [];
let passed = 0;

export function section(title: string): void {
  console.log(`\n## ${title}`);
}

export function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    const raw = e instanceof Error ? (e.message || e.name) : String(e);
    const msg = raw.split('\n').slice(0, 8).join('\n    ');
    failures.push(name);
    console.log(`FAIL ${name}\n    ${msg}`);
  }
}

/** 已知缺陷占位: fn 内部写"应有行为"的断言; 当前实现不满足 → 记录为已知缺陷(不算失败) */
export function knownGap(name: string, fn: () => void): void {
  try {
    fn();
    const tag = `[XPASS 缺陷已修复, 请改成 test()] ${name}`;
    failures.push(tag);
    console.log(`XPASS ${name} — 缺陷不再复现, 请转为正式 test()`);
  } catch (e) {
    gaps.push(name);
    const raw = e instanceof Error ? (e.message || e.name) : String(e);
    console.log(`KNOWN ${name} — ${raw.split('\n')[0].slice(0, 160)}`);
  }
}

export function finish(label: string): void {
  const total = passed + failures.length;
  console.log(`\n=== ${label}: ${passed}/${total} 通过${gaps.length ? `, ${gaps.length} 项已知缺陷未修` : ''} ===`);
  if (failures.length) {
    console.log('失败项:', failures.join(' | '));
    process.exitCode = 1;
  }
}

/** 浮点近似相等 */
export function approx(actual: number, expected: number, eps = 1e-9, msg?: string): void {
  if (Math.abs(actual - expected) > eps) {
    assert.equal(actual, expected, msg ?? `期望 ${expected} (±${eps}), 实际 ${actual}`);
  }
}

export { assert };