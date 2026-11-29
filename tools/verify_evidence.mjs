// 验证证据绑定 / FAKE_VERIFY 检测（2026-11-29）
// 依据：Anthropic 官方 "give evidence" 原则——结论必须附带可核对的证据（命令退出码 / 测试数字 / 读回哈希）；
//       BouncerBench 实测模型不会主动 abstain（不会自己承认"我没验证"），
//       所以不能依赖模型自述，必须在 harness 层用结构化硬证据判定验证宣称的真伪。
// 铁律：只认三类硬证据标志；"应该没问题/看起来正确/我确认了"这类无证据宣称一律不算，
//       也不扫结果正文当真值（延续 truth_check.mjs / tool_failure_healer.mjs 的约定）。

const DEFAULT_CFG = {
  enabled: true,
  maxInjectPerSession: 2,   // 每会话最多注入 2 次校正，防提示风暴
  requireEvidence: true,    // 关闭后不再把"无证据的验证宣称"判为 fake
  maxChars: 420,
}

// ① 命令 + 明确退出码。英文用 \b 起头；中文不能放在 \b 后（中文非 \w，边界判定会失败），故拆开。
const RE_EXIT_EN = /\b(?:exit(?:\s*(?:code|status))?|return\s*code)\s*[:=]?\s*(\d+)\b/i
const RE_EXIT_ZH = /(?:退出码|返回码|返回状态)\s*[:=]?\s*(\d+)/

// ② 测试结果数字：5 passed / N/N tests / PASS x/y / 5 tests passed
//    (?:\d+|n) 与 (?:\d+|[xy]) 同时接受占位写法，便于匹配 "N/N tests" / "PASS x/y" 这类模板表述。
const RE_TEST_RESULTS = [
  /\b\d+\s+passed\b/i,
  /\b(?:\d+|n)\s*\/\s*(?:\d+|n)\s+tests?\b/i,
  /\bPASS(?:ED)?\s*[:=]?\s*(?:\d+|[xy])\s*\/\s*(?:\d+|[xy])\b/i,
  /\b\d+\s+tests?\s+passed\b/i,
]

// 模型的"验证宣称"——只用于识别是否需要证据，不用于判断证据是否成立。
const RE_VERIFY_CLAIM = /(已验证|已经验证|验证通过|验证完成|测试通过|测试已通过|已测试|跑通|跑过测试|确认(?:了|生效|无误|通过|完成)|verified|tests?\s+pass(?:ed)?|passed\s+all|all\s+tests|i\s+(?:have\s+)?(?:verified|tested))/i

// 读回一致性陈述（需配合 context.readback 的结构化确认，不单凭措辞）
const RE_READBACK_STMT = /(?:读回|回读|readback)[^\n]{0,40}?(?:一致|匹配|符合预期|与预期|match(?:es|ed)?|consistent|as\s+expected)|(?:一致|匹配|符合预期)[^\n]{0,20}?(?:读回|回读|readback)|(?:hash|哈希)[^\n]{0,12}?(?:一致|匹配)/i

