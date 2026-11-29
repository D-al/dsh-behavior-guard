import assert from 'node:assert/strict'
import { ToolBreaker } from '../tools/tool_breaker.mjs'

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log('[OK] ' + name); pass++ }
  catch (e) { console.log('[FAIL] ' + name + ' :: ' + e.message); fail++ }
}

const cfg = { warnAt: 2, blockAt: 3, terminateAt: 6 }

t('参数归一化：键序/空格/路径差异视为同一指纹', () => {
  const b = new ToolBreaker(cfg)
  assert.equal(b.fingerprint('read', { file_path: 'D:/a.js', offset: 1 }),
               b.fingerprint('read', { offset: 1, file_path: 'D:\\a.js' }))
})

t('参数归一化：路径大小写与噪声键不参与指纹（模式大小写保留语义）', () => {
  const b = new ToolBreaker(cfg)
  assert.equal(b.fingerprint('read', { file_path: 'D:/A.js', timeout: 100 }),
               b.fingerprint('read', { file_path: 'd:\\a.js', timeout: 999 }))
  assert.notEqual(b.fingerprint('grep', { pattern: 'ABC' }), b.fingerprint('grep', { pattern: 'abc' }))
})

t('正常成功调用永不触发断路器（防误拦核心）', () => {
  const b = new ToolBreaker(cfg)
  const args = { file_path: 'D:/x.js' }
  for (let i = 0; i < 20; i++) {
    assert.equal(b.check('read', args).decision, 'allow')
    b.check('read', args, { ok: true })
  }
  assert.equal(b.stats().tracked, 0)
})

t('失败驱动阶梯：第2次失败warn', () => {
  const b = new ToolBreaker(cfg)
  const args = { file_path: 'D:/x.js' }
  assert.equal(b.check('read', args, { isError: true, content: 'ENOENT' }).decision, 'allow')  // 第1次失败
  assert.equal(b.check('read', args, { isError: true, content: 'ENOENT' }).decision, 'warn')   // 第2次
})

t('失败3次后调用被deny（工具从决策空间移除）', () => {
  const b = new ToolBreaker(cfg)
  const args = { file_path: 'D:/y.js' }
  b.check('read', args, { isError: true, content: 'ENOENT' })
  b.check('read', args, { isError: true, content: 'ENOENT' })
  const third = b.check('read', args, { isError: true, content: 'ENOENT' })
  assert.equal(third.decision, 'block')
  const denied = b.check('read', args)
  assert.equal(denied.decision, 'block')
  assert.ok(denied.reason.includes('移除'))
})

t('确定性错误分类', () => {
  const b = new ToolBreaker(cfg)
  assert.equal(b.classifyError('read', { content: 'ENOENT: no such file' }), 'deterministic')
  assert.equal(b.classifyError('read', { code: 403 }), 'deterministic')
  assert.equal(b.classifyError('pwsh', { content: 'Error: timeout' }), 'transient')
  assert.equal(b.classifyError('glob', { content: 'ok' }), 'semantic')
})

t('瞬态错误不累加断路器', () => {
  const b = new ToolBreaker(cfg)
  const args = { pattern: 'x' }
  for (let i = 0; i < 5; i++) {
    const r = b.check('grep', args, { content: 'ETIMEDOUT' })
    assert.equal(r.errorClass, 'transient')
  }
  // 瞬态也会建条目，但 count 不增长
  assert.equal(b.check('grep', args).decision, 'allow')
})

t('成功后复位', () => {
  const b = new ToolBreaker(cfg)
  const args = { file_path: 'D:/z.js' }
  b.check('read', args, { isError: true, content: 'ENOENT' })
  b.check('read', args, { isError: true, content: 'ENOENT' })
  b.check('read', args, { ok: true })
  assert.equal(b.stats().tracked, 0)
  assert.equal(b.check('read', args).decision, 'allow')
})

t('授权恢复可解封', () => {
  const b = new ToolBreaker(cfg)
  const args = { file_path: 'D:/w.js' }
  const fp = b.fingerprint('read', args)
  for (let i = 0; i < 3; i++) b.check('read', args, { isError: true, content: 'ENOENT' })
  assert.equal(b.check('read', args).decision, 'block')
  assert.equal(b.authorize(fp, 'user approved'), true)
  assert.equal(b.check('read', args).decision, 'allow')
})

t('不同文件互不干扰', () => {
  const b = new ToolBreaker(cfg)
  for (let i = 0; i < 3; i++) b.check('read', { file_path: 'D:/a.js' }, { isError: true, content: 'ENOENT' })
  assert.equal(b.check('read', { file_path: 'D:/b.js' }).decision, 'allow')
})

t('语义错误不累加断路器（只拦确定性失败）', () => {
  const b = new ToolBreaker(cfg)
  const args = { file_path: 'D:/sem.js' }
  for (let i = 0; i < 5; i++) b.check('read', args, { isError: true, content: '200但空结果' })
  assert.equal(b.check('read', args).decision, 'allow')
})

t('关闭开关时全部放行', () => {
  const b = new ToolBreaker({ enabled: false })
  for (let i = 0; i < 10; i++) assert.equal(b.check('read', { file_path: 'D:/q.js' }, { isError: true, content: 'ENOENT' }).decision, 'allow')
})

t('三态：冷却后进入half-open给受控探测', () => {
  const b = new ToolBreaker({ ...cfg, cooldownMs: 1 })
  const args = { file_path: 'D:/h.js' }
  for (let i = 0; i < 3; i++) b.check('read', args, { isError: true, content: 'ENOENT' })
  assert.equal(b.check('read', args).decision, 'block')
  const until = Date.now() + 5
  while (Date.now() < until) { /* 等 cooldown */ }
  const probe = b.check('read', args)
  assert.equal(probe.decision, 'allow')
  assert.equal(probe.probe, true)
})

console.log('\n结果 ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
