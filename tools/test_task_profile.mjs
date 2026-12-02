// test_task_profile.mjs — 任务画像（唯一真相源）单测（2026-12-02 修正）
// 旧版测的是漂移的副本：断言 artifact.needsTodo=true，但生产实现
// 早已改成 needsTodo = complexity==='complex'（简单写任务不触发 todo 闹钟）。
// 现在改为直接测生产用的同一份代码。
import { taskProfile, taskComplexity } from './task_profile.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) { pass++; console.log(`PASS  ${label}`) } else { fail++; console.error(`FAIL  ${label}`) } }

const readOnly = taskProfile({ writeCalls: 0, lastProduct: '' })
check('纯只读任务 → 不需 todo/验证/深检/交付闸门',
  !readOnly.needsTodo && !readOnly.needsVerify && !readOnly.needsDeepReview && !readOnly.needsTreeCheck)

const artifact = taskProfile({ writeCalls: 1, lastProduct: 'D:/x/file.md' })
check('有产物任务 → 需验证/深检', artifact.needsVerify && artifact.needsDeepReview && artifact.needsTreeCheck)
check('简单写产物任务 → 不触发 todo 闹钟（12-01 修复，旧单测测反了）',
  artifact.kind === 'artifact' && artifact.needsTodo === false && artifact.complexity === 'simple')

const complexArtifact = taskProfile({ writeCalls: 1, lastProduct: 'D:/x/file.md', initial: '分别分析 A、B、C 三项并对比' })
check('复杂任务 → 触发 todo 闹钟', complexArtifact.complexity === 'complex' && complexArtifact.needsTodo)

const shellWrite = taskProfile({ writeCalls: 0, shellWriteCount: 2, lastProduct: '' })
check('shell 写也算写调用（权威版含 shellWriteCount，旧副本缺）', shellWrite.kind === 'mutating' && shellWrite.needsVerify)

const mutating = taskProfile({ writeCalls: 2, lastProduct: '' })
check('有写调用无产物 → 仍需验证（fail-closed）', mutating.needsVerify && mutating.kind === 'mutating')

const empty = taskProfile(null)
check('空 state → fail-closed', empty.kind === 'unknown' && empty.needsTodo && empty.needsVerify)

const array = taskProfile([])
check('数组 state → fail-closed（独立模块旧版缺此检查）', array.kind === 'unknown')

check('复杂度判定：短句 simple', taskComplexity({ initial: '读一下这个文件' }) === 'simple')
check('复杂度判定：长句 complex', taskComplexity({ initial: 'x'.repeat(101) }) === 'complex')

console.log(`\n${pass}/${pass + fail} pass`)
process.exit(fail ? 1 : 0)
