// 工具结果真值校验（2026-11-29）
// 依据：4路调研共识 P0-2 —— Anthropic PostToolUse / OpenAI ToolOutputGuardrail
// 检测"模型声称失败但真实 tool_result 成功"（tool-result confabulation）
// 铁律：只认结构化 isError/code 回执，绝不扫正文当真值（项目 2026-11-18 踩坑）

const DEFAULT_CFG = {
  enabled: true,
  injectOnConflict: true,
  maxInjectPerSession: 3,
  maxChars: 420,
}

// 模型声称失败的表述（只用于检测"声称"，不用于判断工具真实状态）
const FAIL_CLAIM = /(报错|失败|错误|栈溢出|stack\s*overflow|exception|无法读取|读不了|执行失败|not\s*found)/i
const SUCCESS_CLAIM = /(成功|已完成|已写入|已修改|已经改好|生效了)/i

export class TruthChecker {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks
    this.injected = new Map()   // sid -> count
  }

  _trace(rec) { try { this.hooks.trace?.(rec) } catch { /* ignore */ } }

  // 真实状态：只用结构化字段，不读正文措辞（正文是模型可见文本，不是事实源）
  realStatus(result) {
    if (!result) return 'unknown'
    if (result.ok === true || result.isError === false || result.success === true) return 'success'
    if (result.ok === false || result.isError === true || result.success === false) return 'fail'
    if (result.code !== undefined) return Number(result.code) === 0 ? 'success' : 'fail'
    return 'unknown'
  }

  // 检测矛盾：模型叙述的成败 vs 真实回执
  // narrative: 模型的正文文本；result: 结构化 tool_result
  check(sid, narrative, result, tool = '', step = 0) {
    if (!this.cfg.enabled) return { conflict: false }
    const real = this.realStatus(result)
    if (real === 'unknown') return { conflict: false, real }
    const text = String(narrative || '')
    if (!text) return { conflict: false, real }

    let claim = null
    if (FAIL_CLAIM.test(text) && !SUCCESS_CLAIM.test(text)) claim = 'fail'
    else if (SUCCESS_CLAIM.test(text) && !FAIL_CLAIM.test(text)) claim = 'success'

    // 只有明确矛盾才告警：真实成功却声称失败（本批观察到的现象）或反向
    const conflict = (claim === 'fail' && real === 'success') || (claim === 'success' && real === 'fail')
    if (!conflict) return { conflict: false, real, claim }

    const key = String(sid || '')
    const n = this.injected.get(key) || 0
    const underLimit = n < this.cfg.maxInjectPerSession
    if (underLimit) this.injected.set(key, n + 1)
    this._trace({ kind: 'truth_conflict', sid: String(sid).slice(0, 8), tool,
      claim, real, step, injected: underLimit })

    if (!this.cfg.injectOnConflict || !underLimit) {
      return { conflict: true, real, claim, injected: false, message: '' }
    }
    // 校正消息：给真值证据，让模型以事实为准（Anthropic "give evidence" 原则）
    const evidence = result?.evidence || result?.summary || ''
    const msg = '[harness 事实校正] 你在描述中说工具' + (claim === 'fail' ? '失败' : '成功')
      + '，但工具回执显示' + (real === 'success' ? '成功' : '失败')
      + (evidence ? '（' + String(evidence).slice(0, 120) + '）' : '')
      + '。请以工具回执为准，不要凭记忆或推测断言操作结果。'
    return { conflict: true, real, claim, injected: true, message: msg.slice(0, this.cfg.maxChars) }
  }

  reset(sid) { this.injected.delete(String(sid || '')) }

  stats() {
    let total = 0
    for (const n of this.injected.values()) total += n
    return { sessions: this.injected.size, injections: total }
  }
}

export function makeTruthChecker(cfg, hooks) { return new TruthChecker(cfg, hooks) }
