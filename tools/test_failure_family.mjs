// 单测：失败族差异化熔断（2026-11-30，Zenstory 实证）
import { FailureFamilyBreaker, familyOf } from './failure_family.mjs'
import { shouldInject } from './tool_failure_healer.mjs'
let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))

console.log('=== familyOf 分类 ===')
ok(familyOf({ code: 'FS_NOT_FOUND', path: '/a' }) === 'file_not_found', 'FS_NOT_FOUND → file_not_found')
ok(familyOf({ code: 'FS_EDIT_NOT_FOUND', path: '/a' }) === 'anchor:/a', '锚点 → anchor:path')
ok(familyOf({ code: 'FS_STALE_VERSION', path: '/a' }) === 'stale:/a', 'stale → stale:path')
ok(familyOf({ code: 'UNKNOWN' }) === null, '未知码 → 不参与族')

console.log('=== 猜路径：跨不同路径累计3次熔断 ===')
const b1 = new FailureFamilyBreaker()
const f = (p) => ({ code: 'FS_NOT_FOUND', path: p })
ok(b1.onFailure(f('/a')).action === 'none', '第1次不同路径 → 计数')
ok(b1.onFailure(f('/b')).action === 'none', '第2次不同路径 → 计数')
const third = b1.onFailure(f('/c'))
ok(third.action === 'trip', '第3次不同路径 → 熔断')
ok(third.reason === 'stop_guessing_paths', '熔断原因=停止猜路径')
ok(b1.onFailure(f('/d')).action === 'blocked', '熔断后再次 → blocked')

console.log('=== 锚点漂移：第2次提示但不熔断 ===')
const b2 = new FailureFamilyBreaker()
const a = () => ({ code: 'FS_EDIT_NOT_FOUND', path: '/same/file.md' })
ok(b2.onFailure(a()).action === 'none', '锚点第1次 → 计数')
const a2 = b2.onFailure(a())
ok(a2.action === 'hint', '锚点第2次 → 提示（不熔断）')
ok(a2.reason === 'reread_anchor_no_trip', '提示原因=重读锚点')
for (let i = 0; i < 7; i++) b2.onFailure(a())
ok(b2.onFailure(a()).action === 'trip', '锚点累计10次 → 才熔断（Zenstory: 不能3次就断）')

console.log('=== 成功后清族 ===')
const b3 = new FailureFamilyBreaker()
b3.onFailure(f('/a')); b3.onFailure(f('/b'))
b3.onAnySuccess()
ok(b3.onFailure(f('/c')).action === 'none', '成功后重置，重新计数')

console.log('=== healer hint 优先于预算 ===')
ok(shouldInject(f('/a'), { healInjectedThisTurn: 5 }, { action: 'hint' }) === true, '族hint绕过预算')
ok(shouldInject(f('/a'), { healInjectedThisTurn: 5 }, null) === false, '普通失败仍受预算限制')

console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
