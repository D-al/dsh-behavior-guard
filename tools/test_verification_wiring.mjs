// 接线验证：验证契约单一真相源是否真正接入 index.mjs（2026-12-01）
import fs from 'node:fs'
let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))
const idx = fs.readFileSync('D:/Brain/publish/dsh-behavior-guard/index.mjs', 'utf8')

console.log('=== 模块接线 ===')
ok(idx.includes("from './tools/verification-state.mjs'"), 'verification-state 模块已 import')
ok(idx.includes('verificationState: VERIFY_STATE.NONE'), 'state 初始化为 NONE')
ok(idx.includes('s.verificationState = VERIFY_STATE.NONE'), 'turn 重置为 NONE')

console.log('=== buildFrame 读单一真相源 ===')
ok(idx.includes('verified: vsIsVerified(st.verificationState)'), 'verified 读枚举（不再 OR 散落 flag）')
ok(!idx.includes('verified: !!(st.verifyRan || st.verifiedThisTurn'), '旧的 OR 判据已移除')

console.log('=== 置位点同步升级（2026-12-02 收口后） ===')
// 原来检查裸 vsUpgrade 字符串；现已收口到 _applyVS + VE 事件，改断言新接线
const count = (idx.match(/_applyVS\([^)]*_VE\./g) || []).length
ok(count >= 6, `_applyVS 事件入口 ${count} 处（≥6）`)
ok(!/vsUpgrade\([^)]*VERIFY_STATE\./.test(idx), '裸 vsUpgrade 调用已清零（全走收口函数）')
ok(idx.includes('_applyVS(state, _VE.PASS'), '独立验收 → INDEPENDENT（走 VE.PASS）')
ok(idx.includes('_applyVS(state, _VE.RB'), '状态回读 → READBACK（走 VE.RB）')

console.log('=== 产物 hash 替代 converged ===')
ok(idx.includes('_applyVS(state, _VE.HASH'), 'hash 变化回退验证状态（走 VE.HASH）')
ok(idx.includes("kind: 'verification_state_reset'"), '回退有 trace')
ok(!idx.includes('s.fepVerified = cycle.converged'), 'FEP converged 不再写验证状态')
ok(idx.includes('s.fepLastProductHash = createHash'), 'FEP 改记产物 hash')
ok(idx.includes('verificationState: snap.verificationState'), 'control_turn snapshot 带验证状态')
const fepSection = idx.slice(idx.indexOf("const obs = {"), idx.indexOf("const obs = {") + 600)
ok(fepSection.includes('vsIsVerified(s.verificationState)'), 'FEP observed.verified 读单一真相源')
ok(!fepSection.includes('verified: !!(s.verifyRan'), 'FEP 旧 verified OR 已移除')

console.log('=== 关键回归：COMMAND 不算 verified ===')
// 源码级断言：verified 判据里不能出现 verifyRan 直接 OR
const frameSection = idx.slice(idx.indexOf('verifiedByLLM:'), idx.indexOf('verifiedByLLM:') + 500)
ok(!frameSection.includes('verifyRan'), 'buildFrame 的 verified 判据不含 verifyRan')

console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
