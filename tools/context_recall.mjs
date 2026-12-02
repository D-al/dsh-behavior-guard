/**
 * context_recall.mjs — 按需外部记忆注入（2026-12-02）
 *
 * 无限上下文的最后一环：从归档库（FTS5 + Qwen3-Embedding 向量）检索相关历史，
 * 以 append-only 新消息注入 35B。零 KV 后缀税（实测 403ms vs 改前缀 12473ms）。
 *
 * 调用方式：Node 同步调用 Python 检索脚本（短超时，失败 fail-open）。
 * 边界：只注入"历史事实"——不注入推理念头、不改写历史、不替模型做判断。
 */
import { execFileSync } from 'node:child_process'

const PY = 'D:/Python/python.exe'
const SCRIPT = 'D:/Brain/publish/dsh-behavior-guard/tools/context_embed.py'

/**
 * @param {string} query 当前用户请求/目标
 * @param {object} opts { limit, maxChars, timeoutMs, minScore, db }
 * @returns {{text:string, hits:number, ms:number}|null}
 */
export async function recallContext(query, opts = {}) {
  if (!query || String(query).trim().length < 6) return null
  const limit = opts.limit || 3
  const maxChars = opts.maxChars || 1200
  const timeout = opts.timeoutMs || 8000
  const t0 = Date.now()

  // 优先常驻检索服务（0.5s 冷启动已消除）；失败才 fallback child_process
  const server = opts.server || process.env.CTX_RECALL_SERVER || 'http://127.0.0.1:8093'
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), Math.min(timeout, 10000))
    const resp = await fetch(server + '/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: String(query).slice(0, 400), limit, snippet: 300 }),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    if (resp.ok) {
      const r = await resp.json()
      if (r.ok && r.text) {
        let text = r.text
        if (text.length > maxChars) text = text.slice(0, maxChars) + '\n（已截断）'
        return { text, hits: r.hits, ms: r.ms || (Date.now() - t0), via: 'server' }
      }
    }
  } catch { /* 常驻服务不可用 → fallback */ }

  try {
    const out = execFileSync(PY, [SCRIPT, 'search', String(query).slice(0, 400),
      '--limit', String(limit), '--snippet', '300',
      ...(opts.db ? ['--db', opts.db] : [])], {
      encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1024 * 1024,
    })
    const lines = String(out).split('\n')
    const blocks = []
    let cur = []
    for (const l of lines) {
      if (l.startsWith('--- [')) {
        if (cur.length) blocks.push(cur.join('\n'))
        cur = [l]
      } else if (cur.length && l.trim()) cur.push(l)
    }
    if (cur.length) blocks.push(cur.join('\n'))
    if (!blocks.length) return null
    let text = '[harness 外部记忆 · 历史相关片段，仅供参考]\n' + blocks.slice(0, limit).join('\n\n')
    if (text.length > maxChars) text = text.slice(0, maxChars) + '\n（已截断）'
    return { text, hits: blocks.length, ms: Date.now() - t0 }
  } catch {
    return null   // 检索失败 fail-open，不阻断会话
  }
}