export class VerifyEvidence {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks            // { trace? }
    this.injected = new Map()     // sid -> 实际注入次数
  }

  _trace(rec) { try { if (rec && !rec.ts) rec.ts = new Date().toISOString(); this.hooks.trace?.(rec) } catch { /* ignore */ } }

  // ③ 读回证据：context.readback 必须结构化确认一致，且叙述中有明确陈述。
  _readbackEvidence(text, context) {
    const rb = context?.readback
    if (!rb) return null
    let structuredOk = false
    if (typeof rb === 'object') {
      structuredOk = rb.matched === true || rb.ok === true || rb.hashMatch === true
        || (typeof rb.hash === 'string' && typeof rb.expectedHash === 'string' && rb.hash === rb.expectedHash)
        || (typeof rb.content === 'string' && typeof rb.expected === 'string' && rb.content === rb.expected)
    }
    if (!structuredOk) return null
    const m = text.match(RE_READBACK_STMT)
    if (!m) return null
    return { verified: true, evidence: m[0], kind: 'readback' }
  }

  /** 检测叙述是否绑定了硬验证证据。
   *  @param {string} text 模型叙述
   *  @param {{readback?:object}} context 结构化补充（读回结果）
   *  @returns {{verified:boolean, evidence:string, kind:string}}
   *           kind ∈ 'exit_code' | 'test_result' | 'readback' | ''
   */
  hasHardEvidence(text, context = {}) {
    const t = String(text ?? '')
    if (!t) return { verified: false, evidence: '', kind: '' }

    // ① 命令 + 退出码
    for (const re of [RE_EXIT_EN, RE_EXIT_ZH]) {
      const m = t.match(re)
      if (m) return { verified: true, evidence: m[0], kind: 'exit_code' }
    }
    // ② 测试数字
    for (const re of RE_TEST_RESULTS) {
      const m = t.match(re)
      if (m) return { verified: true, evidence: m[0], kind: 'test_result' }
    }
    // ③ 读回一致
    const rb = this._readbackEvidence(t, context)
    if (rb) return rb

    return { verified: false, evidence: '', kind: '' }
  }

  /** 验证宣称校验：有宣称但无硬证据 → fake=true。
   *  @param {string} sid 会话 id
   *  @param {string} narrative 模型叙述
   *  @param {object|null} readback 结构化读回结果
   *  @param {number} step 当前步数（trace 用）
   *  @returns {{fake:true, reason:string, message:string}|{fake:false}}
   */
  checkClaim(sid, narrative, readback = null, step = 0) {
    if (!this.cfg.enabled) return { fake: false }
    const text = String(narrative ?? '')
    if (!text) return { fake: false }

    const claim = text.match(RE_VERIFY_CLAIM)
    if (!claim) return { fake: false }           // 无验证宣称，不误报
    if (!this.cfg.requireEvidence) return { fake: false }

    const ev = this.hasHardEvidence(text, { readback })
    if (ev.verified) {
      this._trace({ kind: 'verify_evidence_ok', sid: String(sid).slice(0, 8), step,
        evidenceKind: ev.kind, evidence: ev.evidence.slice(0, 80) })
      return { fake: false }
    }

    // 无硬证据：每会话注入上限，防提示风暴（同 truth_check.mjs 的做法）
    const key = String(sid || '')
    const n = this.injected.get(key) || 0
    const underLimit = n < this.cfg.maxInjectPerSession
    if (underLimit) this.injected.set(key, n + 1)
    this._trace({ kind: 'fake_verify', sid: String(sid).slice(0, 8), step,
      claim: claim[0], injected: underLimit })

    const reason = '验证宣称「' + claim[0] + '」没有绑定可核对的硬证据（命令退出码 / 测试数字 / 读回哈希）'
    // Anthropic "give evidence"：给出具体要求，让模型补证据，而不是空泛地说"要诚实"。
    const message = underLimit
      ? ('[harness 验证证据] 你在叙述中声称「' + claim[0] + '」，但没有附上可核对的证据。'
        + '请给出具体证据：执行命令及其退出码（如 exit 0）、测试通过数字（如 5 passed / 5/5 tests），'
        + '或读回内容与预期一致的哈希/内容；在此之前不要把该步骤当作已验证。').slice(0, this.cfg.maxChars)
      : ''
    return { fake: true, reason, message }
  }

  reset(sid) {
    if (sid === undefined || sid === null || sid === '*') this.injected.clear()
    else this.injected.delete(String(sid))
  }

  stats() {
    let injections = 0
    for (const n of this.injected.values()) injections += n
    return { sessions: this.injected.size, injections }
  }
}

export function makeVerifyEvidence(cfg, hooks) { return new VerifyEvidence(cfg, hooks) }

// UNKNOWN 码兜底：零 LLM、纯结构化策略，不扫结果正文当真值。
// 用户取消/中断类不注入（避免提示风暴，与 tool_failure_healer.healHint 保持一致）；
// 已有专用提示的错误码也不抢，交回原 healer 处理。
const NO_HINT_CODES = new Set([
  'ABORTED', 'ASK_CANCELLED', 'CANCELLED', 'USER_CANCELLED',
  'JOB_CONTROLLER_UNAVAILABLE', 'WEB_BLOCKED_URL',
])
const HEALED_CODES = new Set([
  'FS_STALE_VERSION', 'FS_EDIT_NOT_FOUND', 'FS_NOT_FOUND',
  'SUBPROCESS_SPAWN_NOT_FOUND', 'SEARCH_FAILED',
])

export function unknownCodeHint(code, tool = '?', ctx = {}) {
  const c = String(code || 'UNKNOWN').toUpperCase()
  if (NO_HINT_CODES.has(c) || /CANCEL|ABORT|INTERRUPT/i.test(c)) return null
  if (HEALED_CODES.has(c)) return null

  let s = '[harness 工具自愈·兜底] ' + String(tool || '?') + ' 返回未知错误（' + c + '）。'
    + '按顺序处理：①先读该工具文档/参数说明，确认参数名与类型；'
    + '②用最小参数重试一次（不要原样重复失败调用）；'
    + '③仍失败则换用等价的只读工具（如 read/glob）独立确认状态。'
    + '不要凭记忆或结果正文猜测原因。'
  if (ctx && typeof ctx === 'object' && ctx.readOnlyTool) {
    s += '\n可优先尝试的只读工具：' + String(ctx.readOnlyTool).slice(0, 80)
  }
  return s
}
