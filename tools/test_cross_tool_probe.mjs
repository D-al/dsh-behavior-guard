// test_cross_tool_probe.mjs — M8 跨工具重复探测单测（2026-12-02）
import { detectCrossToolProbe, targetOf } from './cross_tool_probe.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }
const call = (name, args, status) => ({ kind: 'call', name, args, status })

// 1) 目标提取
ok(targetOf(call('read', { file_path: 'D:/a/b/critbank.json' })) === 'file:critbank.json', '文件路径提取')
ok(targetOf(call('grep', { pattern: 'smart_read' })) === 'term:smart_read', '搜索词提取')
ok(targetOf(call('read', { file_path: '' })) === null, '空目标应返回null')

// 2) 换工具名查同一文件 3 次失败 → 命中
const trail = [
  call('read', { file_path: 'a/critbank.json' }, 'FAIL'),
  call('grep', { pattern: 'critbank.json' }, 'UNPRODUCTIVE'),
  call('smart_read', { file_path: 'critbank.json' }, 'FAIL'),
]
const hit = detectCrossToolProbe(trail)
ok(hit && hit.target === 'file:critbank.json', '跨3工具同目标应命中')
ok(hit && hit.tools.length === 3, '应记录3个工具名')

// 3) 成功的读取不算重复探测
const okTrail = [
  call('read', { file_path: 'a/critbank.json' }, 'OK'),
  call('grep', { pattern: 'critbank.json' }, 'OK'),
  call('smart_read', { file_path: 'critbank.json' }, 'OK'),
]
ok(!detectCrossToolProbe(okTrail), '成功调用不应命中')

// 4) 同一工具重复（D1 职责）不重复命中
const sameTool = [
  call('read', { file_path: 'a/critbank.json' }, 'FAIL'),
  call('read', { file_path: 'a/critbank.json' }, 'FAIL'),
  call('read', { file_path: 'a/critbank.json' }, 'FAIL'),
]
ok(!detectCrossToolProbe(sameTool), '同工具重复交给D1，本模块不重复')

// 5) 不同目标不命中
const diffTarget = [
  call('read', { file_path: 'a/critbank.json' }, 'FAIL'),
  call('grep', { pattern: 'foobar' }, 'FAIL'),
  call('smart_read', { file_path: 'b/other.json' }, 'FAIL'),
]
ok(!detectCrossToolProbe(diffTarget), '不同目标不应命中')

// 6) 低于阈值不命中
ok(!detectCrossToolProbe(trail.slice(0, 2)), '2次调用不应命中')

console.log(`cross_tool_probe: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
