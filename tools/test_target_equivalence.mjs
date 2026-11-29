import assert from 'node:assert/strict'
import { TargetEquivalence, makeTargetEquivalence, isUnproductive } from '../tools/target_equivalence.mjs'

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log('[OK] ' + name); pass++ }
  catch (e) { console.log('[FAIL] ' + name + ' :: ' + e.message); fail++ }
}

const DET = 'deterministic'
const UNPROD = 'unproductive'

t('read/pwsh/glob 同一路径产生相同 targetKey', () => {
  const g = new TargetEquivalence()
  const a = g.targetKey('read', { file_path: 'D:/src/x.js' })
  const b = g.targetKey('pwsh', { path: 'D:\\src\\x.js' })
  const c = g.targetKey('glob', { pattern: 'd:/src/x.js' })
  assert.equal(a, 'd:/src/x.js')
  assert.equal(a, b)
  assert.equal(b, c)
})

t('pwsh 命令串中的目标路径也归一到同一 key（执行动作解析，非正文扫描）', () => {
  const g = new TargetEquivalence()
  assert.equal(g.targetKey('pwsh', { command: 'cat D:/src/x.js' }), 'd:/src/x.js')
  assert.equal(g.targetKey('pwsh', { command: 'Get-Content D:\\src\\x.js' }), 'd:/src/x.js')
  assert.equal(g.targetKey('read', { file_path: 'D:/src/x.js' }),
               g.targetKey('pwsh', { command: 'cat D:/src/x.js' }))
})

t('不同路径产生不同 key', () => {
  const g = new TargetEquivalence()
  assert.notEqual(g.targetKey('read', { file_path: 'D:/a.js' }),
                  g.targetKey('read', { file_path: 'D:/b.js' }))
  assert.notEqual(g.targetKey('glob', { pattern: 'D:/src/*.js' }),
                  g.targetKey('read', { file_path: 'D:/src/a.js' }))
})

t('targetKey 与 sid 无关', () => {
  const g = new TargetEquivalence()
  assert.equal(g.targetKey('read', { file_path: 'D:/x.js' }),
               g.targetKey('read', { file_path: 'D:/x.js' }))
  // 同一工具函数不接收 sid，语义上不含会话维度
  assert.equal(Object.keys(g.stats()).includes('tracked'), true)
})

t('UNPRODUCTIVE：glob 的 meta.paths 为空数组', () => {
  assert.equal(isUnproductive({ ok: true, meta: { paths: [] } }, 'glob'), true)
  assert.equal(isUnproductive({ ok: true, meta: { paths: ['a.js'] } }, 'glob'), false)
})

t('UNPRODUCTIVE：no matches / timedOut 明确标志', () => {
  assert.equal(isUnproductive({ content: 'no matches found' }, 'grep'), true)
  assert.equal(isUnproductive({ content: 'No files were found' }, 'glob'), true)
  assert.equal(isUnproductive({ timedOut: true }, 'pwsh'), true)
  assert.equal(isUnproductive({ content: '"timedOut":true' }, 'glob'), true)
  assert.equal(isUnproductive({ matches: 0 }, 'grep'), true)
})

t('UNPRODUCTIVE：不泛泛扫正文（长文本里的词句不算）', () => {
  const long = 'x'.repeat(200) + ' no files anywhere'
  assert.equal(isUnproductive({ content: long }, 'glob'), false)
  assert.equal(isUnproductive({ ok: true, content: '正常内容' }, 'read'), false)
  assert.equal(isUnproductive(null, 'read'), false)
})

t('两类预算独立累加：deterministic 不污染 unproductive', () => {
  const g = new TargetEquivalence()
  const key = g.targetKey('read', { file_path: 'D:/indep.js' })
  let r
  r = g.budgetCheck('s1', key, DET, 1)
  assert.equal(r.decision, 'allow')
  assert.equal(r.count, 1)
  r = g.budgetCheck('s1', key, DET, 2)
  assert.equal(r.decision, 'warn')          // budget=3 → warn 在第 2 次
  assert.equal(r.class, DET)
  r = g.budgetCheck('s1', key, DET, 3)
  assert.equal(r.decision, 'block')
  assert.equal(r.class, DET)
  assert.equal(r.count, 3)
  assert.ok(r.reason.includes('ToolScan RAC'))
  // 确定性计数已达阈值，但非生产性计数仍为 0
  assert.equal(g.stats().byClass.unproductive, 0)
  assert.equal(g.stats().byClass.deterministic, 3)
})

