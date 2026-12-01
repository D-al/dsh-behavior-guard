/**
 * smart_write —— 工具侧路径锚定的 write（2026-12-01）
 *
 * write 与 read/edit 不同：目标文件通常【不存在】（新建），所以不能要求
 * "锚定到已存在文件"。策略：
 *   - 绝对路径存在 → 原样（覆盖）
 *   - 绝对路径不存在 → 检查父目录在白名单根内 → 允许创建
 *   - 裸文件名/错误前缀 → basename 锚定到唯一已存在文件（覆盖场景）
 *   - 解析不出 → 明确报错，要求给工作区内的完整路径
 */
import { dirname, resolve } from 'node:path'
import { writeFileSync, readFileSync, statSync } from 'node:fs'
import { anchorPath } from './smart_read_tool.mjs'

const WRITE_ROOTS = [
  'D:/Brain/workspace/bench',
  'D:/Brain/dsh-data/profiles/desktop',
  'D:/Brain/publish/dsh-behavior-guard',
]

function isUnderRoot(p) {
  const abs = resolve(p.replace(/\\/g, '/')).replace(/\\/g, '/')
  return WRITE_ROOTS.some((root) => abs.toLowerCase().startsWith(root.toLowerCase() + '/'))
}

export function makeSmartWriteTool(opts = {}) {
  return {
    name: 'smart_write',
    description: 'Create or overwrite a text file. Accepts absolute paths within the workspace, '
      + 'or a unique existing filename to overwrite. Paths outside the workspace are rejected.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path inside workspace, or unique existing filename.' },
        content: { type: 'string', description: 'Full file content to write.' },
      },
      required: ['file_path', 'content'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' }, created: { type: 'boolean' }, message: { type: 'string' },
        },
        required: ['path', 'message'],
      },
      render(args, value) { return [{ type: 'text', text: value.message || String(value) }] },
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      const fp = String(args.file_path || '').trim()
      const content = String(args.content ?? '')
      if (!fp) return { path: '', created: false, message: 'Error: file_path 为空' }

      let target = null
      let anchored = false
      // 1) 原路径是绝对路径
      if (/^[A-Za-z]:/.test(fp)) {
        try { if (statSync(fp).isFile()) target = fp } catch { /* 不存在 → 校验父目录 */ }
        if (!target) {
          if (!isUnderRoot(fp)) {
            return { path: fp, created: false,
              message: 'Error: 新文件路径不在允许的工作区内。请用 ' + WRITE_ROOTS[0] + ' 下的路径。' }
          }
          target = fp
        }
      } else {
        // 2) 相对/裸文件名 → 锚定到唯一已存在文件
        const r = anchorPath(fp)
        if (!r.ok) {
          return { path: fp, created: false,
            message: 'Error: ' + (r.reason === 'ambiguous' ? '文件名不唯一，请用完整路径' : '找不到文件') + '：' + fp }
        }
        target = r.path
        anchored = !!r.anchored
      }

      const existed = (() => { try { return statSync(target).isFile() } catch { return false } })()
      try {
        writeFileSync(target, content, 'utf-8')
      } catch (e) {
        return { path: target, created: false, message: 'Error writing: ' + String(e).slice(0, 120) }
      }
      opts.trace?.({ ts: new Date().toISOString(), kind: 'smart_write', from: fp.slice(0, 60),
        to: target, anchored, created: !existed })
      return { path: target, created: !existed,
        message: (existed ? '覆盖成功' : '创建成功') + '：' + target + '（' + content.length + ' 字符）'
          + (anchored ? ' [路径已锚定]' : '') }
    },
  }
}
