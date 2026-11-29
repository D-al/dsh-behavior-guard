import assert from 'node:assert/strict'
import { ActionLedger } from '../tools/action_ledger.mjs'
import { TruthChecker } from '../tools/truth_check.mjs'

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log('[OK] ' + name); pass++ }
  catch (e) { console.log('[FAIL] ' + name + ' :: ' + e.message); fail++ }
}

// ── ActionLedger ──
t('账本只记框架写入的事实，成功/失败分类正确', () => {
  const l = new ActionLedger()
  l.record('s1', { step: 1, tool: 'write', ok: true, note: 'a.js' })
  l.record('s1', { step: 2, tool: 'read', ok: false, note: 'ENOENT' })
  const f = l.facts('s1')
  assert.deepEqual(f.done, ['write'])
  assert.ok(f.failed[0].includes('ENOENT'))
})

t('账本渲染含目标+已完成+失败，且声明框架记录', () => {
  const l = new ActionLedger()
  l.setGoal('s1', '修复登录 bug')
  l.record('s1', { step: 1, tool: 'edit', ok: true, note: 'login.js' })
  const text = l.render('s1')
  assert.ok(text.includes('修复登录 bug'))
  assert.ok(text.includes('edit'))
  assert.ok(text.includes('框架记录'))
  assert.ok(text.includes('不要凭记忆'))
})

t('账本容量上限生效', () => {
  const l = new ActionLedger({ maxEntries: 5 })
  for (let i = 0; i < 20; i++) l.record('s2', { step: i, tool: 'read', ok: true })
  assert.equal(l.facts('s2').done.length, 5)
})

t('账本字节降级：超长文本被压缩', () => {
  const l = new ActionLedger({ maxChars: 200 })
  l.setGoal('s3', '目标'.repeat(100))
  for (let i = 0; i < 10; i++) l.record('s3', { step: i, tool: 'write', ok: true, note: '很长的说明'.repeat(20) })
  assert.ok(Buffer.byteLength(l.render('s3'), 'utf8') <= 400)
})

t('关闭时账本不记录', () => {
  const l = new ActionLedger({ enabled: false })
  l.record('s4', { step: 1, tool: 'write', ok: true })
  assert.equal(l.stats().entries, 0)
})

// ── TruthChecker ──
t('真实状态只认结构化字段，不读正文', () => {
  const c = new TruthChecker()
  assert.equal(c.realStatus({ ok: true }), 'success')
  assert.equal(c.realStatus({ isError: true }), 'fail')
  assert.equal(c.realStatus({ code: 0 }), 'success')
  assert.equal(c.realStatus({ code: 1 }), 'fail')
  assert.equal(c.realStatus({ content: '成功完成' }), 'unknown')
})

t('真实成功却声称失败 → 冲突并注入校正', () => {
  const c = new TruthChecker()
  const r = c.check('s1', '所有工具都报栈溢出错误，无法获取内容', { ok: true }, 'read', 3)
  assert.equal(r.conflict, true)
  assert.equal(r.claim, 'fail')
  assert.equal(r.real, 'success')
  assert.equal(r.injected, true)
  assert.ok(r.message.includes('工具回执'))
})

t('真实失败却声称成功 → 同样拦截', () => {
  const c = new TruthChecker()
  const r = c.check('s1', '已经成功写入文件', { isError: true }, 'write', 3)
  assert.equal(r.conflict, true)
  assert.equal(r.claim, 'success')
  assert.equal(r.real, 'fail')
})

t('叙述与真值一致 → 不告警', () => {
  const c = new TruthChecker()
  assert.equal(c.check('s1', '写入失败', { isError: true }).conflict, false)
  assert.equal(c.check('s1', '写入成功', { ok: true }).conflict, false)
})

t('注入次数上限生效', () => {
  const c = new TruthChecker({ maxInjectPerSession: 2 })
  for (let i = 0; i < 5; i++) {
    const r = c.check('s1', '工具报错了', { ok: true }, 'read', i)
    if (i < 2) assert.equal(r.injected, true)
    else assert.equal(r.injected, false)
  }
  assert.equal(c.stats().injections, 2)
})

t('模糊叙述不误报', () => {
  const c = new TruthChecker()
  assert.equal(c.check('s1', '我需要查看文件内容', { ok: true }).conflict, false)
  assert.equal(c.check('s1', '', { ok: true }).conflict, false)
})

console.log('\n结果 ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
