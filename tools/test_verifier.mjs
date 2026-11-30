// 单测：Verifier 独立验收员真功能（2026-11-30）
import { preScreen, normalizeVerdict, canDeliver, canSpend, DEFAULT_CFG } from './verifier.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verifier-'))
const good = path.join(tmp, 'good.txt')
fs.writeFileSync(good, '这是验收产物内容\n验收项：文件存在且内容完整', 'utf8')
const empty = path.join(tmp, 'empty.txt')
fs.writeFileSync(empty, '', 'utf8')

console.log('=== preScreen 确定性预筛 ===')
ok(preScreen('')?.verdict === 'FAIL', '无路径 → FAIL')
ok(preScreen(path.join(tmp, 'nope.txt'))?.verdict === 'FAIL', '文件不存在 → FAIL')
ok(preScreen(empty)?.verdict === 'FAIL', '空文件 → FAIL')
ok(preScreen(good) === null, '正常文件 → null（需 LLM 验收）')

console.log('=== normalizeVerdict 三态 ===')
ok(normalizeVerdict({ verdict: 'PASS', reason: 'ok' }).verdict === 'PASS', 'PASS 保留')
ok(normalizeVerdict({ verdict: 'FAIL', reason: 'no' }).verdict === 'FAIL', 'FAIL 保留')
ok(normalizeVerdict({ verdict: 'INCONCLUSIVE', reason: '?' }).verdict === 'INCONCLUSIVE', 'INCONCLUSIVE 保留')
ok(normalizeVerdict(null).verdict === 'INCONCLUSIVE', 'null → INCONCLUSIVE（fail-closed）')
ok(normalizeVerdict({ verdict: 'YES' }).verdict === 'INCONCLUSIVE', '非法值 → INCONCLUSIVE')
ok(normalizeVerdict({ verdict: 'pass', reason: 'x' }).verdict === 'PASS', '小写 pass 归一化')
ok(normalizeVerdict({ reason: 'missing' }).verdict === 'INCONCLUSIVE', '缺 verdict → INCONCLUSIVE')

console.log('=== canDeliver 只有 PASS 放行 ===')
ok(canDeliver('PASS') === true, 'PASS → 可交付')
ok(canDeliver('FAIL') === false, 'FAIL → 拦截')
ok(canDeliver('INCONCLUSIVE') === false, 'INCONCLUSIVE → 拦截（关键）')
ok(canDeliver(null) === false, 'null → 拦截')

console.log('=== canSpend 预算 ===')
ok(canSpend({}) === true, '0次 → 可用')
ok(canSpend({ verifierVerdictsTotal: 1 }) === true, '1次 → 可用')
ok(canSpend({ verifierVerdictsTotal: 2 }) === false, '2次 → 预算耗尽')
ok(canSpend({ verifierVerdictsTotal: 1 }, { maxVerdictsPerSession: 1 }) === false, '自定义上限生效')

console.log('=== 源码接线验证（不是只测模块）===')
const idx = fs.readFileSync('D:/Brain/publish/dsh-behavior-guard/index.mjs', 'utf8')
ok(idx.includes("kind: 'verifier_verdict'"), 'index.mjs 有 verifier_verdict 打点')
ok(idx.includes('_verifyPreScreen('), 'present gate 接了确定性预筛')
ok(idx.includes('_canDeliver(verdict)'), '结论影响交付决策')
ok(idx.includes('cfg.verifyEnabled !== false'), '复活了死开关 verifyEnabled')
ok(idx.includes('verifierMaxPerSession'), '有预算配置')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
