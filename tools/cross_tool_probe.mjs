/**
 * cross_tool_probe.mjs — M8 跨工具同目标重复探测（2026-12-02）
 *
 * 背景：harness D1 只查同名工具（read×3），mindStateSignals 查同文件，
 * 但实测痛点（index.mjs:2691 注释）是「换工具名绕过」：read→grep→read→pwsh 查同一个东西。
 * 本模块补这个缺口：不同工具名、但作用目标相同且反复无进展 → 触发。
 *
 * 设计原则：
 *   1. 只看「失败/无结果」的调用——成功的读取不算重复探测
 *   2. 目标提取保守：只认明确的文件路径/搜索词，提不出就不算
 *   3. 阈值：3 次以上、跨 2 个以上不同工具名、同一目标 → 命中
 *   4. 纯函数，不修改状态，由调用方决定注入什么
 */
const BAD = new Set(['FAIL', 'UNPRODUCTIVE', 'ERROR', 'TIMEOUT'])

/** 从工具调用里提取作用目标（保守：只认文件路径或搜索词） */
export function targetOf(x) {
  const args = x?.args || x?.fullArgs || {}
  let raw = ''
  if (typeof args === 'string') {
    try { const o = JSON.parse(args); raw = String(o.file_path || o.path || o.pattern || o.query || '') }
    catch { raw = args }
  } else if (typeof args === 'object') {
    raw = String(args.file_path || args.path || args.pattern || args.query || '')
  }
  // 文件扩展名 → 统一取 basename（这样 D:/a/critbank.json 与 grep 的 critbank.json 能聚到一起）
  const m = raw.match(/([\w-]+\.(?:html|py|md|json|js|jsx|yml|yaml|ts|tsx|txt|c|cpp|rs|go))/i)
  if (m) return 'file:' + m[1].toLowerCase()
  const word = raw.trim().toLowerCase()
  if (word.length >= 3 && word.length <= 60 && !word.includes(' ')) return 'term:' + word
  return null
}

/**
 * 检测跨工具同目标重复探测。
 * @param {Array} trail 工具轨迹 [{kind, name, args, status}]
 * @param {object} opts { minCalls:3, minTools:2, lookback:12 }
 * @returns {object|null} { target, tools, calls, bad } 或 null
 */
export function detectCrossToolProbe(trail, opts = {}) {
  if (!Array.isArray(trail)) return null
  const minCalls = opts.minCalls ?? 3
  const minTools = opts.minTools ?? 2
  const lookback = opts.lookback ?? 12
  const recent = trail.filter(x => x?.kind === 'call').slice(-lookback)

  const byTarget = new Map()
  for (const x of recent) {
    if (!BAD.has(String(x.status || '').toUpperCase())) continue
    const target = targetOf(x)
    if (!target) continue
    if (!byTarget.has(target)) byTarget.set(target, [])
    byTarget.get(target).push(x)
  }

  for (const [target, calls] of byTarget) {
    const tools = new Set(calls.map(x => String(x.name || '')))
    if (calls.length >= minCalls && tools.size >= minTools) {
      return { target, tools: [...tools], calls: calls.length, bad: calls.length }
    }
  }
  return null
}
