/**
 * static_prefetch.mjs — 确定性静态预取摘要（2026-12-01 实验原型）
 *
 * 不做"预测 35B 想读什么"，而是对用户上下文里显式提到的已知文件，
 * 预先生成"文件名 + 关键标签"摘要（不展开全文），避免重复读取。
 *
 * 设计约束（SpecAgent 消融：预测块 3 个最优，12 个反降）：
 *   - 最多 3 个文件的摘要
 *   - 摘要 ≤ 200 token
 *   - 只摘要，不展开全文——35B 显式 read 才展开
 *   - 用 mtime 失效
 */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const MAX_FILES = 3
const MAX_SUMMARY_CHARS = 800

// 已知"高频重复读"文件 → 摘要提取器
const SUMMARIZERS = {
  'critbank.json': (p) => {
    const arr = JSON.parse(readFileSync(p, 'utf-8'))
    if (!Array.isArray(arr)) return ''
    return arr.slice(0, 10).map((x) => {
      // 兼容两版结构：新版 tags/lesson，旧版 symptom/countermeasure
      const tags = Array.isArray(x.tags) ? x.tags.slice(0, 3).join('/')
        : String(x.symptom || '').slice(0, 24)
      const lesson = String(x.lesson || x.countermeasure || '').slice(0, 40)
      return x.id + ' [' + tags + '] ' + lesson
    }).join('\n')
  },
}

/** 从用户文本里检测显式提到的已知文件
 *  @returns {Array<{path:string, summary:string, mtime:number}>}
 */
export function buildPrefetch(text, opts = {}) {
  if (!text || typeof text !== 'string') return []
  const roots = opts.roots || [
    'D:/Brain/workspace/bench',
    'D:/Brain/publish/dsh-behavior-guard/config',
  ]
  const out = []
  for (const [name, summarizer] of Object.entries(SUMMARIZERS)) {
    if (out.length >= MAX_FILES) break
    // 只匹配用户显式提到的文件名，不猜
    if (!text.toLowerCase().includes(name.toLowerCase())) continue
    for (const root of roots) {
      const p = path.join(root, name)
      try {
        const st = statSync(p)
        const summary = summarizer(p)
        if (!summary) continue
        out.push({
          path: p,
          summary: summary.slice(0, MAX_SUMMARY_CHARS),
          mtime: st.mtimeMs,
        })
        break
      } catch { /* 文件不存在 → 跳过 */ }
    }
  }
  return out
}

/** 格式化为注入文本（短、明确"这是摘要不是全文"）*/
export function formatPrefetch(items) {
  if (!items?.length) return ''
  const lines = items.map((it) =>
    '【预取摘要 · ' + path.basename(it.path) + '（非全文，需细节请 read）】\n' + it.summary)
  return lines.join('\n\n').slice(0, MAX_SUMMARY_CHARS * MAX_FILES + 200)
}
