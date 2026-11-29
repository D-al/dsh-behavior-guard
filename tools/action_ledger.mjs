// 框架写的行动账本（2026-11-29）
// 依据：4路调研共识 P0-2 —— 失忆/漂移/幻觉共用根因"模型自述被当事实源"
// 论文：Lost in the Middle (TACL 2024) 答案埋中间比无上下文更差 → ledger 置首尾
//       ReflAct (EMNLP 2025) 状态-目标显式对齐 +27.7%
//       mem0 (ECAI 2025) 事实抽取 +26%，但图记忆在简单任务反降 → 不搞图
// 铁律：ledger 由框架根据 tool_result 回执写，绝不采信模型自述（小模型自报 AUROC≈0.5）

const DEFAULT_CFG = {
  enabled: true,
  maxEntries: 24,
  maxChars: 1600,
  recentSteps: 3,
  injectAt: 'tail',        // 'tail' | 'head' —— 首尾放置（Lost in the Middle）
}

export class ActionLedger {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks
    this.sessions = new Map()   // sid -> { goal, entries: [], version }
  }

  _trace(rec) { try { this.hooks.trace?.(rec) } catch { /* ignore */ } }

  init(sid, goal = '') {
    if (!this.sessions.has(sid)) this.sessions.set(sid, { goal: String(goal || '').slice(0, 400), entries: [], version: 0 })
    return this.sessions.get(sid)
  }

  setGoal(sid, goal) {
    const st = this.init(sid)
    st.goal = String(goal || '').slice(0, 400)
  }

  // 框架写：每次工具调用后由 harness 根据真实 tool_result 记录（非模型自述）
  record(sid, entry) {
    if (!this.cfg.enabled) return
    const st = this.init(sid)
    const e = {
      step: Number(entry.step ?? 0),
      tool: String(entry.tool || ''),
      args: String(entry.args || '').slice(0, 120),
      status: entry.ok === true ? 'ok' : entry.ok === false ? 'fail' : 'unknown',
      note: String(entry.note || '').slice(0, 140),
      ts: Date.now(),
    }
    st.entries.push(e)
    if (st.entries.length > this.cfg.maxEntries) st.entries = st.entries.slice(-this.cfg.maxEntries)
    st.version++
    this._trace({ kind: 'action_ledger_write', sid: String(sid).slice(0, 8),
      step: e.step, tool: e.tool, status: e.status, version: st.version })
  }

  // 渲染为注入文本：目标 + 已完成/失败摘要 + 最近N步；置上下文首尾（不埋中间）
  render(sid) {
    if (!this.cfg.enabled) return ''
    const st = this.sessions.get(sid)
    if (!st || (!st.goal && !st.entries.length)) return ''
    const lines = ['【行动账本·框架记录（非你的自述）】']
    if (st.goal) lines.push('目标：' + st.goal)
    const done = st.entries.filter((e) => e.status === 'ok')
    const failed = st.entries.filter((e) => e.status === 'fail')
    lines.push('已完成 ' + done.length + ' 步：' + (done.slice(-4).map((e) => e.tool + (e.note ? '(' + e.note + ')' : '')).join('、') || '无'))
    if (failed.length) {
      lines.push('失败 ' + failed.length + ' 步：' + failed.slice(-3).map((e) => e.tool + '→' + e.note).join('、'))
    }
    const recent = st.entries.slice(-this.cfg.recentSteps)
    if (recent.length) lines.push('最近：' + recent.map((e) => '[' + e.step + ']' + e.tool + '=' + e.status).join(' → '))
    lines.push('以此为准。若你认为记录有误，用工具验证，不要凭记忆断言。')
    let text = lines.join('\n')
    if (Buffer.byteLength(text, 'utf8') > this.cfg.maxChars) {
      // 降级：目标按字节截断（中文 400 字符 = 1200 字节，必须按字节算），只留计数+最近1步
      const budget = Math.max(120, this.cfg.maxChars - 120)
      let goal = st.goal
      while (Buffer.byteLength(goal, 'utf8') > budget && goal.length > 8) {
        goal = goal.slice(0, Math.ceil(goal.length * 0.7))
      }
      text = ['【行动账本】目标：' + goal,
        '已完成' + done.length + '/失败' + failed.length,
        recent.length ? '最近：' + recent[recent.length - 1].tool + '=' + recent[recent.length - 1].status : '',
        '以框架记录为准，不要凭记忆断言。'].filter(Boolean).join('\n')
    }
    return text
  }

  // 供真值校验/repl 核对：返回某步的真实状态
  facts(sid) {
    const st = this.sessions.get(sid)
    if (!st) return { goal: '', done: [], failed: [] }
    return {
      goal: st.goal,
      done: st.entries.filter((e) => e.status === 'ok').map((e) => e.tool),
      failed: st.entries.filter((e) => e.status === 'fail').map((e) => e.tool + ':' + e.note),
    }
  }

  clear(sid) { this.sessions.delete(sid) }

  stats() {
    let entries = 0
    for (const st of this.sessions.values()) entries += st.entries.length
    return { sessions: this.sessions.size, entries }
  }
}

export function makeActionLedger(cfg, hooks) { return new ActionLedger(cfg, hooks) }
