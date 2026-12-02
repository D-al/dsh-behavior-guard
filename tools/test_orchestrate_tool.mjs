// test_orchestrate_tool.mjs — 编排元工具单测（2026-12-02）
import { makeOrchestrateTool } from './orchestrate_tool.mjs'
import { writeFileSync, readFileSync } from 'node:fs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }
const tool = makeOrchestrateTool({ maxSteps: 12 })

// 1) 非法计划
const bad = await tool.execute({ steps: [{ do: 'rm', target: 'x' }] })
ok(!bad.ok && bad.summary.includes('计划无效'), '非白名单动词应拒绝')

// 2) 单步 glob
const g = await tool.execute({ steps: [{ do: 'glob', target: '*.md' }] })
ok(g.ok && g.steps === 1 && g.summary.includes('匹配'), 'glob 单步应成功')

// 3) 两步：read + grep（grep 依赖 read，确定性层自动串行）
writeFileSync('D:/tmp/orch_test.txt', 'alpha smart beta\nsecond line\n')
const rg = await tool.execute({ steps: [
  { do: 'read', target: 'D:/tmp/orch_test.txt' },
  { do: 'grep', target: 'smart', in: 'D:/tmp/orch_test.txt', after: [1] },
] })
ok(rg.ok && rg.steps === 2, 'read+grep 两步应成功')
ok(rg.summary.includes('1.'), '摘要应按步骤编号')

// 4) 写步骤自动排最后（模型不写 after 也正确）
writeFileSync('D:/tmp/orch_src.txt', 'source content\n')
const w = await tool.execute({ steps: [
  { do: 'read', target: 'D:/tmp/orch_src.txt' },
  { do: 'write', target: 'D:/Brain/workspace/bench/orch_test_out.txt', content: 'written by orchestrate' },
] })
ok(w.ok && readFileSync('D:/Brain/workspace/bench/orch_test_out.txt', 'utf-8') === 'written by orchestrate', 'write 应实际执行')

// 5) 摘要不含全文（上下文保护）
ok(w.summary.length < 500, '摘要应短，不含全文')

// 6) 步骤数上限（用更低上限的 tool 实例）
const smallTool = makeOrchestrateTool({ maxSteps: 5 })
const many = Array.from({ length: 8 }, () => ({ do: 'read', target: 'x' }))
const over = await smallTool.execute({ steps: many })
ok(!over.ok && over.summary.includes('超过上限'), '超上限应拒绝')

// 7) $n.count 引用真实结果（模型不猜数字）
writeFileSync('D:/Brain/workspace/bench/orch_ref_src.txt', 'smart one\nsmart two\nother\n')
const ref = await tool.execute({ steps: [
  { do: 'grep', target: 'smart', in: 'orch_ref_src.txt' },
  { do: 'write', target: 'D:/Brain/workspace/bench/orch_ref_out.txt', content: '命中 $1.count 条' },
] })
ok(ref.ok && readFileSync('D:/Brain/workspace/bench/orch_ref_out.txt', 'utf-8') === '命中 2 条', '$1.count 应取真实匹配数')

console.log(`orchestrate_tool: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
