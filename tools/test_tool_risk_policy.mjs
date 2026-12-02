// test_tool_risk_policy.mjs — 风险分级单测（2026-12-02）
import { RISK, riskOf, evaluate, TOOL_RISK } from './tool_risk_policy.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }

// 1) 分级正确
ok(riskOf('smart_read') === RISK.READ, 'smart_read 应为 read')
ok(riskOf('smart_glob') === RISK.READ, 'smart_glob 应为 read')
ok(riskOf('smart_edit') === RISK.REVERSIBLE, 'smart_edit 应为 reversible')
ok(riskOf('smart_write') === RISK.REVERSIBLE, 'smart_write 应为 reversible')
ok(riskOf('rm') === RISK.DANGEROUS, 'rm 应为 dangerous')
ok(riskOf('unknown_tool_xyz') === RISK.READ, '未知工具应默认 read（fail-open）')

// 2) off 模式全放行
for (const n of ['smart_read', 'smart_edit', 'rm']) {
  ok(evaluate(n, { mode: 'off' }).allow, `off 模式 ${n} 应放行`)
}

// 3) gate 模式：read 放行、reversible 放行+审计、dangerous 拦截
ok(evaluate('smart_read', { mode: 'gate' }).allow, 'gate 下 read 放行')
const rev = evaluate('smart_edit', { mode: 'gate' })
ok(rev.allow && rev.audit, 'gate 下 reversible 放行但标审计')
const dg = evaluate('rm', { mode: 'gate' })
ok(!dg.allow && dg.needConfirm && dg.action === 'confirm-required', 'gate 下 dangerous 应拦截并要求确认')

// 4) 确认后放行
const confirmed = new Set(['rm'])
ok(evaluate('rm', { mode: 'gate', confirmed }).allow, '确认后 dangerous 应放行')

// 5) 预算上限
ok(!evaluate('rm', { mode: 'gate', sessionCount: 3, maxPerSession: 3 }).allow, '达上限应拒绝')
ok(evaluate('rm', { mode: 'gate', confirmed, sessionCount: 3 }).allow, '已确认的不受预算限制')

// 6) audit 模式全放行
ok(evaluate('rm', { mode: 'audit' }).audit, 'audit 模式应标审计')

// 7) smart_* 全覆盖（整合后工具面）
for (const n of ['smart_read', 'smart_edit', 'smart_write', 'smart_glob', 'smart_grep']) {
  ok(n in TOOL_RISK, `${n} 必须在风险表中`)
}

console.log(`tool_risk_policy: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
