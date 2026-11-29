// 门控假阳性审计（2026-11-29）
// 依据：
//   - 本地 11-20 教训：VERIFY_NARRATION_LOOP 误报 72→0 —— 根因是正则扫了注入文本，
//     "harness 自己犯错"的假阳性必须先记录、后统计，不能靠直觉调阈值。
//   - 本轮实测：断路器初版第 1 步就 deny（误拦），修了两轮才对 —— 门控阈值过紧
//     同样伤及做对的行为。本模块把每次拦截记下来，事后看模型是否"被拦仍做对"。
// 原则：纯 ESM、零 I/O、零 LLM、不改门控本身；只做记录 + 统计 + 提示。
//      所有判定在这里确定性执行，不采信模型自述（与 action_ledger/tool_breaker 一致）。

const DEFAULT_CFG = {
  enabled: true,
  fpThreshold: 0.3,         // 假阳性率警戒线：超过它提示门控阈值可能过松/过紧
  minSamples: 8,            // shouldWarn 所需最小样本（低于此不可信）
  maxInjectPerSession: 1,   // injectHint 每会话去重上限
  aftermathWindow: 5,       // 拦截后 N 步内观察模型后续动作
}

// "即将下结论"语义：INJ_INTERRUPT 时机控制——在模型收尾时注入最伤，应避开。
// 同时支持布尔标记与文本描述（描述含"总之/结论/完成"等即视为即将下结论）。
const CONCLUDE_RE = /总之|结论|综上|总结|完成|收尾|最终|最后|finished|conclusion|in\s+conclusion|finally|summari[sz]|done|that'?s\s+all/i

// VERIFY_NO_CHANNEL：模型想验证却找不到通道。harness 其实有 executorEnabled 可代执行。
const VERIFY_HINT = 'harness 可代执行只读验证：用 pwsh 跑命令并把退出码贴出来即可'

