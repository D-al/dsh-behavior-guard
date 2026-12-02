// test_context_fact_card.mjs — 确定性事实卡单测（2026-12-02）
import { buildFactCard, factCardSig } from './context_fact_card.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }

const st = {
  initial: '修复 read 守卫的两个 bug',
  lastProduct: 'D:/x/bugfix.md',
  frame: { evidence: ['smart_read', 'pytest'] },
  openCorrections: [{ text: '刚才用了 @local 是错的，应改回相对路径', resolved: false }],
  rejectedItems: ['全局前缀匹配'],
  lastTodos: [{ content: '定位 bug', status: 'completed' }, { content: '写回归测试', status: 'pending' }],
  verificationState: 'READBACK',
  nextSafeAction: '先读 bugfix.md 确认当前内容',
}
const card = buildFactCard(st)
check('无决策时生成 8 段（不编造）', card.sections === 8)
const withDecision = buildFactCard({ ...st, decisions: [{ text: '用相对路径' }] })
check('有决策时生成 9 段', withDecision.sections === 9 && withDecision.text.includes('用相对路径'))
check('含用户原话', card.text.includes('修复 read 守卫的两个 bug'))
check('含文件锚点', card.text.includes('D:/x/bugfix.md'))
check('含未闭环纠错', card.text.includes('@local 是错的'))
check('含已排除', card.text.includes('全局前缀匹配'))
check('含待办状态', card.text.includes('☑') && card.text.includes('☐'))
check('含验证状态', card.text.includes('状态回读通过'))
check('含下一步', card.text.includes('先读 bugfix.md'))
check('不截断', !card.truncated)

const small = buildFactCard(st, { maxChars: 100 })
check('超长截断', small.truncated && small.text.includes('已截断'))

check('空 state 安全', buildFactCard(null).text === '')
check('数组 state 安全', buildFactCard([]).text === '')

// 签名：同 state 稳定，变化则不同
const sig1 = factCardSig(st)
check('签名稳定', sig1 === factCardSig(st))
check('验证状态变化 → 签名变化', sig1 !== factCardSig({ ...st, verificationState: 'INDEPENDENT' }))
check('todo 变化 → 签名变化', sig1 !== factCardSig({ ...st, lastTodos: [] }))

console.log(`context_fact_card: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
