// test_verify_wiring.mjs — 验证状态收口单测（2026-12-02）
import { VS, VE, upgradeVerification } from './verification-state.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }

// TOOL 事件：验证命令 → COMMAND
let r = upgradeVerification(VS.NONE, VE.TOOL, { tool: 'pwsh', args: 'python -m pytest -q' })
check('验证命令 → COMMAND', r.state === VS.COMMAND && r.changed && r.trace.kind === 'verify_command')

// 关键：文件名含 test_ 但不是验证命令 → 不升级（旧的 fullArgs 正则会误判）
r = upgradeVerification(VS.NONE, VE.TOOL, { tool: 'pwsh', args: 'type test_config.py' })
check('非验证命令不升级', r.state === VS.NONE && !r.changed && r.trace === null)

// 专门验证工具
r = upgradeVerification(VS.NONE, VE.TOOL, { tool: 'regression_check', args: '' })
check('验证脚本工具 → COMMAND', r.state === VS.COMMAND)

// 单调性：COMMAND 不能被弱证据降到 NONE
r = upgradeVerification(VS.READBACK, VE.TOOL, { tool: 'pwsh', args: 'pytest' })
check('单调升级：READBACK 不被 COMMAND 覆盖', r.state === VS.READBACK && !r.changed)

// EDIT 事件
r = upgradeVerification(VS.NONE, VE.EDIT, { ok: true, exact: true })
check('edit 成功 → COMMAND', r.state === VS.COMMAND)
r = upgradeVerification(VS.NONE, VE.EDIT, { ok: false, exact: true })
check('edit 失败不升级', r.state === VS.NONE)

// RB / PASS
check('回读成功 → READBACK', upgradeVerification(VS.NONE, VE.RB, { ok: true }).state === VS.READBACK)
check('独立验收 PASS → INDEPENDENT', upgradeVerification(VS.COMMAND, VE.PASS, { pass: true }).state === VS.INDEPENDENT)

// HASH 降级（唯一允许降级）
r = upgradeVerification(VS.INDEPENDENT, VE.HASH, { oldHash: 'aaa', newHash: 'bbb' })
check('产物变化 → 降级 NONE', r.state === VS.NONE && r.trace.kind === 'verification_state_reset')
r = upgradeVerification(VS.INDEPENDENT, VE.HASH, { oldHash: 'aaa', newHash: 'aaa' })
check('hash 未变不降级', r.state === VS.INDEPENDENT)

// TURN 重置
check('新轮重置 → NONE', upgradeVerification(VS.INDEPENDENT, VE.TURN).state === VS.NONE)

console.log(`verify_wiring: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
