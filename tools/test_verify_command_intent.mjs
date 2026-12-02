// test_verify_command_intent.mjs — 验证命令确定性判定单测（2026-12-02）
import { isVerificationCommand, firstCommandLine, verificationEvidenceOf } from './verify_command_intent.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }

// 真正的验证命令 → 应判为 COMMAND
for (const cmd of [
  'python -m pytest tests/', 'pytest -q', 'npm test', 'node --check index.mjs',
  'python -m py_compile tools/x.py', 'python3 -m unittest discover',
  'verify_agent.py --target x', 'pnpm test', 'yarn test',
]) check('验证命令应命中: ' + cmd, isVerificationCommand(cmd))

// 只是提到了 test_/编译 字样，不是验证动作 → 不应命中（原正则会误判）
for (const cmd of [
  'type test_config.py > out.txt', 'Get-Content test_foo.py',
  'python -c "print(1)"  # 编译完成', 'dir *.py', 'echo pytest',
]) check('非验证动作不应命中: ' + cmd, !isVerificationCommand(cmd))

// 内联脚本内容含 pytest 字样 → 只看第一行命令，不扫内容
const heredoc = 'python -c "x=1"\n# pytest 编译 test_foo\nprint(x)'
check('多行脚本只看第一行', !isVerificationCommand(heredoc))

// 包装命令
check('包装命令取内层', isVerificationCommand('pwsh -c "npm test"'))
check('firstCommandLine 去包装', firstCommandLine('pwsh -c "npm test"') === 'npm test')

// 证据等级
check('命令工具+验证命令 = COMMAND', verificationEvidenceOf('pytest -q', 'pwsh') === 'COMMAND')
check('读工具不算验证', verificationEvidenceOf('pytest -q', 'smart_read') === null)
check('空命令 = null', verificationEvidenceOf('', 'pwsh') === null)

console.log(`verify_command_intent: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
