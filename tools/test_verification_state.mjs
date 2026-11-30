import { VS, upgradeState, isVerified, hasCommandEvidence, resetOnProductChange, migrateFromFlags, canDeliverVerified } from './verification-state.mjs'
let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))

console.log('=== 核心判据：COMMAND 不算 verified ===')
ok(isVerified(VS.NONE) === false, 'NONE → not verified')
ok(isVerified(VS.COMMAND) === false, 'COMMAND → not verified（关键：跑命令不等于验收）')
ok(isVerified(VS.READBACK) === true, 'READBACK → verified')
ok(isVerified(VS.INDEPENDENT) === true, 'INDEPENDENT → verified')
ok(hasCommandEvidence(VS.COMMAND) === true, 'COMMAND 有弱证据（可抑制重复提醒）')

console.log('=== 升级单调性 ===')
ok(upgradeState(VS.NONE, VS.COMMAND) === VS.COMMAND, 'NONE→COMMAND')
ok(upgradeState(VS.COMMAND, VS.INDEPENDENT) === VS.INDEPENDENT, 'COMMAND→INDEPENDENT')
ok(upgradeState(VS.INDEPENDENT, VS.COMMAND) === VS.INDEPENDENT, 'INDEPENDENT 不被 COMMAND 降级')
ok(upgradeState(VS.READBACK, VS.INDEPENDENT) === VS.INDEPENDENT, 'READBACK→INDEPENDENT')

console.log('=== 产物 hash 变化回退 ===')
ok(resetOnProductChange(VS.INDEPENDENT, 'aaa', 'bbb') === VS.NONE, 'hash变化 → NONE')
ok(resetOnProductChange(VS.INDEPENDENT, 'aaa', 'aaa') === VS.INDEPENDENT, 'hash不变 → 保持')
ok(resetOnProductChange(VS.INDEPENDENT, '', 'bbb') === VS.INDEPENDENT, '旧hash空 → 保持（首次）')

console.log('=== 旧 flag 迁移（关键回归）===')
ok(migrateFromFlags({}) === VS.NONE, '全空 → NONE')
ok(migrateFromFlags({ verifyRan: true }) === VS.COMMAND, 'verifyRan → COMMAND（不是 verified）')
ok(migrateFromFlags({ test_: true, verifyEvidence: 3 }) === VS.COMMAND, 'verifyEvidence → COMMAND')
ok(migrateFromFlags({ stateReadbackOk: true }) === VS.READBACK, 'stateReadbackOk → READBACK')
ok(migrateFromFlags({ verifierPassedFlag: true, verifierPassed: { hash: 'x' } }) === VS.INDEPENDENT, '独立验收 → INDEPENDENT')
ok(migrateFromFlags({ verifierPassedFlag: true, verifyRan: true, stateReadbackOk: true }) === VS.READBACK,
   '独立验收无hash但stateReadbackOk → READBACK（不误认INDEPENDENT）')
ok(migrateFromFlags({ verifyRan: true, stateReadbackOk: true }) === VS.READBACK, '强证据优先于弱证据')

console.log('=== 交付门 ===')
ok(canDeliverVerified(VS.INDEPENDENT) === true, 'INDEPENDENT 可交付')
for (const s of [VS.NONE, VS.COMMAND, VS.READBACK]) {
  ok(canDeliverVerified(s) === false, `${s} 不可交付（只有独立验收能交付）`)
}

console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
