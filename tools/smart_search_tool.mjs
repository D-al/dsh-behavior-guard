/**
 * smart_glob / smart_grep —— 工具侧路径锚定的搜索工具（2026-12-01）
 *
 * 原生 glob/grep 走 ripgrep；本实现用 node:fs 递归，换取：
 *   1) 路径锚定：path 参数写错时按 basename 锚定到白名单根目录
 *   2) 零外部依赖：不假设 ctx.subprocess / 打包的 rg 可用
 * 安全：只在 WRITE_ROOTS 白名单内遍历，绝不扫全盘。
 */
import { readdirSync, statSync, readFileSync } from 'node:fs'
import path from 'node:path'

const SEARCH_ROOTS = [
  'D:/Brain/workspace/bench',
  'D:/Brain/dsh-data/profiles/desktop',
  'D:/Brain/publish/dsh-behavior-guard',
]

function norm(p) { return String(p || '').replace(/\\/g, '/') }

function isUnderRoot(p) {
  const abs = path.resolve(norm(p)).replace(/\\/g, '/')
  return SEARCH_ROOTS.some((r) => abs.toLowerCase() === r.toLowerCase() || abs.toLowerCase().startsWith(r.toLowerCase() + '/'))
}

function anchorDir(raw) {
  const p = norm(raw).trim()
  if (!p) return { ok: true, path: SEARCH_ROOTS[0] }
  try { if (statSync(p).isDirectory() || statSync(p).isFile()) return { ok: true, path: p } } catch { /* 继续 */ }
  // basename 锚定：在白名单根目录下一层找同名文件或目录
  const name = p.split('/').filter(Boolean).pop() || ''
  const candidates = [name]
  // 35B 常见错误：给目录名加 -wrong/-old/-copy 后缀（或首字母大小写噪声）
  const stripped = name.replace(/-(wrong|old|copy|new|test|bak)$/i, '')
  if (stripped && stripped !== name) candidates.push(stripped)
  for (const nm of candidates) {
    const hits = []
    // ① SEARCH_ROOTS 本身（basename 匹配）
    for (const root of SEARCH_ROOTS) {
      if ((root.split('/').pop() || '').toLowerCase() === nm.toLowerCase()) hits.push(root)
    }
    // ② SEARCH_ROOTS 的直接子级
    for (const root of SEARCH_ROOTS) {
      const cand = path.join(root, nm).replace(/\\/g, '/')
      try {
        const st = statSync(cand)
        if (st.isDirectory() || st.isFile()) hits.push(cand)
      } catch { /* next */ }
    }
    const uniq = [...new Set(hits)]
    if (uniq.length === 1) return { ok: true, path: uniq[0], anchored: true }
    if (uniq.length > 1) return { ok: false, reason: 'ambiguous', candidates: uniq }
  }
  return { ok: false, reason: 'no-path' }
}

