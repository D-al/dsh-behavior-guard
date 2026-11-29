// 结构化报错三要素 + ADaPT 式按需重规划（2026-11-29）
// 依据：专项调研 P1-3 —— 报错三要素（字段名/期望格式/实际值）+ file-not-found 建议路径；
//       ADaPT (NAACL 2024) 只在执行器失败处递归分解，成功路径不重规划；
//       ReflAct (EMNLP 2025) 状态-目标显式对齐 +27.7%。
// 铁律：错误分类只认结构化字段（isError/code），不扫正文（项目铁律）。

const DEFAULT_CFG = {
  enabled: true,
  structuredErrors: true,
  adaptiveReplan: true,
  replanBudget: 3,          // 最多 3 次恢复尝试（超限转明确失败/人工）
  suggestPaths: true,
}

// 从结构化失败中提取三要素
export function extractTriad(failure, args = {}) {
  if (!failure) return null
  const code = String(failure.code || 'UNKNOWN')
  const raw = String(failure.message || '')
  let field = '', expected = '', actual = ''

  if (/STALE_VERSION|CONFLICT|MODIFIED_SINCE/i.test(code + ' ' + raw)) {
    // 2026-11-30：FS_STALE_VERSION 原落 else 兜底，补专门文案
    // 社区标准（Claude Code error 7）：读后被改必须先重读，禁止基于旧内容写
    field = 'base_version'
    expected = '文件自上次 read 后未变化；若已变化必须先重新 read 再 edit'
    actual = '（文件已被其他进程/用户修改，当前快照过期）'
  } else if (/EDIT_NOT_FOUND|ANCHOR/i.test(code)) {
    // 锚点失配特判必须在 NOT_FOUND 之前——FS_EDIT_NOT_FOUND 含 NOT_FOUND 子串
    field = 'old_string'
    expected = '文件中最短唯一且在允许根目录内的锚点'
    actual = '（锚点失配）'
  } else if (/NOT_FOUND|ENOENT|no such file/i.test(code + ' ' + raw)) {
    field = 'file_path / path'
    expected = '存在且可访问的绝对路径（落在允许根目录内）'
    actual = String(failure.path || args.file_path || args.path || '（未提供或不存在）')
  } else if (/SCHEMA|TYPE|INVALID_ARG|param/i.test(code + ' ' + raw)) {
    field = '工具参数'
    expected = '符合工具 schema 的参数名与类型'
    actual = raw.slice(0, 120) || '（未解析）'
  } else {
    field = '工具调用'
    expected = '合法的工具/参数/路径'
    actual = raw.slice(0, 120) || code
  }
  return { field, expected, actual, code }
}

export function formatTriad(triad, ctx = {}) {
  if (!triad) return ''
  let s = '[harness 结构化错误] 失败字段：' + triad.field
    + '；期望：' + triad.expected + '；实际：' + triad.actual
  if (ctx.suggestions?.length) {
    s += '\n建议的候选路径（需自行确认）：\n' + ctx.suggestions.slice(0, 5).map((p) => '  - ' + p).join('\n')
  }
  s += '\n请按期望格式修正参数，不要用等价方式重复访问同一目标。'
  return s
}

export class AdaptiveReplanner {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks
    this.sessions = new Map()  // sid -> { budget, replans: [], lastPlanStep }
  }
  _trace(rec) { try { this.hooks.trace?.(rec) } catch { /* ignore */ } }

  init(sid) {
    if (!this.sessions.has(sid)) {
      this.sessions.set(sid, { budget: this.cfg.replanBudget, replans: [], lastPlanStep: -99 })
    }
    return this.sessions.get(sid)
  }

  // ADaPT：只在失败/漂移时重规划剩余计划；成功路径不重规划（调用数不增加）
  shouldReplan(sid, signals = {}, step = 0) {
    if (!this.cfg.enabled || !this.cfg.adaptiveReplan) return { replan: false }
    const st = this.init(sid)
    const triggered = signals.executorFailed === true || signals.watchdogTriggered === true
      || signals.driftDetected === true
    if (!triggered) return { replan: false }
    if (st.budget <= 0) {
      this._trace({ kind: 'replan_budget_exhausted', sid: String(sid).slice(0, 8), step })
      return { replan: false, exhausted: true,
        message: '[harness] 恢复预算已用尽（' + this.cfg.replanBudget + ' 次）。请明确报告未完成项与阻塞原因，不要再尝试同类操作。' }
    }
    if (step - st.lastPlanStep < 2) return { replan: false, cooldown: true }  // 防抖动
    st.budget -= 1
    st.lastPlanStep = step
    st.replans.push({ step, reason: signals.executorFailed ? 'executor_failed'
      : signals.watchdogTriggered ? 'watchdog' : 'drift' })
    this._trace({ kind: 'adaptive_replan', sid: String(sid).slice(0, 8), step, budget: st.budget })
    return { replan: true, budget: st.budget,
      message: '[harness 按需重规划] 检测到' + (signals.watchdogTriggered ? '重复探测/循环' : '执行失败')
        + '。不要全局重来——只重写剩余计划：保留已完成项，针对失败点换一种策略，或明确报告阻塞。' }
  }

  // ReflAct 式 thinking 模板：当前状态 → 与目标差距 → 下一步动作
  thinkingTemplate(goal = '', state = '') {
    return '[harness 思考框架] 当前状态：' + String(state || '见行动账本').slice(0, 160)
      + '；与目标差距：' + String(goal ? '未达成「' + goal.slice(0, 80) + '」' : '见任务目标')
      + '；下一步动作：先说明这一步如何缩小差距，再调用工具。'
  }

  stats() {
    let replans = 0
    for (const st of this.sessions.values()) replans += st.replans.length
    return { sessions: this.sessions.size, replans }
  }
}

export function makeAdaptiveReplanner(cfg, hooks) { return new AdaptiveReplanner(cfg, hooks) }
