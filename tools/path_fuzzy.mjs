// 路径 fuzzy 候选生成器（2026-11-30）
// 依据：Aider find_filename（basename 优先 + difflib 0.8）、dsh-fff（basename 双倍权重）、
//       Zenstory 铁律——只产出"建议"，绝不自动替换路径（相似路径可能属于另一个真实文件）。
// 纯函数、零 I/O，便于单测。

/** 归一化：小写、反斜杠转正斜杠、取 basename */
function norm(p) {
  return String(p || '').replace(/\\/g, '/').toLowerCase()
}
function basename(p) {
  const s = norm(p)
  const i = s.lastIndexOf('/')
  return i >= 0 ? s.slice(i + 1) : s
}

/** LCS 长度（用于相似度），短字符串 O(n*m) 可接受 */
function lcsLen(a, b) {
  if (!a.length || !b.length) return 0
  const prev = new Uint16Array(b.length + 1)
  const cur = new Uint16Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    cur[0] = 0
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    prev.set(cur)
  }
  return prev[b.length]
}

/** 相似度 0..1：LCS-based + basename 双倍权重 + 前缀奖励 */
export function similarity(query, candidate) {
  const q = norm(query), c = norm(candidate)
  if (!q || !c) return 0
  if (q === c) return 1

  const qb = basename(q), cb = basename(c)
  // basename 完全相等 → 高分（跨目录同名文件）
  if (qb && qb === cb) return 0.95
  // basename 一方包含另一方
  if (qb && cb && (qb.includes(cb) || cb.includes(qb))) {
    const ratio = Math.min(qb.length, cb.length) / Math.max(qb.length, cb.length)
    return 0.75 + 0.2 * ratio
  }

  // LCS 相似度，basename 权重 x2
  const fullLcs = lcsLen(q, c) / Math.max(q.length, c.length)
  const baseLcs = qb && cb ? lcsLen(qb, cb) / Math.max(qb.length, cb.length) : 0
  const score = fullLcs * 0.35 + baseLcs * 0.65

  // 前缀匹配奖励（Aider/fzf 的 bonus 思路）
  if (qb && cb && cb.startsWith(qb.slice(0, Math.min(4, qb.length)))) return Math.min(1, score + 0.1)
  return score
}

/**
 * 生成候选路径（只建议，不替换）。
 * @param {string} failedPath 失败的路径
 * @param {string[]} knownFiles 已知文件列表（来自 glob）
 * @param {object} opts { threshold=0.6, limit=5, parentHint='' }
 * @returns {{path:string, score:number}[]}
 */
export function suggestPaths(failedPath, knownFiles = [], opts = {}) {
  const threshold = opts.threshold ?? 0.6
  const limit = opts.limit ?? 5
  const parent = opts.parentHint || String(failedPath || '').replace(/[\\/][^\\/]*$/, '')

  const scored = []
  for (const f of knownFiles) {
    const s = similarity(failedPath, f)
    if (s < threshold) continue
    // 同目录加分（父目录提示优先）
    const fp = String(f).replace(/[\\/][^\\/]*$/, '')
    const dirBonus = parent && norm(fp) === norm(parent) ? 0.15 : 0
    scored.push({ path: String(f), score: Math.min(1, s + dirBonus) })
  }
  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return scored.slice(0, limit)
}

/** 判断候选是否有明确赢家（供调用方决定是否强提示） */
export function hasClearWinner(cands) {
  if (!cands.length) return false
  if (cands.length === 1) return cands[0].score >= 0.8
  return cands[0].score - cands[1].score >= 0.15 && cands[0].score >= 0.8
}
