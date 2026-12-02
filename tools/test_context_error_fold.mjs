// test_context_error_fold.mjs — 错误上下文折叠单测（2026-12-02）
import { errorCodeOf, foldDecision, foldedContent } from './context_error_fold.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }
const err = (code) => ({ isError: true, error: { code, message: code + ': detail' } })

// 结构化错误码
check('提取 code', errorCodeOf(err('FS_NOT_FOUND')) === 'FS_NOT_FOUND')
check('从 message 提取', errorCodeOf({ isError: true, error: { message: 'FS_EDIT_NOT_FOUND: x' } }) === 'FS_EDIT_NOT_FOUND')
check('成功结果无码', errorCodeOf({ isError: false }) === null)
check('无码兜底', errorCodeOf({ isError: true, error: { message: 'oops' } }) === 'UNKNOWN_ERROR')

// 折叠：首次保留、第二次折叠
const st = {}
const e = err('FS_NOT_FOUND')
check('首次错误保留原文', foldDecision(e, { name: 'smart_read' }, st) === null)
const folded = foldDecision(e, { name: 'smart_read' }, st)
check('第二次错误折叠', typeof folded === 'string' && folded.includes('#2') && folded.includes('FS_NOT_FOUND'))
check('第三次计数递增', foldDecision(e, { name: 'smart_read' }, st).includes('#3'))

// 不同工具/不同错误码独立计数
const st2 = {}
foldDecision(e, { name: 'smart_read' }, st2)
check('不同工具不折叠', foldDecision(e, { name: 'smart_write' }, st2) === null)
check('不同错误码不折叠', foldDecision(err('OTHER'), { name: 'smart_read' }, st2) === null)

// 成功结果永不折叠
check('成功结果不折叠', foldDecision({ isError: false }, { name: 'x' }, st) === null)

// content 契约
const c = foldedContent('折叠')
check('ContentBlock结构', Array.isArray(c) && c[0].type === 'text' && c[0].text === '折叠')

// smart_* 的 Error: 包装（isError=false）也要折叠
const st3 = {}
const wrapped = { isError: false, value: { content: 'Error: 找不到文件：abc.txt', path: 'abc.txt' } }
check('包装错误首次保留', foldDecision(wrapped, { name: 'smart_read' }, st3) === null)
check('包装错误第二次折叠', typeof foldDecision(wrapped, { name: 'smart_read' }, st3) === 'string')
const st4 = {}
check('非白名单工具不折叠包装错误', foldDecision(wrapped, { name: 'random_tool' }, st4) === null)
const okRes = { isError: false, value: { content: 'Error-like but not prefix' } }
check('非Error前缀不折叠', foldDecision(okRes, { name: 'smart_read' }, st4) === null)

// 回归（2026-12-03）：折叠状态必须按 sid 隔离，不能按 agent 对象（WeakMap）
// 实测 bug：dsh 跨会话复用 agent → 新会话第一次错误被折叠成 #4
import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
const foldBlock = src.slice(src.indexOf('contextErrorFoldEnabled !== false'),
                            src.indexOf('tools/post-execute') + 1100)
check('折叠状态用Map不用WeakMap', foldBlock.includes('new Map()') && !foldBlock.includes('new WeakMap()'))
check('折叠状态按sid取', foldBlock.includes('foldStates.get(foldSid)'))
check('折叠状态有容量上限', foldBlock.includes('foldStates.size >= 200'))

console.log(`context_error_fold: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
