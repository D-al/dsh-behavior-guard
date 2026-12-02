// test_orchestration_plan.mjs — 编排意图解析与调度单测（2026-12-02）
import { parsePlan, schedule, stepArgs } from './orchestration_plan.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }

// 1) 极简 JSON 意图解析
const p1 = parsePlan('{"steps":[{"do":"read","target":"critbank.json"},{"do":"grep","target":"smart","in":"critbank.json","after":1}]}')
ok(p1.ok && p1.steps.length === 2, '基本计划应解析')
ok(p1.steps[0].tool === 'smart_read' && p1.steps[1].tool === 'smart_grep', '动词应映射工具')

// 2) 容忍 markdown fence（模型常见行为）
const p2 = parsePlan('```json\n{"steps":[{"do":"glob","target":"*.json"}]}\n```')
ok(p2.ok, 'markdown fence 应被剥离')

// 3) 工具名前缀归一（模型写 smart_read 也认）
const p3 = parsePlan('{"steps":[{"do":"smart_read","target":"x.md"}]}')
ok(p3.ok && p3.steps[0].verb === 'read', 'smart_ 前缀应归一')

// 4) 非法动词/缺 target/步骤数越界 → 拒绝
ok(!parsePlan('{"steps":[{"do":"rm","target":"x"}]}').ok, '非白名单动词应拒绝')
ok(!parsePlan('{"steps":[{"do":"read"}]}').ok, '缺 target 应拒绝')
ok(!parsePlan('{"steps":[]}').ok, '空步骤应拒绝')

// 5) 拓扑调度：无依赖的只读并行
const s1 = schedule(parsePlan('{"steps":[{"do":"read","target":"a"},{"do":"glob","target":"*.json"}]}').steps)
ok(s1.ok && s1.batches.length === 1 && s1.batches[0].length === 2, '无依赖只读应同批并行')

// 6) 写操作独占批次
const s2 = schedule(parsePlan('{"steps":[{"do":"read","target":"a"},{"do":"write","target":"b.md","content":"x"}]}').steps)
ok(s2.ok && s2.batches.length === 2, '写操作应单独一批')
ok(s2.batches[0][0].reads && !s2.batches[1][0].reads, '读批在前写批在后')

// 7) 依赖顺序
const s3 = schedule(parsePlan('{"steps":[{"do":"read","target":"a"},{"do":"grep","target":"x","after":1}]}').steps)
ok(s3.ok && s3.batches.length === 2 && s3.batches[1][0].verb === 'grep', '依赖应在第二批')

// 8) 循环依赖检测（模型给 after 指向未来步骤应被忽略→不构成环）
const s4 = schedule(parsePlan('{"steps":[{"do":"read","target":"a","after":2},{"do":"glob","target":"*"}]}').steps)
ok(s4.ok, '未来步骤引用应被忽略而非成环')

// 9) 参数映射
const st = parsePlan('{"steps":[{"do":"grep","target":"smart","in":"critbank.json"},{"do":"write","target":"r.md","content":"摘要"}]}').steps
ok(stepArgs(st[0]).pattern === 'smart' && stepArgs(st[0]).path === 'critbank.json', 'grep 参数映射')
ok(stepArgs(st[1]).content === '摘要', 'write 参数映射')

console.log(`orchestration_plan: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
