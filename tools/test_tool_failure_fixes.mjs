// 单测：P0 healer 预算放宽 + FS_STALE_VERSION 专门文案（2026-11-30）
import { shouldInject, healHint } from './tool_failure_healer.mjs'
import { extractTriad, formatTriad } from './structured_error.mjs'

let pass = 0, fail = 0
function ok(cond, name) {
  if (cond) { pass++; console.log('  PASS ' + name) }
  else { fail++; console.log('  FAIL ' + name) }
}

const notFound = { tool: 'read', code: 'FS_NOT_FOUND', path: '/x/y.txt' }

console.log('=== shouldInject 预算 ===')
ok(shouldInject(notFound, {}) === true, '0次注入 → 允许')
ok(shouldInject(notFound, { healInjectedThisTurn: 1 }) === true, '本轮1次 → 允许（原版拒绝）')
ok(shouldInject(notFound, { healInjectedThisTurn: 2 }) === false, '本轮2次 → 拒绝')
ok(shouldInject(notFound, { healInjectedTotal: 7 }) === true, '累计7次 → 允许（原版拒绝）')
ok(shouldInject(notFound, { healInjectedTotal: 8 }) === false, '累计8次 → 拒绝')
ok(shouldInject(notFound, { healMaxPerTurn: 1, healInjectedThisTurn: 1 }) === false, '自定义上限1 → 拒绝')
ok(shouldInject({ code: 'ASK_CANCELLED' }, {}) === false, '取消错误 → 不注入')

console.log('=== FS_STALE_VERSION 文案 ===')
const t = extractTriad({ code: 'FS_STALE_VERSION' })
ok(t.field === 'base_version', 'field=base_version')
ok(/重新 read/.test(t.expected), 'expected 含重新 read')
ok(/过期/.test(t.actual), 'actual 含过期')
const s = formatTriad(t)
ok(/base_version/.test(s), '格式化输出含字段名')

console.log('=== 回归：其他码不受影响 ===')
const t2 = extractTriad({ code: 'FS_EDIT_NOT_FOUND' })
ok(t2.field === 'old_string', 'FS_EDIT_NOT_FOUND 仍映射到 old_string')
const t3 = extractTriad({ code: 'FS_NOT_FOUND', path: '/a' })
ok(t3.field.includes('file_path'), 'FS_NOT_FOUND 仍映射到 file_path')
const t4 = extractTriad({ code: 'UNKNOWN_XYZ' })
ok(t4.field === '工具调用', '未知码落兜底')

console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
