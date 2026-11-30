// 单测：Verifier P0/P1 bug 全修（2026-11-30，穷举测试驱动）
// 覆盖：假PASS（err优先/多tag）、verdict类型、trim、reason类型化、大文件、空白头、预算
import { preScreen, normalizeVerdict, canDeliver, canSpend } from './verifier.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verifier-p0-'))

console.log('=== P0：normalizeVerdict 非字符串 verdict（假 PASS）===')
ok(normalizeVerdict({ verdict: ['PASS'] }).verdict === 'INCONCLUSIVE', '数组[PASS] → INCONCLUSIVE（原假PASS）')
ok(normalizeVerdict({ verdict: ['FAIL'] }).verdict === 'INCONCLUSIVE', '数组[FAIL] → INCONCLUSIVE')
ok(normalizeVerdict({ verdict: 123 }).verdict === 'INCONCLUSIVE', '数字 → INCONCLUSIVE')
ok(normalizeVerdict({ verdict: { x: 1 } }).verdict === 'INCONCLUSIVE', '对象 → INCONCLUSIVE')

console.log('=== P2：trim / reason 类型化 ===')
ok(normalizeVerdict({ verdict: 'PASS ' }).verdict === 'PASS', "'PASS ' → PASS（trim）")
ok(normalizeVerdict({ verdict: 'PASS\n' }).verdict === 'PASS', "'PASS\\n' → PASS")
ok(normalizeVerdict({ verdict: 'pass' }).verdict === 'PASS', '小写 → PASS')
ok(normalizeVerdict({ verdict: 'PASS但有问题' }).verdict === 'INCONCLUSIVE', '带后缀 → INCONCLUSIVE')
ok(normalizeVerdict({ verdict: 'FAIL', reason: { a: 1 } }).reason === '{"a":1}', '对象 reason → JSON 字符串')
ok(!normalizeVerdict({ verdict: 'FAIL', reason: 'a\x00b' }).reason.includes('\x00'), '控制字符被过滤')

console.log('=== P1：preScreen 大文件 / 空白头 ===')
const bigEmptyHead = path.join(tmp, 'big-empty-head.txt')
fs.writeFileSync(bigEmptyHead, ' '.repeat(5000) + 'real content', 'utf8')
ok(preScreen(bigEmptyHead) === null, '前4096空白但有正文 → 不误判空（交LLM）')
const allBlank = path.join(tmp, 'all-blank.txt')
fs.writeFileSync(allBlank, ' '.repeat(100), 'utf8')
ok(preScreen(allBlank)?.verdict === 'FAIL', '全空白小文件 → FAIL')
const small = path.join(tmp, 'small.txt')
fs.writeFileSync(small, 'ok', 'utf8')
ok(preScreen(small) === null, '正常文件 → null')

console.log('=== canDeliver 严格三态 ===')
for (const v of ['PASS', 'FAIL', 'INCONCLUSIVE', null, undefined, '', 'pass']) {
  const expect = v === 'PASS' || v === 'pass'
  ok(canDeliver(v) === expect, `canDeliver(${JSON.stringify(v)}) = ${expect}`)
}

console.log('=== canSpend 边界 ===')
ok(canSpend({ verifierVerdictsTotal: NaN }) === true, 'NaN → 视为0可用')
ok(canSpend({ verifierVerdictsTotal: -1 }) === true, '负数 → 可用')
ok(canSpend({ verifierVerdictsTotal: 2 }) === false, '满预算 → 不可用')

console.log('=== 源码接线验证 ===')
const idx = fs.readFileSync('D:/Brain/publish/dsh-behavior-guard/index.mjs', 'utf8')
ok(/if \(err\) \{\s*return resolve\(\{ verdict: 'INCONCLUSIVE'/.test(idx), 'P0-1 err优先')
ok(idx.includes('matchAll(/^\\s*\\[(PASS|FAIL|INCONCLUSIVE)\\]\\s*(.*)$/gm)'), 'P0-2 锚定行首取最后')
ok(idx.includes('state.verifierPassedFlag'), 'PASS用独立字段不污染verifyRan')
ok(idx.includes('maxPresentGatePerSession: 4'), '预算耗尽仍保留闸门')
ok(idx.includes('verifierTimeoutMs ?? cfg.verifyTimeoutMs'), '死配置verifierTimeoutMs已接线')
ok(idx.includes('const safe = resolveSafePath(product)'), '先resolve再preScreen')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