t('两类预算独立阈值：det=3 / unprod=4 分别在第 3、4 次拦截', () => {
  const g = new TargetEquivalence({ deterministicBudget: 3, unproductiveBudget: 4 })
  const kd = 'd:/det.js'
  const ku = 'd:/unprod.js'
  assert.equal(g.budgetCheck('s2', kd, DET, 1).decision, 'allow')
  assert.equal(g.budgetCheck('s2', kd, DET, 2).decision, 'warn')
  const d2 = g.budgetCheck('s2', kd, DET, 3)
  assert.equal(d2.decision, 'block')
  assert.equal(d2.class, DET)

  assert.equal(g.budgetCheck('s2', ku, UNPROD, 1).decision, 'allow')
  assert.equal(g.budgetCheck('s2', ku, UNPROD, 2).decision, 'allow')
  assert.equal(g.budgetCheck('s2', ku, UNPROD, 3).decision, 'warn')
  const u4 = g.budgetCheck('s2', ku, UNPROD, 4)
  assert.equal(u4.decision, 'block')
  assert.equal(u4.class, UNPROD)
})

t('原始结果对象可直接传入，由 isUnproductive 判为非生产性', () => {
  const g = new TargetEquivalence()
  const r = g.budgetCheck('s3', 'd:/empty.js', { meta: { paths: [] }, tool: 'glob' }, 1)
  assert.equal(r.class, UNPROD)
  assert.equal(r.count, 1)
})

t('换工具访问同一目标计入预算（distinctToolsPenalty 默认开启）', () => {
  const g = new TargetEquivalence()
  const key = 'd:/detour.js'
  const r1 = g.budgetCheck('s4', key, { class: DET, tool: 'read' }, 1)
  assert.equal(r1.decision, 'allow')
  assert.equal(r1.count, 1)
  // 换 pwsh：既有记录 + 新工具 → 额外加权一次 → count=3 → block
  const r2 = g.budgetCheck('s4', key, { class: DET, tool: 'pwsh' }, 2)
  assert.equal(r2.count, 3)
  assert.equal(r2.decision, 'block')
  // 同一目标换工具后仍被同一预算拦截，而不是三个独立指纹各算一次
  assert.equal(g.budgetCheck('s4', key, { class: DET, tool: 'glob' }, 3).decision, 'block')
})

t('关闭 distinctToolsPenalty 时换工具仅算一次', () => {
  const g = new TargetEquivalence({ distinctToolsPenalty: false })
  const key = 'd:/nopoint.js'
  g.budgetCheck('s5', key, { class: DET, tool: 'read' }, 1)
  const r2 = g.budgetCheck('s5', key, { class: DET, tool: 'pwsh' }, 2)
  assert.equal(r2.count, 2)
  assert.equal(r2.decision, 'warn')
})

t('成功后复位该目标的两类计数', () => {
  const g = new TargetEquivalence()
  const key = 'd:/reset.js'
  g.budgetCheck('s6', key, DET, 1)
  g.budgetCheck('s6', key, DET, 2)
  g.budgetCheck('s6', key, UNPROD, 3)
  assert.equal(g.stats().byClass.deterministic, 2)
  assert.equal(g.stats().byClass.unproductive, 1)
  assert.equal(g.onSuccess('s6', key), true)
  assert.equal(g.stats().targets, 0)
  const r = g.budgetCheck('s6', key, DET, 4)
  assert.equal(r.decision, 'allow')
  assert.equal(r.count, 1)
})

t('关闭开关时全部放行（targetKey 仍可用）', () => {
  const g = new TargetEquivalence({ enabled: false })
  assert.equal(g.targetKey('read', { file_path: 'D:/off.js' }), 'd:/off.js')
  for (let i = 0; i < 10; i++) {
    assert.equal(g.budgetCheck('s7', 'd:/off.js', DET, i).decision, 'allow')
  }
  assert.equal(g.onSuccess('s7', 'd:/off.js'), false)
  assert.equal(g.stats().targets, 0)
})

t('stats/reset 按 sid 隔离', () => {
  const g = new TargetEquivalence()
  g.budgetCheck('sa', 'd:/a.js', DET, 1)
  g.budgetCheck('sb', 'd:/b.js', UNPROD, 1)
  assert.equal(g.stats().tracked, 2)
  assert.equal(g.stats().targets, 2)
  assert.equal(g.reset('sa'), true)
  assert.equal(g.stats().tracked, 1)
  assert.equal(g.stats().targets, 1)
  assert.equal(g.reset('not-exist'), false)
  g.reset()
  assert.equal(g.stats().targets, 0)
})

t('makeTargetEquivalence 工厂与 class 等价', () => {
  const g = makeTargetEquivalence({ deterministicBudget: 1 })
  assert.ok(g instanceof TargetEquivalence)
  assert.equal(g.budgetCheck('sf', 'd:/f.js', DET, 1).decision, 'block')
})

console.log('\n结果 ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
