// 目标等价判定 + 双预算门控（2026-11-29）
//
// 论文依据：ToolScan 的 RAC（Repeated Action Cycle）与 temporal assertion 违规——
// 同一目标在短时间内以不同工具（read → pwsh → glob）或不同参数反复访问，
// 虽然每次“调用指纹”不同，但“动作语义”相同，违反“每次工具调用应推进状态”的时间断言。
// 现有 tool_breaker 只按“工具名+归一化参数”做指纹，且只对确定性失败累加，
// 于是：①目标等价的跨工具 detour 绕开断路器；②空结果/超时被归为 semantic 不累加而漏掉回圈。
//
// 本模块在 harness 层确定性执行：把不同工具归一到同一 targetKey，
// 对 deterministic / unproductive 两类无进展结果分别计预算。零 LLM、零 I/O。
// 失败静默（try/catch）由调用方负责；本模块内部只做确定性的纯逻辑。

const DEFAULT_CFG = {
  enabled: true,
  deterministicBudget: 3,   // 确定性失败预算（外部 breaker 判定后传入）
  unproductiveBudget: 3,    // 非生产性结果预算（空命中/超时/无信息）
  distinctToolsPenalty: true, // 同一目标换工具 = 额外一次尝试（detour 也算回圈）
}

// 路径类参数键（按优先级）。glob 的 pattern、pwsh 的 command 也在候选内，
// 保证“换工具访问同一目标”落到同一个 key。
const PATH_KEYS = ['file_path', 'filePath', 'filepath', 'path', 'target', 'filename', 'file', 'pattern']
const COMMAND_KEYS = ['command', 'cmd', 'script', 'query']
const CLASSES = ['deterministic', 'unproductive']

// 路径归一化：反斜杠→正斜杠、去重复分隔符、整串小写（沿用 tool_breaker 的思路，含盘符）。
// 注意：只规范化“目标路径”，不纳入工具名/sid，故不同工具访问同一路径得到相同 key。
function normalizePath(v) {
  if (typeof v !== 'string') return ''
  let s = v.trim()
  if (!s) return ''
  s = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  // 去尾部斜杠（保留根路径的单个 '/')
  if (s.length > 3 && s.endsWith('/')) s = s.replace(/\/+$/, '')
  return s.toLowerCase()
}

