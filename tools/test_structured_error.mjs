import assert from 'node:assert/strict'
import { extractTriad, formatTriad, AdaptiveReplanner } from '../tools/structured_error.mjs'

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log('[OK] ' + name); pass++ }
  catch (e) { console.log('[FAIL] ' + name + ' :: ' + e.message); fail++ }
}

t('三要素：文件不存在', () => {
  const x = extractTriad({ code: 'FS_NOT_FOUND', path: 'D:/a.js' }, { file_path: 'D:/a.js' })
  assert.ok(x.field.includes('file_path'))
  assert.ok(x.expected.includes('存在'))
  assert.ok(x.actual.includes('a.js'))
})

t('三要素：参数 schema 错', () => {
  const x = extractTriad({ code: 'SCHEMA_INVALID', message: 'bad param type' })
  assert.ok(x.field.includes('参数'))
  assert.ok(x.expected.includes('schema'))
})

t('三要素：锚点失配', () => {
  const x = extractTriad({ code: 'FS_EDIT_NOT_FOUND' })
  assert.equal(x.field, 'old_string')
})

t('三要素：格式含字段名/期望/实际', () => {
  const s = formatTriad(extractTriad({ code: 'FS_NOT_FOUND', path: 'D:/x.js' }),
    { suggestions: ['D:/y.js'] })
  assert.ok(s.includes('失败字段'))
  assert.ok(s.includes('期望'))
  assert.ok(s.includes('实际'))
  assert.ok(s.includes('D:/y.js'))
  assert.ok(s.includes('不要用等价方式'))
})

t('ADaPT：成功路径不重规划', () => {
  const r = new AdaptiveReplanner()
  assert.equal(r.shouldReplan('s1', { executorFailed: false }, 1).replan, false)
  assert.equal(r.stats().replans, 0)
})

t('ADaPT：失败时重规划，预算递减', () => {
  const r = new AdaptiveReplanner()
  const a = r.shouldReplan('s1', { executorFailed: true }, 1)
  assert.equal(a.replan, true)
  assert.equal(a.budget, 2)
  assert.ok(a.message.includes('只重写剩余计划'))
})

t('ADaPT：预算用尽后转明确失败', () => {
  const r = new AdaptiveReplanner({ replanBudget: 2 })
  r.shouldReplan('s1', { executorFailed: true }, 1)
  r.shouldReplan('s1', { executorFailed: true }, 3)
  const x = r.shouldReplan('s1', { executorFailed: true }, 5)
  assert.equal(x.replan, false)
  assert.equal(x.exhausted, true)
  assert.ok(x.message.includes('预算已用尽'))
})

t('ADaPT：步数冷却防抖动', () => {
  const r = new AdaptiveReplanner()
  r.shouldReplan('s1', { watchdogTriggered: true }, 5)
  const x = r.shouldReplan('s1', { watchdogTriggered: true }, 6)
  assert.equal(x.replan, false)
  assert.equal(x.cooldown, true)
})

t('ReflAct模板含状态-差距-动作三段', () => {
  const r = new AdaptiveReplanner()
  const x = r.thinkingTemplate('修复登录', '已读login.js')
  assert.ok(x.includes('当前状态'))
  assert.ok(x.includes('与目标差距'))
  assert.ok(x.includes('下一步动作'))
})

t('关闭时全部禁用', () => {
  const r = new AdaptiveReplanner({ enabled: false })
  assert.equal(r.shouldReplan('s1', { executorFailed: true }, 1).replan, false)
})

console.log('\n结果 ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
