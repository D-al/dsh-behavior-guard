// test_context_live_archive.mjs — 实时归档单测（2026-12-02）
import { createLiveArchive } from './context_live_archive.mjs'
import { readFileSync, unlinkSync, existsSync } from 'node:fs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }
const p = 'D:/tmp/test_live_archive.mjs.jsonl'
if (existsSync(p)) unlinkSync(p)
const ar = createLiveArchive({ path: p })

// 归档成功结果
check('record 返回 true', ar.record({ name: 'smart_read', agent: { session: { id: 'session-x', step: 3 } } },
  { isError: false, value: { content: '这是一段足够长的工具结果文本' } }) === true)
const lines = readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
check('写入1行', lines.length === 1)
check('字段正确', lines[0].sid === 'session-x' && lines[0].tool === 'smart_read' && lines[0].step === 3)
check('正文保留', lines[0].text.includes('工具结果文本'))

// 短文本不归档
check('短文本跳过', ar.record({ name: 'x' }, { value: { content: '短' } }) === false)
// 无正文不归档
check('无正文跳过', ar.record({ name: 'x' }, { value: {} }) === false)
// 数组 content
check('数组content', ar.record({ name: 'smart_grep', agent: { session: { id: 's2' } } },
  { value: { content: [{ type: 'text', text: '匹配结果一行文本' }, { type: 'image', data: 'x' }] } }) === true)
const lines2 = readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
check('数组提取正确', lines2[1].text === '匹配结果一行文本' && lines2[1].sid === 's2')
// 失败静默
check('exec为null不崩', ar.record(null, null) === false)

console.log(`context_live_archive: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
