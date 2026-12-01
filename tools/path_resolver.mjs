/**
 * path_resolver.mjs — L1/L2 路径引用解析（2026-12-01）
 *
 * 目标：35B 不再手打绝对路径，改为输出 basename 或 @file: 引用；
 * 本模块用「热点父目录索引 + basename 锚定 + stat 唯一性验证」解析成真实路径。
 *
 * 本机数据依据：排除 A/B 测试后 124 次真实路径失败中，
 * 57 次（46%）可用 basename + 热点父目录直接定位到真实文件。
 * 成功路径 Top1 = D:/Brain/workspace/bench（380 次），前 8 个父目录覆盖绝大多数。
 *
 * 铁律（抄 path_fuzzy.mjs）：只产出建议 + stat 验证，绝不发明路径。
 * 多解 → 返回候选列表，交给上层 deny reason 回问 35B。
 */
import { statSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { suggestPaths, hasClearWinner } from './path_fuzzy.mjs'

/** 热点父目录（来自本机 2413 次 read 调用的真实分布） */
export const HOT_PARENTS = [
  'D:/Brain/workspace/bench',
  'D:/Brain/dsh-data/profiles/desktop',
  'D:/Brain/dsh-data/profiles/desktop/node_modules/dsh-hardware-monitor',
  'C:/Users/Ad/Documents/deepseek-harness/default-workspace',
  'D:/Brain/publish/dsh-behavior-guard',
  'D:/Brain/publish/dsh-behavior-guard/tools',
  'D:/Brain/workspace/default-workspace/hardware-monitor-plugin',
  'D:/SearXNG/searx',
]

/** 安全边界：只允许这些根下的路径 */
const ALLOW_ROOTS = ['D:/Brain', 'C:/Users/Ad/Documents/deepseek-harness', 'D:/SearXNG']

let _index = null
let _indexBuiltAt = 0
const INDEX_TTL_MS = 5 * 60 * 1000

/** 建/刷新索引：热点目录下的一层文件（不递归，控制成本） */
export function buildIndex(opts = {}) {
  const now = Date.now()
  if (_index && !opts.force && now - _indexBuiltAt < INDEX_TTL_MS) return _index
  const map = new Map()  // basename -> [absPath]
  const roots = opts.parents || HOT_PARENTS
  for (const root of roots) {
    let names = []
    try { names = readdirSync(root) } catch { continue }
    for (const n of names) {
      const p = path.join(root, n).replace(/\\/g, '/')
      try {
        if (!statSync(p).isFile()) continue
      } catch { continue }
      if (!map.has(n)) map.set(n, [])
      map.get(n).push(p)
    }
  }
  _index = map
  _indexBuiltAt = now
  return map
}

function inSandbox(p) {
  const s = String(p || '').replace(/\\/g, '/')
  return ALLOW_ROOTS.some((r) => s === r || s.startsWith(r + '/'))
}

/**
 * 解析路径参数。
 * @returns {{ok:true, path:string, confidence:string, why:string}
 *          |{ok:false, reason:string, candidates?:string[]}}
 */
export function resolvePath(raw, opts = {}) {
  const original = String(raw || '').trim()
  if (!original) return { ok: false, reason: 'empty' }

  // 1) 绝对路径且确实存在 → 原样用。
  //    相对路径绝不能在这里 stat：harness 进程 cwd 与 dsh 会话 cwd 不同，
  //    实测 'bench/critbank.json' 在 harness cwd 下存在但在会话 cwd 下不存在 → 误判。
  const isAbs = /^[A-Za-z]:/.test(original) || original.startsWith('/')
  if (isAbs) {
    try {
      const st = statSync(original)
      if (st.isFile() || st.isDirectory()) {
        return { ok: true, path: original, confidence: 'direct', why: '原路径存在' }
      }
    } catch { /* 继续解析 */ }
  }

  if (!inSandbox(original) && !opts.allowOutside) {
    // 不在沙箱根下：仍尝试 basename 解析（35B 常写出 D:/publish/... 这种丢段路径）
  }

  // 2) 提取 basename，去掉 @file: 前缀
  let name = original.replace(/\\/g, '/').split('/').pop() || ''
  name = name.replace(/^@file:/i, '').replace(/^file:\/\//i, '')
  if (!name || name === '.' || name === '..') return { ok: false, reason: 'no-basename' }

  // 3) 索引查 basename
  const index = buildIndex(opts)
  let candidates = index.get(name) || []

  // 4) 索引没命中 → 只接受【大小写差异】的精确匹配，绝不模糊猜测
  //    实测教训：threshold 0.82 的模糊匹配把 probe_nope.txt 错配到 probe-a.txt，
  //    读到错文件比报错更危险。大小写不敏感是 Windows 语义，安全；字形相似不是。
  if (!candidates.length) {
    const lname = name.toLowerCase()
    for (const [k, arr] of index) {
      if (k.toLowerCase() === lname) candidates.push(...arr)
    }
  }
  if (!candidates.length) return { ok: false, reason: 'no-candidate' }

  // 5) stat 验证（候选必须真实存在）
  const verified = candidates.filter((p) => {
    try { return statSync(p).isFile() } catch { return false }
  })
  if (!verified.length) return { ok: false, reason: 'candidate-missing' }

  // 6) 唯一解 → 直接返回；多解 → 回问
  if (verified.length === 1) {
    return { ok: true, path: verified[0], confidence: 'unique', why: 'basename 唯一命中' }
  }
  const scored = suggestPaths(original, verified, { threshold: 0, limit: 5 })
  if (hasClearWinner(scored) && opts.acceptClearWinner) {
    return { ok: true, path: scored[0].path, confidence: 'clear-winner', why: '模糊匹配有明确赢家' }
  }
  return { ok: false, reason: 'ambiguous', candidates: scored.map((x) => x.path) }
}

export function formatDenyReason(r) {
  if (r.reason !== 'ambiguous') return '[harness] 路径无法解析：' + r.reason
  return '[harness] 路径不明确。你说的文件可能是：\n'
    + r.candidates.map((p, i) => '  ' + (i + 1) + '. ' + p).join('\n')
    + '\n请从上面选一个，用完整路径重试。'
}