export class GateAudit {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks                 // { trace?, info? }
    this.blocks = new Map()            // sid -> [{id, gate, reason, step, context, aftermath}]
    this.injects = new Map()           // sid -> 已注入次数
    this.seq = 0
  }

  _trace(rec) { try { if (rec && !rec.ts) rec.ts = new Date().toISOString(); this.hooks.trace?.(rec) } catch { /* ignore */ } }
  _info(msg)  { try { this.hooks.info?.(msg) } catch { /* ignore */ } }

  _list(sid) {
    if (!this.blocks.has(sid)) this.blocks.set(sid, [])
    return this.blocks.get(sid)
  }

  // 信号归一化：只有显式 === true 才算命中，避免 undefined/'false' 被误当真。
  // clearConclusion 仅修饰 endedWithReport：若无明确结论，单有"报告"不算做对。
  _normSignals(s) {
    const o = s && typeof s === 'object' ? s : {}
    return {
      producedWrite: o.producedWrite === true,
      reachedGoal: o.reachedGoal === true,
      switchedStrategy: o.switchedStrategy === true,
      endedWithReport: o.endedWithReport === true,
      clearConclusion: o.clearConclusion !== false,
    }
  }

  // "被拦仍做对"= 假阳性证据（本轮误拦修复的判定口径）
  _isFP(a) {
    if (!a) return false
    return a.producedWrite || a.reachedGoal || (a.endedWithReport && a.clearConclusion)
  }

  // 记录一次门控拦截。gate: breaker/readGuard/disambiguation/dangerGuard/sideEffect/...
  recordBlock(sid, gate, reason, step, context) {
    if (!this.cfg.enabled) return null
    const b = {
      id: ++this.seq,
      sid,
      gate: String(gate || ''),
      reason: String(reason || '').slice(0, 240),
      step: Number(step) || 0,
      context: context && typeof context === 'object' ? { ...context } : {},
      aftermath: null,
    }
    this._list(sid).push(b)
    this._trace({ kind: 'gate_audit_block', sid: String(sid).slice(0, 8), gate: b.gate, step: b.step })
    return b
  }

  // 拦截后观察窗口内的后续信号，关联到"最近一次" block（step 不晚于当前步）。
  // 超出 aftermathWindow 的仍关联但标记 outOfWindow，falsePositiveRate 不计入。
  recordAftermath(sid, step, signals) {
    if (!this.cfg.enabled) return null
    const list = this.blocks.get(sid)
    if (!list || !list.length) return null
    const at = Number(step) || 0
    let target = null
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].step <= at) { target = list[i]; break }
    }
    if (!target) return null
    const a = this._normSignals(signals)
    a.step = at
    a.outOfWindow = at - target.step > this.cfg.aftermathWindow
    target.aftermath = a
    this._trace({ kind: 'gate_audit_aftermath', sid: String(sid).slice(0, 8),
      gate: target.gate, step: at, fp: this._isFP(a), outOfWindow: a.outOfWindow })
    return target
  }

  // 假阳性率：被拦后仍"做对"的比例。gate 省略时统计全部；n<5 标注 low_sample。
  falsePositiveRate(gate) {
    if (!this.cfg.enabled) return { rate: 0, n: 0, flagged: [] }
    const pool = []
    for (const list of this.blocks.values()) {
      for (const b of list) {
        if (gate && b.gate !== gate) continue
        if (!b.aftermath || b.aftermath.outOfWindow) continue
        pool.push(b)
      }
    }
    const n = pool.length
    const flagged = pool.filter((b) => this._isFP(b.aftermath)).map((b) => ({
      sid: b.sid, gate: b.gate, step: b.step, aftermathStep: b.aftermath.step,
      reason: b.reason, signals: b.aftermath,
    }))
    const res = { rate: n ? flagged.length / n : 0, n, flagged }
    if (n < 5) {
      res.low_sample = true   // 依据任务口径：n<5 时标注 low_sample
      res.lowSample = true    // 别名，便于调用方按驼峰读取
    }
    return res
  }

  // 假阳性率超阈值且样本充足 → 提示该门控阈值可能过松/过紧。
  shouldWarn(gate) {
    if (!this.cfg.enabled) return false
    const { rate, n } = this.falsePositiveRate(gate)
    return n >= this.cfg.minSamples && rate > this.cfg.fpThreshold
  }

  // VERIFY_NO_CHANNEL 提示：每会话最多 maxInjectPerSession 次（去重）。
  // 调用方在检测到"想验证却无通道"信号时调用；gate 仅用于 trace 归类。
  injectHint(sid, gate) {
    if (!this.cfg.enabled) return ''
    const used = this.injects.get(sid) || 0
    if (used >= this.cfg.maxInjectPerSession) return ''
    this.injects.set(sid, used + 1)
    this._trace({ kind: 'gate_audit_inject_hint', sid: String(sid).slice(0, 8), gate: String(gate || '') })
    return VERIFY_HINT
  }

  // INJ_INTERRUPT 时机控制：模型即将下结论或有工具待回执时不宜注入。
  interruptTiming(step, signals) {
    if (!this.cfg.enabled) return { ok: true, reason: '审计未启用，直接放行' }
    const s = signals && typeof signals === 'object' ? signals : {}
    const about = s.aboutToConclude === true
      || (typeof s.aboutToConclude === 'string' && CONCLUDE_RE.test(s.aboutToConclude))
      || (typeof s.description === 'string' && CONCLUDE_RE.test(s.description))
    if (about) return { ok: false, reason: '模型即将下结论（总之/结论/完成），此刻注入会打断收尾' }
    if (s.toolPending === true || s.pendingTool) {
      return { ok: false, reason: '有工具待执行/待回执，此刻注入会打断工具链' }
    }
    return { ok: true, reason: '当前无结论信号、无待执行工具，可注入' }
  }

  // 重置单会话；sid 省略则清空全部。
  reset(sid) {
    if (sid === undefined) {
      this.blocks.clear()
      this.injects.clear()
      return
    }
    this.blocks.delete(sid)
    this.injects.delete(sid)
  }

  stats() {
    let blocks = 0, withAftermath = 0, flagged = 0
    const perGate = {}
    for (const list of this.blocks.values()) {
      for (const b of list) {
        blocks++
        perGate[b.gate] = (perGate[b.gate] || 0) + 1
        if (b.aftermath && !b.aftermath.outOfWindow) {
          withAftermath++
          if (this._isFP(b.aftermath)) flagged++
        }
      }
    }
    let injected = 0
    for (const n of this.injects.values()) injected += n
    return { sessions: this.blocks.size, blocks, withAftermath, flagged, perGate, injected }
  }
}

export function makeGateAudit(cfg, hooks) { return new GateAudit(cfg, hooks) }
