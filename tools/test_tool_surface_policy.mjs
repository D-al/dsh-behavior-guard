// test_tool_surface_policy.mjs — 工具面×守卫统一策略单测（2026-12-02）
import { TOOL_POLICY, policyOf, surfaceForProfile, feedbackFromGuard, auditSurface } from './tool_surface_policy.mjs'
import { RISK } from './tool_risk_policy.mjs'
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }

// 1) 核心工具在所有画像都呈递
for (const p of ['core-only', 'research', 'image', 'team', 'plan', 'ask']) {
  const s = surfaceForProfile(p)
  for (const t of ['smart_read', 'smart_edit', 'orchestrate', 'present']) {
    ok(s.includes(t), `${p} 应含 ${t}`)
  }
}

// 2) 扩展工具只在对应画像
ok(surfaceForProfile('image').includes('read_image'), 'image 应含 read_image')
ok(!surfaceForProfile('core-only').includes('read_image'), 'core-only 不应含 read_image')
ok(surfaceForProfile('research').includes('web_search'), 'research 应含 web_search')
ok(surfaceForProfile('team').includes('spawn_teammate'), 'team 应含 spawn_teammate')

// 3) 风险分级一致（与 tool_risk_policy 不矛盾）
ok(policyOf('smart_read').risk === RISK.READ, 'smart_read 风险级一致')
ok(policyOf('smart_write').risk === RISK.REVERSIBLE, 'smart_write 风险级一致')
ok(policyOf('orchestrate').guard.maxSteps === 12, 'orchestrate 携带步数约束')

// 4) 未知工具 fail-open
const unknown = policyOf('totally_new_tool')
ok(unknown._unknown && unknown.risk === RISK.READ, '未知工具应 fail-open')

// 5) 审计：dangerous 工具不应直接呈递
const issues = auditSurface(['smart_read', 'rm', 'unknown_tool'])
ok(issues.some(i => i.tool === 'rm' && i.issue.includes('dangerous')), 'dangerous 应被审计标出')
ok(issues.some(i => i.tool === 'unknown_tool' && i._unknown !== false), '未知工具应被审计标出')

// 6) 守卫反馈是确定性的、不会直接改工具面
const fb = feedbackFromGuard({ lastProbeTool: 'pwsh' }, 'd1_probe_guard')
ok(fb.demote.includes('pwsh'), 'D1 应降级反复探测的工具')
ok(feedbackFromGuard({}, 'read_denied').demote.length === 0, 'read 门控不应下架 smart_read')

// 7) 关键：风险表里列的不存在工具不在策略表（防假想敌的证据）
ok(!('rm' in TOOL_POLICY) && !('delete' in TOOL_POLICY), '不存在的危险工具不应进入呈递策略')

console.log(`tool_surface_policy: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
