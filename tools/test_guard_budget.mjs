// test_guard_budget.mjs — 集中式守卫预算单测（2026-12-02）
import { PRIORITY, deriveThreshold, createGuardLedger } from './guard_budget.mjs'
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }

// 1) 数据推导阈值
// 95 个 0 + 5 个 1 → p95 是第 95 个 = 0，但至少返回 1
const values = Array.from({ length: 100 }, (_, i) => (i < 95 ? 0 : 1))
const d = deriveThreshold(values, { fallback: 1 })
ok(d.confidence === 'high' && d.value === 1, '100样本应算出p95(至少1)')
ok(d.samples === 100 && d.p50 !== undefined, '应返回样本数与p50')
const small = deriveThreshold([1, 2, 3], { fallback: 4 })
ok(small.confidence === 'low' && small.value === 4, '小样本应保守回退')

// 2) 账本：高优先级保留额度
const ledger = createGuardLedger({ perTurn: 2, priorityReserve: PRIORITY.AUDIT })
ok(ledger.request('safety', PRIORITY.SAFETY).ok, '安全守卫应通过')
ok(ledger.request('audit', PRIORITY.AUDIT).ok, '审计守卫应通过')
const low = ledger.request('reflection', PRIORITY.REFLECTION)
ok(!low.ok && low.reason.includes('per-turn'), '低优先级应被额度挡住（高优先级保留）')

// 3) 新轮重置
ledger.newTurn(2)
ok(ledger.request('reflection', PRIORITY.REFLECTION).ok, '新轮应重置 per-turn')

// 4) 每会话上限
const l2 = createGuardLedger({ perTurn: 20, perSession: 2 })
ok(l2.request('a', PRIORITY.AUDIT).ok && l2.request('b', PRIORITY.AUDIT).ok, '前两次应通过')
ok(!l2.request('c', PRIORITY.AUDIT).ok, '第三次应被 per-session 挡住')

// 5) token 预算
const l3 = createGuardLedger({ perTurn: 10, tokensPerTurn: 100, tokensPerSession: 1000 })
ok(l3.request('a', PRIORITY.AUDIT, { tokens: 80 }).ok, '80 token 应通过')
ok(!l3.request('b', PRIORITY.AUDIT, { tokens: 30 }).ok, '超 token 预算应拒绝')

// 6) force 绕过（仅安全）
const l4 = createGuardLedger({ perTurn: 0, perSession: 0 })
ok(!l4.request('x', PRIORITY.SAFETY).ok, '无额度时普通申请失败')
ok(l4.request('emergency', PRIORITY.SAFETY, { force: true }).ok, 'force 应绕过')

// 7) 可观测：history 记录决策
ok(l4.history.length === 2 && l4.history[0].granted === false && l4.history[1].granted === true, 'history 应记录每次决策')

// 8) 兼容旧代码 record
const l5 = createGuardLedger({ perTurn: 0 })
l5.record('legacy', PRIORITY.AUDIT, 50)
ok(l5.usage.turnCount === 1 && l5.usage.turnTokens === 50, 'record 应记账')

console.log(`guard_budget: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
