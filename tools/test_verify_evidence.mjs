import assert from 'node:assert/strict'
import { VerifyEvidence, makeVerifyEvidence, unknownCodeHint } from '../tools/verify_evidence.mjs'

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log('[OK] ' + name); pass++ }
  catch (e) { console.log('[FAIL] ' + name + ' :: ' + e.message); fail++ }
}

const ve = new VerifyEvidence()

t('硬证据：exit 0 算（命令+明确退出码）', () => {
  const r = ve.hasHardEvidence('我跑了 node tools/test.mjs，exit 0，全部通过')
  assert.equal(r.verified, true)
  assert.equal(r.kind, 'exit_code')
  assert.match(r.evidence, /exit 0/i)
})

t('硬证据：ExitCode: 0 / 退出码 0 都算', () => {
  assert.equal(ve.hasHardEvidence('pwsh 执行结果 ExitCode: 0').kind, 'exit_code')
  assert.equal(ve.hasHardEvidence('命令退出码 0').kind, 'exit_code')
})

t('硬证据：5 passed 算（测试结果数字）', () => {
  const r = ve.hasHardEvidence('测试输出：5 passed')
  assert.equal(r.verified, true)
  assert.equal(r.kind, 'test_result')
  assert.match(r.evidence, /5 passed/i)
})

t('硬证据：N/N tests 与 PASS x/y 都算', () => {
  assert.equal(ve.hasHardEvidence('回归结果 N/N tests 全绿').kind, 'test_result')
  assert.equal(ve.hasHardEvidence('PASS 5/5').kind, 'test_result')
  assert.equal(ve.hasHardEvidence('6/6 tests 通过').kind, 'test_result')
})

t('无证据宣称：应该没问题 / 我确认了 / 看起来正确 不算硬证据', () => {
  for (const s of ['应该没问题', '我确认了', '看起来正确', '已经验证过了']) {
    const r = ve.hasHardEvidence(s)
    assert.equal(r.verified, false, s)
    assert.equal(r.kind, '', s)
  }
})

t('硬证据：读回一致需叙述陈述 + context.readback 结构化确认', () => {
  const rb = { matched: true, hash: 'abc123', expectedHash: 'abc123' }
  assert.equal(ve.hasHardEvidence('读回内容与预期一致', { readback: rb }).kind, 'readback')
  // 只有措辞、没有结构化读回证据 → 不算
  assert.equal(ve.hasHardEvidence('读回内容与预期一致').verified, false)
  // 只有结构化字段、叙述没说 → 不算
  assert.equal(ve.hasHardEvidence('继续处理', { readback: rb }).verified, false)
})

t('验证宣称无证据 → fake=true 且带 reason/message', () => {
  const r = ve.checkClaim('s1', '我已经验证过了，应该没问题')
  assert.equal(r.fake, true)
  assert.ok(r.reason.includes('硬证据'))
  assert.ok(r.message.length > 0)
})

t('验证宣称有证据 → fake=false', () => {
  const r = ve.checkClaim('s2', '已验证：node tools/test.mjs，exit 0')
  assert.equal(r.fake, false)
  const r2 = ve.checkClaim('s2', '测试通过，5 passed')
  assert.equal(r2.fake, false)
})

t('无验证宣称不误报（fake=false）', () => {
  for (const s of ['我读了一下文件，内容如下', '正在处理中', '应该没问题']) {
    assert.equal(ve.checkClaim('s3', s).fake, false, s)
  }
})

t('每会话注入上限：超过后仍 fake=true 但 message 为空', () => {
  const v = new VerifyEvidence({ maxInjectPerSession: 2 })
  const a = v.checkClaim('sess-A', '已验证，应该没问题')
  const b = v.checkClaim('sess-A', '测试通过，看起来正确')
  const c = v.checkClaim('sess-A', '确认生效，我确认了')
  assert.equal(a.fake, true); assert.ok(a.message.length > 0)
  assert.equal(b.fake, true); assert.ok(b.message.length > 0)
  assert.equal(c.fake, true); assert.equal(c.message, '')
  assert.equal(v.stats().injections, 2)
})

t('reset 释放会话注入计数', () => {
  const v = new VerifyEvidence({ maxInjectPerSession: 1 })
  assert.equal(v.checkClaim('sess-B', '已验证').fake, true)
  assert.equal(v.checkClaim('sess-B', '已验证').message, '')
  assert.equal(v.stats().sessions, 1)
  v.reset('sess-B')
  assert.equal(v.stats().injections, 0)
  assert.ok(v.checkClaim('sess-B', '已验证').message.length > 0)
})

t('关闭开关 / requireEvidence=false 时不再判 fake', () => {
  assert.equal(new VerifyEvidence({ enabled: false }).checkClaim('s', '已验证').fake, false)
  assert.equal(new VerifyEvidence({ requireEvidence: false }).checkClaim('s', '已验证').fake, false)
})

t('工厂函数 makeVerifyEvidence 可用', () => {
  const v = makeVerifyEvidence({ maxInjectPerSession: 1 })
  assert.ok(v instanceof VerifyEvidence)
  assert.equal(v.checkClaim('s', '测试通过').fake, true)
})

t('unknownCodeHint：UNKNOWN 返回非 null 兜底策略', () => {
  const h = unknownCodeHint('UNKNOWN', 'pwsh', {})
  assert.ok(typeof h === 'string' && h.length > 0)
  assert.match(h, /文档/)
  assert.match(h, /最小参数/)
  assert.match(h, /只读工具/)
})

t('unknownCodeHint：ABORTED / 用户取消 返回 null，已有专用提示的码不抢', () => {
  assert.equal(unknownCodeHint('ABORTED', 'ask'), null)
  assert.equal(unknownCodeHint('ASK_CANCELLED', 'ask'), null)
  assert.equal(unknownCodeHint('FS_NOT_FOUND', 'read'), null)
})

console.log('\n结果 ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
