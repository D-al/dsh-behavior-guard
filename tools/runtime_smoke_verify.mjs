// runtime_smoke_verify.mjs — 运行版收口函数冒烟（2026-12-02）
import { VS, VE, upgradeVerification } from './verification-state.mjs'
import { validateAskStructure } from './ask_structure_guard.mjs'

const r1 = upgradeVerification(VS.NONE, VE.TOOL, { tool: 'pwsh', args: 'python -m pytest -q' })
const r2 = upgradeVerification(VS.NONE, VE.TOOL, { tool: 'pwsh', args: 'cat test_foo.py' })
const r3 = upgradeVerification(r1.state, VE.PASS, { pass: true })
const r4 = upgradeVerification(r3.state, VE.HASH, { oldHash: 'a', newHash: 'b' })
console.log('命令→', r1.state, '| 假验证→', r2.state, '| 独立验收→', r3.state, '| 产物变→', r4.state)
console.log('trace:', [r1.trace?.kind, r2.trace?.kind, r3.trace?.kind, r4.trace?.kind].join(','))
console.log('ask自由文本:', validateAskStructure({ name: 'ask_user_question', arguments: { questions: [{ id: '1', question: '请提供 PAT' }] } }) === null ? '放行OK' : 'FAIL')
console.log('ask重复label:', validateAskStructure({ name: 'ask_user_question', arguments: { questions: [{ id: '1', question: 'q', options: [{ label: 'A' }, { label: 'A' }] }] } }) ? '拒绝OK' : 'FAIL')
