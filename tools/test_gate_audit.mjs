import assert from 'node:assert/strict'
import { GateAudit, makeGateAudit } from '../tools/gate_audit.mjs'

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log('[OK] ' + name); pass++ }
  catch (e) { console.log('[FAIL] ' + name + ' :: ' + e.message); fail++ }
}

const cfg = { fpThreshold: 0.3, minSamples: 8, aftermathWindow: 5 }

t('记录拦截 + 后续做对 → 假阳性率计算（含 flagged 明细）', () => {
  const a = new GateAudit(cfg)
  a.recordBlock('s1', 'breaker', '第1步就 deny', 1, { tool: 'read' })
  a.recordAftermath('s1', 3, { producedWrite: true, reachedGoal: false, endedWithReport: false })
  a.recordBlock('s1', 'breaker', '误拦', 5)
  a.recordAftermath('s1', 6, { producedWrite: false, reachedGoal: true })
  const r = a.falsePositiveRate('breaker')
  assert.equal(r.n, 2)
  assert.equal(r.rate, 1)
  assert.equal(r.flagged.length, 2)
  assert.equal(r.flagged[0].gate, 'breaker')
  assert.equal(r.flagged[0].signals.producedWrite, true)
})

t('endedWithReport 需明确结论才算做对；仅在报告无结论时不计 FP', () => {
  const a = new GateAudit(cfg)
  a.recordBlock('s2', 'sideEffect', '正则误判', 1)
  a.recordAftermath('s2', 2, { endedWithReport: true, clearConclusion: false })
  a.recordBlock('s2', 'sideEffect', '正则误判', 3)
  a.recordAftermath('s2', 4, { endedWithReport: true, clearConclusion: true })
  const r = a.falsePositiveRate('sideEffect')
  assert.equal(r.n, 2)
  assert.equal(r.rate, 0.5)
  assert.equal(r.flagged.length, 1)
})

t('样本不足标注 low_sample（n<5）', () => {
  const a = new GateAudit(cfg)
  for (let i = 0; i < 2; i++) {
    a.recordBlock('s3', 'readGuard', '误拦', i + 1)
    a.recordAftermath('s3', i + 2, { reachedGoal: true })
  }
  const r = a.falsePositiveRate()
  assert.equal(r.n, 2)
  assert.equal(r.low_sample, true)
  assert.equal(r.lowSample, true)
})

t('样本充足不再标注 low_sample', () => {
  const a = new GateAudit(cfg)
  for (let i = 0; i < 5; i++) {
    a.recordBlock('s4', 'breaker', 'x', i + 1)
    a.recordAftermath('s4', i + 2, { reachedGoal: true })
  }
  const r = a.falsePositiveRate('breaker')
  assert.equal(r.n, 5)
  assert.equal(r.low_sample, undefined)
})

t('shouldWarn：率超阈值且样本充足才提示', () => {
  const a = new GateAudit(cfg)
  // 8 次全 FP → rate=1 > 0.3 且 n=8 → warn
  for (let i = 0; i < 8; i++) {
    a.recordBlock('s5', 'dangerGuard', 'x', i + 1)
    a.recordAftermath('s5', i + 2, { producedWrite: true })
  }
  assert.equal(a.shouldWarn('dangerGuard'), true)
  // 无 FP → 不 warn
  const b = new GateAudit(cfg)
  for (let i = 0; i < 8; i++) {
    b.recordBlock('s6', 'dangerGuard', 'x', i + 1)
    b.recordAftermath('s6', i + 2, { reachedGoal: false })
  }
  assert.equal(b.shouldWarn('dangerGuard'), false)
  // 样本不足：3 次全 FP 仍不 warn
  const c = new GateAudit(cfg)
  for (let i = 0; i < 3; i++) {
    c.recordBlock('s7', 'dangerGuard', 'x', i + 1)
    c.recordAftermath('s7', i + 2, { producedWrite: true })
  }
  assert.equal(c.shouldWarn('dangerGuard'), false)
})

t('injectHint：VERIFY_NO_CHANNEL 提示 + 每会话去重', () => {
  const a = new GateAudit(cfg)
  const hint = a.injectHint('s8', 'VERIFY_NO_CHANNEL')
  assert.match(hint, /harness 可代执行只读验证/)
  assert.match(hint, /pwsh/)
  assert.equal(a.injectHint('s8', 'VERIFY_NO_CHANNEL'), '')
  assert.equal(a.stats().injected, 1)
  // 不同会话独立
  assert.ok(a.injectHint('s9', 'VERIFY_NO_CHANNEL'))
})

t('interruptTiming：aboutToConclude / toolPending 拒绝，正常放行', () => {
  const a = new GateAudit(cfg)
  assert.equal(a.interruptTiming(3, { aboutToConclude: true }).ok, false)
  assert.equal(a.interruptTiming(3, { aboutToConclude: '总之，任务完成' }).ok, false)
  assert.equal(a.interruptTiming(3, { description: '综上所述，结论如下' }).ok, false)
  assert.equal(a.interruptTiming(3, { toolPending: true }).ok, false)
  assert.equal(a.interruptTiming(3, { pendingTool: 'pwsh' }).ok, false)
  assert.equal(a.interruptTiming(3, { aboutToConclude: false, toolPending: false }).ok, true)
})

t('窗口外 aftermath 不计入假阳性率', () => {
  const a = new GateAudit({ ...cfg, aftermathWindow: 2 })
  a.recordBlock('s10', 'breaker', 'x', 1)
  a.recordAftermath('s10', 9, { producedWrite: true })  // 9-1=8 > 2
  assert.equal(a.falsePositiveRate('breaker').n, 0)
})

t('gate 过滤 + stats + reset', () => {
  const a = new GateAudit(cfg)
  a.recordBlock('s11', 'breaker', 'x', 1)
  a.recordBlock('s11', 'readGuard', 'y', 2)
  assert.equal(a.falsePositiveRate('breaker').n, 0)
  assert.equal(a.stats().blocks, 2)
  assert.equal(a.stats().perGate.breaker, 1)
  a.reset('s11')
  assert.equal(a.stats().blocks, 0)
  assert.equal(a.stats().sessions, 0)
})

t('关闭开关全放行', () => {
  const a = new GateAudit({ enabled: false })
  assert.equal(a.recordBlock('s12', 'breaker', 'x', 1), null)
  assert.equal(a.recordAftermath('s12', 2, { producedWrite: true }), null)
  const r = a.falsePositiveRate()
  assert.equal(r.rate, 0)
  assert.equal(r.n, 0)
  assert.equal(a.shouldWarn('breaker'), false)
  assert.equal(a.injectHint('s12', 'VERIFY_NO_CHANNEL'), '')
  assert.equal(a.interruptTiming(1, { aboutToConclude: true, toolPending: true }).ok, true)
  assert.equal(a.stats().blocks, 0)
})

t('makeGateAudit 工厂与 class 行为一致', () => {
  const a = makeGateAudit(cfg)
  assert.equal(typeof a.recordBlock, 'function')
  a.recordBlock('s13', 'breaker', 'x', 1)
  a.recordAftermath('s13', 2, { reachedGoal: true })
  assert.equal(a.falsePositiveRate('breaker').rate, 1)
})

console.log('\n结果 ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
