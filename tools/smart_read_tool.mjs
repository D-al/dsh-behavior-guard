/**
 * smart_read —— 工具面替换版 read（2026-12-01）
 *
 * 用户定调："工具适配模型，争取一次成功"。
 * 原生 read 遇到 35B 手打错的路径就报错；smart_read 在工具内部做
 * basename 锚定，一次调用就返回正确内容——模型无感知，零额外轮次。
 *
 * 注册为 dsh 工具（ctx.tools.register），通过工具面 allow 把原生 read
 * 换成 smart_read。只锚定【唯一存在】的文件，绝不发明路径。
 */
import { statSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const HOT_PARENTS = [
  'D:/Brain/workspace/bench',
  'D:/Brain/dsh-data/profiles/desktop',
  'D:/Brain/dsh-data/profiles/desktop/node_modules/dsh-hardware-monitor',
  'C:/Users/Ad/Documents/deepseek-harness/default-workspace',
  'D:/Brain/publish/dsh-behavior-guard',
  'D:/Brain/publish/dsh-behavior-guard/tools',
  'D:/Brain/workspace/default-workspace/hardware-monitor-plugin',
  'D:/SearXNG/searx',
]

let _index = null
function basenameIndex() {
  if (_index) return _index
  const m = new Map()
  for (const root of HOT_PARENTS) {
    let names = []
    try { names = readdirSync(root) } catch { continue }
    for (const n of names) {
      const p = path.join(root, n).replace(/\\/g, '/')
      try { if (!statSync(p).isFile()) continue } catch { continue }
      const k = n.toLowerCase()
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(p)
    }
  }
  _index = m
  return m
}

/** 锚定解析：原路径存在→原样；否则 basename 唯一命中→真实路径 */
export function anchorPath(raw, opts = {}) {
  const original = String(raw || '').trim()
  if (!original) return { ok: false, reason: 'empty' }
  // 绝对路径存在 → 直接读
  if (/^[A-Za-z]:/.test(original)) {
    try { if (statSync(original).isFile()) return { ok: true, path: original, anchored: false } }
    catch { /* 继续锚定 */ }
  }
  const name = (original.replace(/\\/g, '/').split('/').pop() || '')
    .replace(/^@file:/i, '').toLowerCase()
  if (!name || name === '.' || name === '..') return { ok: false, reason: 'no-basename' }
  const cands = basenameIndex().get(name) || []
  if (cands.length === 1) return { ok: true, path: cands[0], anchored: true }
  if (cands.length > 1) return { ok: false, reason: 'ambiguous', candidates: cands }
  return { ok: false, reason: 'not-found' }
}

/**
 * 构造 dsh 工具定义（裸对象，字段对齐 defineTool 返回结构）。
 * @param opts {trace, maxChars}
 */
export function makeSmartReadTool(opts = {}) {
  const maxChars = opts.maxChars ?? 20000
  return {
    name: 'smart_read',
    description: 'Read a UTF-8 text file. Accepts exact paths or just a filename — the tool resolves unique filenames automatically. Use offset/limit for a line range. Default detail=concise (long lines truncated); use detail=full for complete lines.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'File path or unique filename.' },
        offset: { type: 'number', description: '1-based first line. Defaults to 1.' },
        limit: { type: 'number', description: 'Max lines to return.' },
        detail: { type: 'string', enum: ['concise', 'full'], description: 'concise (default): truncate lines over maxLineChars; full: complete lines. Use full only when exact text needed.' },
      },
      required: ['file_path'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          anchored: { type: 'boolean' },
          content: { type: 'string' },
          totalLines: { type: 'number' },
          truncatedLines: { type: 'number' },
        },
        required: ['path', 'content'],
      },
      render(args, value) {
        return [{ type: 'text', text: value.content || String(value) }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const fp = String(args.file_path || '')
      const r = anchorPath(fp)
      if (!r.ok) {
        const reason = r.reason === 'ambiguous'
          ? '文件名不唯一，请用完整路径：\n' + (r.candidates || []).join('\n')
          : '找不到文件：' + fp
        return { path: fp, anchored: false, content: 'Error: ' + reason }
      }
      let content
      try {
        content = readFileSync(r.path, 'utf-8')
      } catch (e) {
        return { path: r.path, anchored: !!r.anchored, content: 'Error: ' + String(e).slice(0, 120) }
      }
      const lines = content.split('\n')
      const off = Math.max(1, Number(args.offset) || 1)
      const lim = Math.max(1, Number(args.limit) || 2000)
      const slice = lines.slice(off - 1, off - 1 + lim)
      // 2026-12-02 M3：concise 默认截断超长行（防上下文膨胀），full 保留完整原文
      const concise = String(args.detail || 'concise') !== 'full'
      const maxLine = opts.maxLineChars ?? 500
      const truncatedLines = slice.reduce((n, l) => n + (l.length > maxLine ? 1 : 0), 0)
      const rendered = slice.map((l, i) => {
        const text = concise && l.length > maxLine
          ? l.slice(0, maxLine) + '…[' + (l.length - maxLine) + ' chars truncated]'
          : l
        return (off + i) + ': ' + text
      }).join('\n')
      opts.trace?.({ ts: new Date().toISOString(), kind: 'smart_read',
        from: fp.slice(0, 60), to: r.path, anchored: !!r.anchored,
        detail: concise ? 'concise' : 'full', truncatedLines })
      return {
        path: r.path,
        anchored: !!r.anchored,
        totalLines: lines.length,
        content: rendered
          + (lines.length > off - 1 + slice.length ? '\n…[truncated]' : ''),
        ...(truncatedLines ? { truncatedLines } : {}),
      }
    },
  }
}