// 从命令串里抽取路径 token：这是“参数解析（执行动作）”，不是正文内容扫描。
// 只匹配带分隔符的路径，或带扩展名的裸文件名。
function extractPathsFromCommand(cmd) {
  if (typeof cmd !== 'string') return []
  const out = []
  const withSep = /(?:[A-Za-z]:)?[\\/](?:[^\\/:*?"<>|\s]+[\\/])*[^\\/:*?"<>|\s]+/g
  let m
  while ((m = withSep.exec(cmd)) !== null) out.push(m[0])
  if (out.length === 0) {
    const bare = /(?:^|[\s'"=])([\w.-]+\.[A-Za-z0-9]{1,8})(?=$|[\s'"`;|&)])/g
    while ((m = bare.exec(cmd)) !== null) out.push(m[1])
  }
  return out
}

/**
 * UNPRODUCTIVE 判定：只认结构化字段与明确文本标志，不泛泛扫正文（项目铁律）。
 * 依据：执行器的 meta.paths 空数组、显式 timedOut 标志、固定文本标志。
 */
export function isUnproductive(result, tool = '') {
  if (!result || typeof result !== 'object') return false
  // 1) 显式结构字段
  if (result.timedOut === true || result.timeout === true) return true
  if (result.meta?.timedOut === true) return true
  if (result.status === 'UNPRODUCTIVE' || result.outcome === 'UNPRODUCTIVE') return true
  if (result.unproductive === true) return true
  // 2) glob 的显式结果数组：meta.paths（或等价的 paths）为空 → 无命中
  const paths = result.meta?.paths ?? result.paths
  if (Array.isArray(paths) && paths.length === 0) return true
  // grep 的显式命中计数为 0
  if (result.matches === 0 && (tool === 'grep' || tool === 'search')) return true
  // 3) glob 返回空字符串内容：显式“无结果”标志（仅限 glob，不推广到正文）
  if (tool === 'glob' && typeof result.content === 'string' && result.content.trim() === '') return true
  // 4) 明确文本标志：只在结构化文本字段的前 120 字符内匹配固定标志。
  //    不读正文全文，避免把“内容里提到了 no files”误判为动作失败。
  for (const k of ['content', 'message', 'error', 'reason', 'detail']) {
    const v = result[k]
    if (typeof v !== 'string') continue
    const head = v.slice(0, 120)
    if (head.includes('"timedOut":true') || head.includes("'timedOut': True")) return true
    if (/no\s+(files|results|matches)\b/i.test(head)) return true
  }
  return false
}

// 把外部传入的 outcome 解析成 { cls, tool }。
// deterministic 由外部 breaker 判定后显式传入；unproductive 可由 isUnproductive 从结构化结果推出。
function resolveOutcome(outcome) {
  if (typeof outcome === 'string') {
    return { cls: CLASSES.includes(outcome) ? outcome : null, tool: '' }
  }
  if (!outcome || typeof outcome !== 'object') return { cls: null, tool: '' }
  const tool = String(outcome.tool ?? outcome.name ?? outcome.toolName ?? '')
  const declared = outcome.class ?? outcome.errorClass ?? outcome.outcome
  if (CLASSES.includes(declared)) return { cls: declared, tool }
  if (outcome.deterministic === true) return { cls: 'deterministic', tool }
  if (outcome.unproductive === true) return { cls: 'unproductive', tool }
  // 传入的是原始结果对象（或 { result } 包装）：只按结构化标志判 unproductive
  const res = outcome.result ?? outcome.value ?? outcome
  if (isUnproductive(res, tool)) return { cls: 'unproductive', tool }
  return { cls: null, tool }
}

function budgetOf(cfg, cls) {
  return cls === 'deterministic' ? cfg.deterministicBudget : cfg.unproductiveBudget
}

export class TargetEquivalence {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks  // { trace?, info? }
    // sid -> (targetKey -> { deterministic, unproductive, tools:Set })
    this.states = new Map()
  }

  _trace(rec) { try { if (rec && !rec.ts) rec.ts = new Date().toISOString(); this.hooks.trace?.(rec) } catch { /* ignore */ } }
  _info(msg)  { try { this.hooks.info?.(msg) } catch { /* ignore */ } }

  /**
   * 提取规范化目标 key（sid 无关）。不同工具访问同一路径产生相同 key。
   */
  targetKey(tool, args) {
    let o = args
    if (typeof args === 'string') {
      try { o = JSON.parse(args) } catch { /* 保留字符串，按命令串处理 */ }
    }
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      for (const k of PATH_KEYS) {
        if (typeof o[k] === 'string') {
          const n = normalizePath(o[k])
          if (n) return n
        }
      }
      for (const k of COMMAND_KEYS) {
        if (typeof o[k] === 'string') {
          const paths = extractPathsFromCommand(o[k])
          if (paths.length) return normalizePath(paths[0])
        }
      }
    }
    if (typeof args === 'string') {
      const paths = extractPathsFromCommand(args)
      return normalizePath(paths[0] || args)
    }
    return ''
  }

  /**
   * 预算检查：按 (sid, targetKey) 维护两类独立计数。
   * outcome: 'deterministic' | 'unproductive'
   *        | { class|errorClass|outcome, tool?, result? }
   *        | { deterministic:true } / { unproductive:true }
   *        | 原始结果对象（由 isUnproductive 判定 unproductive）
   * 返回 { decision:'allow'|'warn'|'block', reason, class, count, targetKey, sid, step }。
   */
  budgetCheck(sid, targetKey, outcome, step = 0) {
    if (!this.cfg.enabled) return { decision: 'allow' }
    const { cls, tool } = resolveOutcome(outcome)
    const key = String(targetKey ?? '')
    const session = String(sid ?? '')

    if (!cls) {
      // 无明确类别（成功/语义结果）不计数；成功请显式调用 onSuccess 复位。
      return { decision: 'allow', class: null, count: 0, targetKey: key, sid: session, step }
    }

    let perSid = this.states.get(session)
    if (!perSid) { perSid = new Map(); this.states.set(session, perSid) }
    let st = perSid.get(key)
    if (!st) {
      st = { deterministic: 0, unproductive: 0, tools: new Set() }
      perSid.set(key, st)
    }

    // 换工具惩罚：同一目标在已有访问记录后改用新工具，额外计一次尝试。
    // 这正是 read→pwsh→glob detour 绕开工具级指纹的漏洞（ToolScan RAC）。
    let inc = 1
    if (this.cfg.distinctToolsPenalty && tool) {
      if (st.tools.size > 0 && !st.tools.has(tool)) inc += 1
      st.tools.add(tool)
    }
    st[cls] += inc
    this._trace({ kind: 'target_budget', sid: session, targetKey: key,
      class: cls, count: st[cls], inc, tool, step })

    // 两类独立阈值，任一超阈值即命中。block 优先于 warn；计数高者优先。
    let chosen = null
    for (const level of ['block', 'warn']) {
      for (const k of CLASSES) {
        const b = budgetOf(this.cfg, k)
        const n = st[k]
        const hit = level === 'block' ? n >= b : n >= Math.max(1, b - 1)
        if (!hit) continue
        if (!chosen || n > chosen.count) chosen = { level, cls: k, count: n, budget: b }
      }
      if (chosen) break
    }

    if (!chosen) {
      return { decision: 'allow', class: cls, count: st[cls], targetKey: key, sid: session, step }
    }
    return {
      decision: chosen.level,
      reason: this._reason(key, chosen.cls, chosen.count, chosen.budget, chosen.level),
      class: chosen.cls,
      count: chosen.count,
      targetKey: key,
      sid: session,
      step,
    }
  }

  /** 成功访问该目标 → 复位两类计数（证明目标可达，无需保留失败记录）。 */
  onSuccess(sid, targetKey) {
    if (!this.cfg.enabled) return false
    const session = String(sid ?? '')
    const perSid = this.states.get(session)
    if (!perSid) return false
    const key = String(targetKey ?? '')
    if (!perSid.has(key)) return false
    perSid.delete(key)
    if (perSid.size === 0) this.states.delete(session)
    this._trace({ kind: 'target_success_reset', sid: session, targetKey: key })
    return true
  }

  stats() {
    let targets = 0
    const byClass = { deterministic: 0, unproductive: 0 }
    for (const perSid of this.states.values()) {
      for (const st of perSid.values()) {
        targets++
        byClass.deterministic += st.deterministic
        byClass.unproductive += st.unproductive
      }
    }
    return { tracked: this.states.size, targets, byClass }
  }

  /** reset(sid) 清空指定会话；不传 sid 清空全部。 */
  reset(sid) {
    if (sid === undefined) {
      const n = this.states.size
      this.states.clear()
      return n
    }
    return this.states.delete(String(sid))
  }

  _reason(key, cls, count, budget, level) {
    const label = cls === 'deterministic' ? '确定性失败' : '非生产性结果'
    const head = level === 'block'
      ? `[harness 目标等价] 目标 ${key} 的${label}已累计 ${count}/${budget} 次，阻断继续等价访问。`
      : `[harness 提示] 目标 ${key} 的${label}已出现 ${count}/${budget} 次。`
    const basis = '\n依据：ToolScan RAC / temporal assertion——同一目标的等价访问'
      + '（换工具/换参数）不构成状态推进，不应重复。'
    const tail = cls === 'deterministic'
      ? ' 确定性失败换工具不会改变结果，请改变目标本身或报告阻塞。'
      : ' 空结果/超时说明检索策略无效，请改变策略或报告阻塞。'
    return head + basis + tail
  }
}

export function makeTargetEquivalence(cfg, hooks) { return new TargetEquivalence(cfg, hooks) }