/** glob → 正则（支持 ** / * / ? / {a,b}；单段 * 匹配 basename 任意深度） */
function globToRe(glob) {
  let g = norm(glob).trim()
  let escaped = ''
  for (let i = 0; i < g.length; i++) {
    const c = g[i]
    if (c === '*' && g[i + 1] === '*') {
      i++
      if (g[i + 1] === '/') { i++; escaped += '(?:.*/)?' }
      else escaped += '.*'
    } else if (c === '*') escaped += '[^/]*'
    else if (c === '?') escaped += '[^/]'
    else if (c === '{') {
      const j = g.indexOf('}', i)
      if (j > i) { escaped += '(?:' + g.slice(i + 1, j).split(',').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'; i = j }
      else escaped += '\\{'
    } else escaped += c.replace(/[.+^$|()[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + escaped + '$')
}

function walk(root, opts, out, depth = 0) {
  if (out.length >= (opts.maxResults || 100) || depth > 12) return
  let names = []
  try { names = readdirSync(root) } catch { return }
  for (const n of names) {
    if (out.length >= (opts.maxResults || 100)) break
    if (['.git', 'node_modules', '.svn'].includes(n)) continue
    const p = path.join(root, n).replace(/\\/g, '/')
    let st
    try { st = statSync(p) } catch { continue }
    if (st.isDirectory()) walk(p, opts, out, depth + 1)
    else if (st.isFile()) out.push(p)
  }
}

export function makeSmartGlobTool(opts = {}) {
  return {
    name: 'smart_glob',
    description: 'Find files matching a glob pattern (e.g. "**/*.ts", "*.json"). '
      + 'Searches the workspace; accepts exact or misspelled directory paths (auto-anchored).',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern. A pattern without "/" matches the basename at any depth.' },
        path: { type: 'string', description: 'Directory to search. Defaults to the workspace.' },
      },
      required: ['pattern'],
    },
    output: {
      schema: { type: 'object', properties: { root: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } } }, required: ['root', 'paths'] },
      render(args, value) { return [{ type: 'text', text: (value.paths || []).join('\n') || '(no matches)' }] },
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const a = anchorDir(args.path)
      if (!a.ok) return { root: args.path || '', paths: [], error: 'Error: 找不到目录 ' + args.path }
      if (!isUnderRoot(a.path)) return { root: a.path, paths: [], error: 'Error: 目录不在允许的工作区内' }
      const re = globToRe(args.pattern || '')
      const all = []
      walk(a.path, { maxResults: opts.maxScan ?? 5000 }, all)
      const rootPrefix = norm(a.path).replace(/\/$/, '') + '/'
      const hits = all
        .map((p) => p.startsWith(rootPrefix) ? p.slice(rootPrefix.length) : p)
        .filter((rel) => re.test(rel) || (args.pattern && !args.pattern.includes('/') && re.test(rel.split('/').pop() || '')))
        .slice(0, opts.maxResults ?? 100)
      opts.trace?.({ ts: new Date().toISOString(), kind: 'smart_glob', pattern: args.pattern, root: a.path, hits: hits.length })
      return { root: a.path, paths: hits, anchored: !!a.anchored }
    },
  }
}

export function makeSmartGrepTool(opts = {}) {
  return {
    name: 'smart_grep',
    description: 'Search file contents with a regular expression. Returns matching lines with line numbers. '
      + 'Accepts exact or misspelled file/directory paths (auto-anchored).',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression to search for.' },
        path: { type: 'string', description: 'File or directory to search. Defaults to the workspace.' },
        include: { type: 'string', description: 'Optional glob filter for filenames (e.g. "*.mjs").' },
      },
      required: ['pattern'],
    },
    output: {
      schema: {
        type: 'object',
        properties: { matches: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, lineNumber: { type: 'integer' }, line: { type: 'string' } }, required: ['path', 'lineNumber', 'line'] } } },
        required: ['matches'],
      },
      render(args, value) {
        const text = (value.matches || []).map((m) => m.path + ':' + m.lineNumber + ': ' + m.line).join('\n')
        return [{ type: 'text', text: text || '(no matches)' }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const a = anchorDir(args.path)
      if (!a.ok) return { matches: [], error: 'Error: 找不到路径 ' + args.path }
      if (!isUnderRoot(a.path)) return { matches: [], error: 'Error: 路径不在允许的工作区内' }
      let re
      try { re = new RegExp(args.pattern || '') } catch (e) { return { matches: [], error: 'Error: 正则无效 ' + String(e).slice(0, 80) } }
      const incRe = args.include ? globToRe(args.include) : null
      const all = []
      try {
        if (statSync(a.path).isFile()) all.push(a.path)
        else walk(a.path, { maxResults: opts.maxScan ?? 5000 }, all)
      } catch { /* ignore */ }
      const matches = []
      const rootPrefix = norm(a.path).replace(/\/$/, '') + '/'
      for (const p of all) {
        if (matches.length >= (opts.maxResults ?? 100)) break
        if (incRe && !incRe.test(p.split('/').pop() || '')) continue
        let txt
        try { txt = readFileSync(p, 'utf-8') } catch { continue }
        const lines = txt.split('\n')
        for (let i = 0; i < lines.length && matches.length < (opts.maxResults ?? 100); i++) {
          if (re.test(lines[i])) {
            matches.push({ path: p.startsWith(rootPrefix) ? p.slice(rootPrefix.length) : p,
              lineNumber: i + 1, line: lines[i].slice(0, 300) })
          }
        }
      }
      opts.trace?.({ ts: new Date().toISOString(), kind: 'smart_grep', pattern: args.pattern, root: a.path, hits: matches.length })
      return { matches, anchored: !!a.anchored }
    },
  }
}
