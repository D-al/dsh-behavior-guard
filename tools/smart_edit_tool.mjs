/**
 * smart_edit —— 工具侧定位的 edit（2026-12-01）
 *
 * 本机数据：145 次 edit 中 21 次（14.5%）因 old_string 不匹配失败；
 * 11/21 是长文本（>200 字符），事后模糊匹配救援率仅 14%（相似度中位数 0.30）。
 * 结论：不能让 35B 逐字复述原文——让它给「行号 / symbol / 前缀」定位器，
 * 工具侧从真实文件取原文，再执行替换。模型全程不碰 old_string 字面量。
 *
 * 定位方式（按可靠性排序）：
 *   1. start_line/end_line —— smart_read 输出自带行号，最可靠，一次成功
 *   2. symbol             —— 词边界定位函数/变量，自动取函数体
 *   3. prefix             —— 首行前缀锚点
 *   4. old_string         —— 兼容模式：精确匹配（模型坚持给原文时）
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { anchorPath } from './smart_read_tool.mjs'
import { resolveLocator } from './locator_resolver.mjs'

function buildLocator(args) {
  if (args.start_line !== undefined && args.start_line !== null && args.start_line !== '') {
    return { start: Number(args.start_line),
      end: args.end_line === undefined || args.end_line === null || args.end_line === ''
        ? Number(args.start_line) : Number(args.end_line) }
  }
  if (args.symbol) return { symbol: String(args.symbol) }
  if (args.prefix) return { prefix: String(args.prefix) }
  if (args.old_string) return { __exact: String(args.old_string) }
  return null
}

export function makeSmartEditTool(opts = {}) {
  const maxChars = opts.maxChars ?? 8000
  return {
    name: 'smart_edit',
    description: 'Edit a file by LINE NUMBER (recommended) or symbol/prefix — never retype old text. '
      + 'Use the line numbers shown by smart_read. Provides the exact old text from the real file automatically, '
      + 'so long or quoted blocks are handled reliably in one call.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'File path or unique filename (auto-resolved).' },
        start_line: { type: 'number', description: '1-based line to replace (from smart_read output). RECOMMENDED.' },
        end_line: { type: 'number', description: 'Last line to replace, inclusive. Defaults to start_line.' },
        symbol: { type: 'string', description: 'Function/variable name to locate (alternative to line number).' },
        prefix: { type: 'string', description: 'First-line prefix to locate (alternative to line number).' },
        old_string: { type: 'string', description: 'DISCOURAGED — only for short unique strings (<200 chars). For long/quoted/multiline text, use start_line instead: the tool reads exact text from the real file for you.' },
        new_string: { type: 'string', description: 'Replacement text.' },
      },
      required: ['file_path', 'new_string'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          ok: { type: 'boolean' },
          message: { type: 'string' },
          oldPreview: { type: 'string' },
          locatorKind: { type: 'string' },
        },
        required: ['path', 'ok', 'message'],
      },
      render(args, value) {
        return [{ type: 'text', text: value.message || String(value) }]
      },
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      const fp = String(args.file_path || '')
      const r = anchorPath(fp)
      if (!r.ok) {
        return { path: fp, ok: false, locatorKind: 'none',
          message: 'Error: 找不到文件 ' + fp + (r.reason === 'ambiguous' ? '（文件名不唯一，请给完整路径）' : '') }
      }
      const newStr = String(args.new_string ?? '')
      const locator = buildLocator(args)
      if (!locator) {
        return { path: r.path, ok: false, locatorKind: 'none',
          message: 'Error: 缺少定位信息。请用 start_line（推荐，来自 smart_read 的行号）、symbol 或 prefix，'
            + '不要复述原文。' }
      }

      let content
      try { content = readFileSync(r.path, 'utf-8') }
      catch (e) {
        return { path: r.path, ok: false, locatorKind: 'none', message: 'Error reading: ' + String(e).slice(0, 120) }
      }

      let oldStr
      let kind
      if (locator.__exact !== undefined) {
        // 2026-12-02 M2 意图结构化：历史 11/21 失败是长文本复述失真（>200字符）。
        // 超长 old_string 直接拒绝，强制模型改用 start_line 定位器（工具侧取原文）。
        if (locator.__exact.length > 200) {
          return { path: r.path, ok: false, locatorKind: 'old_string-too-long',
            message: 'Error: old_string 超过 200 字符——逐字复述长文本是已知失败主因（14.5%）。'
              + '请改用 start_line：先用 smart_read 看行号，再用 start_line/end_line 定位，'
              + '工具会从真实文件自动取原文，你不需要复述。' }
        }
        // 兼容：短原文精确匹配，多解/无解都拒绝（绝不模糊猜）
        oldStr = locator.__exact
        const hits = content.split(oldStr).length - 1
        if (hits === 0) return { path: r.path, ok: false, locatorKind: 'old_string',
          message: 'Error: old_string 在文件中找不到（可能抄错）。强烈建议改用 start_line 定位。' }
        if (hits > 1) return { path: r.path, ok: false, locatorKind: 'old_string',
          message: 'Error: old_string 命中 ' + hits + ' 处，不唯一。请用 start_line 定位。' }
        kind = 'old_string'
      } else {
        const lr = resolveLocator(r.path, locator, { maxChars, acceptFirst: false })
        if (!lr.ok) {
          const hint = lr.reason === 'ambiguous'
            ? '命中多处：' + (lr.candidates || []).join(', ') + '。请用 start_line 精确定位。'
            : '定位失败（' + lr.reason + '）。请用 smart_read 看行号后用 start_line。'
          return { path: r.path, ok: false, locatorKind: JSON.stringify(locator).slice(0, 80),
            message: 'Error: ' + hint }
        }
        oldStr = lr.old_string
        kind = lr.meta.kind
      }

      // 二次校验：取到的原文必须在文件里唯一出现（防止误替换）
      const hits = content.split(oldStr).length - 1
      if (hits !== 1) {
        return { path: r.path, ok: false, locatorKind: kind,
          message: 'Error: 定位到的原文在文件中出现 ' + hits + ' 次（非唯一），已拒绝替换。请缩小范围。' }
      }
      try {
        writeFileSync(r.path, content.replace(oldStr, newStr), 'utf-8')
      } catch (e) {
        return { path: r.path, ok: false, locatorKind: kind, message: 'Error writing: ' + String(e).slice(0, 120) }
      }
      opts.trace?.({ ts: new Date().toISOString(), kind: 'smart_edit', from: fp.slice(0, 60),
        to: r.path, locatorKind: kind, oldLen: oldStr.length, newLen: newStr.length })
      return { path: r.path, ok: true, locatorKind: kind,
        oldPreview: oldStr.slice(0, 100),
        message: '编辑成功（定位方式：' + kind + '，替换 ' + oldStr.length + ' 字符 → '
          + newStr.length + ' 字符）。原文预览：' + JSON.stringify(oldStr.slice(0, 80)) }
    },
  }
}
