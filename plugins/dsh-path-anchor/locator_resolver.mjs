/**
 * locator_resolver.mjs — L2 old_string 定位器外包（2026-12-01）
 *
 * 本机数据：edit 类 145 次中 21 次（14.5%）因 old_string 不匹配失败；
 * 11/21 是长文本(>200)，事后模糊匹配救援率仅 14%（相似度中位数 0.30）。
 * 结论：不能让 35B 逐字复述原文，必须让 harness 从真实文件取原文。
 *
 * 支持四种 locator（按可靠性排序）：
 *   1. line_range   {start, end}          —— 行号，最可靠
 *   2. symbol       {symbol}              —— 函数/变量名（LSP 或正则）
 *   3. first_line   {prefix}              —— 首行前 N 字符锚点
 *   4. json_path    {path: '$.a.b'}       —— JSON 结构定位
 *
 * 铁律：只从真实文件读原文，绝不猜；多解返回候选，让上层回问。
 */
import { readFileSync, statSync } from 'node:fs'

function safeRead(p) {
  try {
    if (!statSync(p).isFile()) return null
    return readFileSync(p, 'utf-8')
  } catch { return null }
}

/**
 * @returns {{ok:true, old_string:string, meta:object}
 *          |{ok:false, reason:string, candidates?:string[]}}
 */
export function resolveLocator(file, locator, opts = {}) {
  const content = safeRead(file)
  if (content === null) return { ok: false, reason: 'file-unreadable' }
  const lines = content.split('\n')
  const maxChars = opts.maxChars ?? 4000

  // 1) line_range
  if (locator?.start !== undefined) {
    const start = Number(locator.start)
    const end = locator.end === undefined ? start : Number(locator.end)
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines.length) {
      return { ok: false, reason: 'bad-line-range', totalLines: lines.length }
    }
    const old = lines.slice(start - 1, end).join('\n')
    if (old.length > maxChars) return { ok: false, reason: 'too-long', chars: old.length }
    if (!old.trim()) return { ok: false, reason: 'empty-range' }
    return { ok: true, old_string: old, meta: { kind: 'line_range', start, end } }
  }

  // 2) symbol（简单词边界匹配；LSP 可后续替换）
  if (locator?.symbol) {
    const sym = String(locator.symbol)
    const re = new RegExp('(^|[^\\w$])(' + sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')(?=[^\\w$|]|$)')
    const hits = []
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) hits.push(i + 1)
    }
    if (hits.length === 0) return { ok: false, reason: 'symbol-not-found' }
    if (hits.length > 1 && !opts.acceptFirst) {
      return { ok: false, reason: 'ambiguous', candidates: hits.slice(0, 8).map((n) => 'L' + n) }
    }
    const n = hits[0]
    // 取该行 + 后续缩进行（函数体）
    const baseIndent = (lines[n - 1].match(/^\s*/) || [''])[0].length
    let end = n
    while (end < lines.length) {
      const ind = (lines[end].match(/^\s*/) || [''])[0].length
      if (lines[end].trim() && ind <= baseIndent) break
      end++
    }
    const old = lines.slice(n - 1, end).join('\n').replace(/\n+$/, '')
    if (old.length > maxChars) return { ok: false, reason: 'too-long', chars: old.length }
    return { ok: true, old_string: old, meta: { kind: 'symbol', symbol: sym, line: n, endLine: end } }
  }

  // 3) first_line prefix
  if (locator?.prefix) {
    const pre = String(locator.prefix)
    const hits = []
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trimStart().toLowerCase().startsWith(pre.toLowerCase())) hits.push(i + 1)
    }
    if (hits.length === 0) return { ok: false, reason: 'prefix-not-found' }
    if (hits.length > 1 && !opts.acceptFirst) {
      return { ok: false, reason: 'ambiguous', candidates: hits.slice(0, 8).map((n) => 'L' + n) }
    }
    const n = hits[0]
    return { ok: true, old_string: lines[n - 1], meta: { kind: 'prefix', line: n } }
  }

  // 4) json_path（只支持简单点路径 + 数组下标）
  if (locator?.json_path) {
    try {
      const obj = JSON.parse(content)
      const parts = String(locator.json_path).replace(/^\$\.?/, '').split('.').filter(Boolean)
      let cur = obj
      for (const p of parts) {
        if (cur === null || cur === undefined || !(p in cur)) return { ok: false, reason: 'json-path-not-found' }
        cur = cur[p]
      }
      // 用 JSON.stringify 的缩进格式去原文里找（可能不一致 → 回退到值本身）
      const val = typeof cur === 'string' ? cur : JSON.stringify(cur, null, 2)
      if (!content.includes(val)) return { ok: false, reason: 'json-value-not-in-file' }
      return { ok: true, old_string: val, meta: { kind: 'json_path', path: locator.json_path } }
    } catch { return { ok: false, reason: 'json-parse-failed' } }
  }

  return { ok: false, reason: 'no-locator' }
}

export function formatLocatorDeny(r) {
  if (r.reason !== 'ambiguous') return '[harness] 定位器无法解析：' + r.reason
  return '[harness] 定位器命中多处，请明确：\n  ' + (r.candidates || []).join('\n  ')
    + '\n用行号（start/end）重试最可靠。'
}
