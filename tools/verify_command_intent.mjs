/**
 * verify_command_intent.mjs — 验证命令的确定性判定（2026-12-02）
 *
 * 问题：原 index.mjs 用 `/(verify_agent|pytest|test_|回归|编译)/i.test(fullArgs)`
 * 判定"跑过验证命令"。fullArgs 包含整个命令字符串——脚本内容里出现 test_ 文件名、
 * 注释里出现"编译"都会被误判为验证证据（与 verify-on-stop 扫文件名同类坑）。
 *
 * 方案：只解析**执行动词 + 尾部参数**，不扫 body/脚本内容：
 *   - 明确验证命令：pytest / python -m pytest / npm test / node --check /
 *     python -m py_compile / pytest 路径 / verify_agent.py 等
 *   - 明确排除：heredoc/内联脚本的内容（只看第一行命令）
 *   - 确定性：同一个命令字符串，永远同一个判定（可单测）
 *
 * 边界：只判定"这是不是验证命令"（确定性），不判定"验证是否通过"（语义+运行时）。
 */
const VERIFY_CMD_RE = /^\s*(?:python(?:3)?\s+-m\s+)?(?:pytest|unittest)|^\s*npm\s+(?:run\s+)?test|^\s*node\s+--check\b|^\s*python(?:3)?\s+-m\s+py_compile\b|^\s*verify_agent(?:\.py)?\b|^\s*pnpm\s+test\b|^\s*yarn\s+test\b/i

/** 从命令串提取第一条命令（跳过 heredoc / 多行脚本内容） */
export function firstCommandLine(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  // 多行：只取第一行（heredoc 后续是脚本内容，不是命令动词）
  const first = s.split(/\r?\n/)[0].trim()
  // 去掉常见包装（powershell -c "..." / bash -c '...'）取内层
  const wrapped = first.match(/^(?:pwsh|powershell|bash|sh)\s+-[cC]\s+["']?(.+?)["']?$/i)
  return (wrapped ? wrapped[1] : first).trim()
}

/** 确定性判定：命令串是否是验证动作（不扫脚本内容） */
export function isVerificationCommand(raw) {
  const cmd = firstCommandLine(raw)
  if (!cmd) return false
  return VERIFY_CMD_RE.test(cmd)
}

/** 返回证据等级（与 verification-state 的 VS 对齐用） */
export function verificationEvidenceOf(raw, toolName = '') {
  const isCmdTool = /^(pwsh|shell|bash|exec|cmd)$/i.test(String(toolName || ''))
  if (isCmdTool && isVerificationCommand(raw)) return 'COMMAND'
  if (/^verify_agent/i.test(String(toolName || ''))) return 'COMMAND'
  return null
}
