// test_ask_structure_guard.mjs — ask 结构校验单测（2026-12-02）
import { validateAskStructure } from './ask_structure_guard.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }
const exec = (questions) => ({ name: 'ask_user_question', arguments: { questions } })

// 合法：自由文本提问（10/18 真实调用是这种，绝不能强制 options）
check('自由文本提问合法', validateAskStructure(exec([{ id: '1', question: '请提供 PAT' }])) === null)

// 合法：带 options
check('带 options 合法', validateAskStructure(exec([{
  id: '1', question: '选哪个？', options: [{ label: 'A' }, { label: 'B', description: '推荐' }],
}])) === null)

// 硬结构拒绝
check('空 questions 拒绝', !!validateAskStructure(exec([])))
check('非数组拒绝', !!validateAskStructure(exec(null)))
check('缺 question 文本拒绝', !!validateAskStructure(exec([{ id: '1', question: '  ' }])))
check('options 非数组拒绝', !!validateAskStructure(exec([{ id: '1', question: 'q', options: 'A' }])))
check('超 4 个 options 拒绝', !!validateAskStructure(exec([{
  id: '1', question: 'q', options: [1, 2, 3, 4, 5].map((i) => ({ label: String(i) })),
}])))
check('空 label 拒绝', !!validateAskStructure(exec([{ id: '1', question: 'q', options: [{ label: '' }] }])))
check('重复 label 拒绝', !!validateAskStructure(exec([{
  id: '1', question: 'q', options: [{ label: 'A' }, { label: 'A' }],
}])))
check('multi_select 无 options 拒绝', !!validateAskStructure(exec([{
  id: '1', question: 'q', options: [], multi_select: true,
}])))

// 不碰其他工具
check('其他工具不校验', validateAskStructure({ name: 'smart_read', arguments: {} }) === null)

console.log(`ask_structure_guard: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
