/**
 * context_error_fold.mjs — 错误上下文折叠（2026-12-02）
 *
 * 问题：本机真实 trace 有 297 次 tool_failure + 194 次 heal 注入。
 * 重复的失败轨迹原样留在上下文里，导致：
 *   1. 注意力预算被旧错误吃掉（"Lost in the Middle"）
 *   2. 模型看到大量失败后倾向于放弃/改错方向（self-correction 陷阱）
 *
 * 方案（SWE-agent ACI 手法）：**只保留首次完整错误**；同一 (tool, code) 的第 2 次起
 * 折叠成一行锚点（含错误位置/原因，不删线索）。完全确定性、零模型调用。
 *
 * 边界（调研确认）：
 *   ✅ 外包：重复错误的结果正文折叠、成功结果的超长正文裁剪
 *   ❌ 不外包：哪些错误线索该保留（语义）、何时停止纠错（外部验证决定）
 *
 * 时机：tools/post-execute（结果首次物化前），**绝不改历史消息**（KV cache 后缀税）。
 */

/** 从工具结果里提取结构化错误码（只认字段，不扫正文——219 误报教训） */
export function errorCodeOf(result) {
  if (!result || result.isError !== true) return null
  const code = result.error?.code ?? result.error?.info?.code
  if (code) return String(code)
  // dsh 常见：error.message 形如 "FS_EDIT_NOT_FOUND: ..."
  const msg = String(result.error?.message || '')
  const m = msg.match(/^\s*([A-Z][A-Z0-9_]{2,})\s*[:：]/)
  return m ? m[1] : 'UNKNOWN_ERROR'
}

/** 识别"语义错误但结构上 isError=false"的结果（smart_* 工具的 Error: 包装）
 *  严格限定：content 必须以 "Error: " 开头，且工具在白名单内——不做语义扫描。 */
const WRAPPED_ERROR_TOOLS = new Set(['smart_read', 'smart_write', 'smart_edit', 'smart_glob', 'smart_grep'])
function wrappedErrorOf(result, tool) {
  if (result?.isError === true || !WRAPPED_ERROR_TOOLS.has(String(tool || ''))) return null
  const txt = String(result?.value?.content ?? result?.content ?? '')
  if (!txt.startsWith('Error: ')) return null
  // 取错误首句作为稳定 key（去掉路径细节导致的 key 漂移）
  const head = txt.slice(7).split(/[：:\n]/)[0].trim().slice(0, 40)
  return head || 'WRAPPED_ERROR'
}

/** 折叠决策：返回 null=保留原文；返回字符串=替换 content */
export function foldDecision(result, exec, state = {}) {
  if (!result) return null
  const tool = String(exec?.name || '')
  const wrapped = wrappedErrorOf(result, tool)
  if (result.isError !== true && !wrapped) return null
  const code = errorCodeOf(result) || wrapped || 'UNKNOWN_ERROR'
  const key = `${tool}:${code}`
  const seen = state.seenErrors instanceof Map ? state.seenErrors : new Map()
  const count = (seen.get(key) || 0) + 1
  seen.set(key, count)
  if (state.seenErrors !== seen) state.seenErrors = seen
  if (count === 1) return null   // 首次：完整保留（保留纠错线索）
  // 第 2 次起：折叠成一行锚点——保留错误身份，去掉冗长重复正文
  return `[重复错误 #${count}] ${key}（首次完整错误已保留在本会话上文；请换方案而非重试同样操作）`
}

/** content 替换为单行文本块（符合 dsh ContentBlock[] 契约） */
export function foldedContent(text) {
  return [{ type: 'text', text }]
}
