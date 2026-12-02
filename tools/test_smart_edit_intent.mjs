// test_smart_edit_intent.mjs — M2 意图结构化：长 old_string 拒绝（2026-12-02）
import { makeSmartEditTool } from './smart_edit_tool.mjs'
import { writeFileSync, readFileSync } from 'node:fs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }
const p = 'D:/tmp/smart_edit_intent.txt'
const tool = makeSmartEditTool({})

// 1) 超长 old_string 被拒绝，并引导用 start_line
writeFileSync(p, 'line1\n' + 'X'.repeat(300) + '\nline3\n')
const long = await tool.execute({ file_path: p, old_string: 'X'.repeat(300), new_string: 'NEW' })
ok(!long.ok && long.locatorKind === 'old_string-too-long', '超长 old_string 应被拒绝')
ok(long.message.includes('start_line'), '拒绝信息应引导用 start_line')

// 2) 短 old_string 仍可用
writeFileSync(p, 'alpha\nbeta\ngamma\n')
const short = await tool.execute({ file_path: p, old_string: 'beta', new_string: 'BETA' })
ok(short.ok && readFileSync(p, 'utf-8').includes('BETA'), '短 old_string 应正常工作')

// 3) start_line 定位不受影响
writeFileSync(p, 'one\ntwo\nthree\n')
const byLine = await tool.execute({ file_path: p, start_line: 2, new_string: 'TWO' })
ok(byLine.ok && readFileSync(p, 'utf-8').includes('TWO'), 'start_line 定位应正常')

// 4) schema description 明确 DAGOUGED
ok(tool.parameters.properties.old_string.description.includes('DISCOURAGED'), 'schema 应标注不推荐')

console.log(`smart_edit_intent: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
