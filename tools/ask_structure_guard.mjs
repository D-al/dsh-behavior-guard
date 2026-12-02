/**
 * ask_structure_guard.mjs — ask_user_question 的确定性结构校验（2026-12-02）
 *
 * 边界（调研确认）：
 *   语义核心留给模型：该不该问、问题措辞、选项文案、推荐哪个。
 *   确定性外包：有 options 时 label 非空/去重/数量≤4；multi_select 需 options。
 *
 * 反模式警告（本机实测）：
 *   - options 必填是**错误外包**——18 次调用中 10 次是合法自由文本提问（"请提供 PAT/路径"）
 *   - 18 次调用 0 次结构错误，27.8% 错误全是 interrupted/aborted（用户行为，非结构）
 *   - gateway 已校验空 questions 与 intent-label 一致性，不重复
 *
 * 用法：ctx.tools.guard(validateAskStructure)（全局 guard，不影响工具面）
 */
export function validateAskStructure(exec) {
  if (exec?.name !== 'ask_user_question') return null
  const qs = exec.arguments?.questions
  if (!Array.isArray(qs) || qs.length === 0) return 'questions must be a non-empty array'

  for (const q of qs) {
    if (!q || typeof q !== 'object') return 'each question must be an object'
    const id = String(q.id || '?')
    if (!String(q.question || '').trim()) return `question ${id} has empty text`
    // 关键：options 可选——自由文本提问合法，不强制
    if (q.options === undefined) continue
    if (!Array.isArray(q.options)) return `options must be an array for question ${id}`
    if (q.options.length > 4) return `options must have at most 4 entries for question ${id}`
    const labels = q.options.map((o) => String(o?.label ?? '').trim())
    if (labels.some((l) => !l)) return `empty option label in question ${id}`
    if (new Set(labels).size !== labels.length) return `duplicate option labels in question ${id}`
    // 只做硬结构，不碰顺序/推荐位/文案
    if (q.multi_select === true && q.options.length === 0) {
      return `multi_select requires options for question ${id}`
    }
  }
  return null
}
