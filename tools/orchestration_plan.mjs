/**
 * orchestration_plan.mjs — 编排意图解析与确定性调度（2026-12-02）
 *
 * 设计哲学（与 smart_* 同源）：
 *   模型只做「语义判断」——先做什么、后做什么、每步的目标是什么（自然语言）；
 *   确定性层做「语法与执行」——字段校验、工具名归一、依赖解析、拓扑排序、
 *   并行调度、结果聚合、错误恢复。模型永远不写 await/tools./括号/JSON 转义。
 *
 * 意图格式（极简 JSON，故意不用代码语法）：
 * {
 *   "steps": [
 *     {"do": "read",   "target": "critbank.json"},
 *     {"do": "grep",   "target": "smart", "in": "critbank.json", "after": 1},
 *     {"do": "write",  "target": "result.md", "content": "摘要: ...", "after": 2}
 *   ]
 * }
 *
 * 关键外包：
 *   - do 是动词白名单（read/grep/glob/write）→ 映射到 smart_* 工具
 *   - target 是自然语言路径/模式 → 工具侧锚定（smart_* 已有能力）
 *   - after 是步骤序号 → 确定性拓扑排序（模型不用写 await）
 *   - 未声明 after 的步骤默认并行（只读）或串行（写）——模型不用写 Promise.all
 */
export const VERBS = Object.freeze({
  read: { tool: 'smart_read', reads: true, arg: 'file_path' },
  grep: { tool: 'smart_grep', reads: true, arg: 'pattern' },
  glob: { tool: 'smart_glob', reads: true, arg: 'pattern' },
  write: { tool: 'smart_write', reads: false, arg: 'file_path' },
})

/** 把各种模型输出形态归一成 steps 数组（纯函数，可单测） */
export function parsePlan(raw) {
  let obj = raw
  if (typeof raw === 'string') {
    let s = raw.trim()
    const fence = s.match(/```(?:json)?\s*\n?([\s\S]*?)```/)
    if (fence) s = fence[1].trim()
    try { obj = JSON.parse(s) } catch { return { ok: false, reason: '不是合法 JSON' } }
  }
  if (!obj || typeof obj !== 'object') return { ok: false, reason: '计划必须是对象' }
  const steps = Array.isArray(obj.steps) ? obj.steps : (Array.isArray(obj.plan) ? obj.plan : null)
  if (!steps) return { ok: false, reason: '缺少 steps 数组' }
  if (steps.length < 1 || steps.length > 12) return { ok: false, reason: '步骤数须在 1-12 之间' }

  const out = []
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i]
    if (!st || typeof st !== 'object') return { ok: false, reason: `step ${i + 1} 不是对象` }
    const verb = String(st.do || st.action || st.tool || '').toLowerCase().replace(/^smart_/, '')
    if (!(verb in VERBS)) return { ok: false, reason: `step ${i + 1} 的 do="${verb}" 不在白名单（${Object.keys(VERBS).join('/')}）` }
    const target = String(st.target ?? st.arg ?? st.path ?? st.pattern ?? '').trim()
    if (!target) return { ok: false, reason: `step ${i + 1} 缺少 target` }
    let after = st.after === undefined ? [] : (Array.isArray(st.after) ? st.after : [st.after])
      .map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1 && n < i + 1)
    // 写操作默认依赖所有前置步骤（防止"读A→写摘要"在未声明 after 时写先执行）
    // 这是确定性层替模型补的语法细节——模型不用显式写 after。
    if (!(verb in VERBS) || !VERBS[verb].reads) {
      for (let j = 1; j <= i; j++) if (!after.includes(j)) after.push(j)
    }
    // $n.field 引用前一步结果（语法外包：模型不复制中间值，只写引用）
    const deref = (v) => {
      if (v === undefined || v === null) return v
      const s = String(v)
      // 整串引用 → ref 对象；内嵌引用 → 保留模板，执行时做字符串替换
      const m = s.match(/^\$(\d+)\.(.+)$/)
      if (m) return { refStep: Number(m[1]), refField: m[2] }
      if (/\$\d+\.\w+/.test(s)) return { template: s }
      return s
    }
    out.push({
      index: i + 1, verb, tool: VERBS[verb].tool, reads: VERBS[verb].reads,
      target,
      targetRef: typeof target === 'string' && target.startsWith('$') ? deref(target) : undefined,
      content: st.content === undefined ? undefined : deref(st.content),
      inFile: st.in ? String(st.in) : undefined,
      after,
    })
  }
  return { ok: true, steps: out }
}

/** 拓扑分组：返回批次数组，同批内可并行；写操作独占一批 */
export function schedule(steps) {
  const done = new Set()
  const batches = []
  const remaining = [...steps]
  let guard = 0
  while (remaining.length && guard++ < 20) {
    const ready = remaining.filter((s) => s.after.every((n) => done.has(n)))
    if (!ready.length) return { ok: false, reason: '依赖成环，无法调度' }
    const writes = ready.filter((s) => !s.reads)
    const reads = ready.filter((s) => s.reads)
    if (writes.length) {
      // 写独占（第一个写先执行；同批其他写下一轮）
      batches.push([writes[0]])
      const idx = remaining.indexOf(writes[0]); remaining.splice(idx, 1); done.add(writes[0].index)
    } else {
      batches.push(reads)
      for (const r of reads) { remaining.splice(remaining.indexOf(r), 1); done.add(r.index) }
    }
  }
  return { ok: true, batches }
}

/** 把 step 转成 smart_* 工具的参数（语法外包的核心） */
export function stepArgs(step) {
  const base = { [VERBS[step.verb].arg]: step.target }
  if (step.verb === 'grep' && step.inFile) base.path = step.inFile
  if (step.verb === 'write' && step.content !== undefined) base.content = step.content
  return base
}
