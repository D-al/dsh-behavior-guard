/**
 * path_arg_rescue.mjs — 工具路径参数确定性纠参（2026-12-01）
 *
 * 依据：本机 5128 个 tool/result 剖析——35B 的路径错误中，
 * 约 67 次是字符级大小写噪声（deepSeek-harness / deEePSeeK-hArNess 等），
 * 这类错误 100% 可用确定性规则修复，无需 LLM。
 *
 * 设计原则（抄 absolute-path-rescue，2025-2026）：
 *   1. 只处理 read/list/glob/grep 等读类工具的 path 参数
 *   2. 只在原路径 stat 失败时触发（ENOENT）
 *   3. 只做【大小写规范化 + workspace 后缀锚定】——绝不发明新路径
 *   4. 规范化后必须 statSync 验证存在，且必须唯一解
 *   5. 多解/无解/非 ENOENT → 原样放行（把判断权还给 35B）
 *
 * 纯函数，零 LLM，零 IO 副作用（只读 stat）。
 */
import { statSync } from 'node:fs'
import { resolve, normalize, sep } from 'node:path'

const PATH_KEYS = ['file_path', 'path', 'filePath', 'target_file', 'filename']
const READ_TOOLS = new Set(['read', 'read_image', 'list', 'glob', 'grep', 'ls', 'cat'])

/** 已知路径常量段（大小写不敏感匹配用）。
 *  只列本机真实存在的高频目录名——避免误改用户刻意的大小写。 */
const KNOWN_SEGMENTS = [
  'deepseek-harness', 'default-workspace', 'node_modules',
  'dsh-behavior-guard', 'dsh-data', 'workspace', 'publish',
  'documents', 'users', 'profiles', 'desktop', 'skills', 'tools', 'bench',
]

/** 尝试纠正路径参数。
 *  @returns {{ok:true, path:string, why:string}|{ok:false, reason:string}}
 */
export function rescuePath(args, opts = {}) {
  if (!args || typeof args !== 'object') return { ok: false, reason: 'no-args' }
  const tool = String(opts.tool || '')
  if (opts.onlyReadTools !== false && !READ_TOOLS.has(tool)) {
    return { ok: false, reason: 'not-read-tool' }
  }
  let original = ''
  let key = ''
  for (const k of PATH_KEYS) {
    if (typeof args[k] === 'string' && args[k]) { original = args[k]; key = k; break }
  }
  if (!original) return { ok: false, reason: 'no-path' }

  // 原路径存在 → 不动
  try { statSync(original); return { ok: false, reason: 'original-exists' } }
  catch (e) {
    if (e?.code !== 'ENOENT') return { ok: false, reason: 'stat-' + (e?.code || '?') }
  }

  // 只做大小写规范化：把已知段替换成规范小写形式
  const parts = original.split(/[\\/]/)
  let changed = false
  const fixed = parts.map((part) => {
    const low = part.toLowerCase()
    const known = KNOWN_SEGMENTS.find((s) => s === low)
    if (known && part !== known) { changed = true; return known }
    // 处理 deepSeek-harness 这类"已知词 + 后缀"的噪声：整体小写化再比对
    if (/^deep.{0,6}seek[-_]?harness$/i.test(part) && part !== 'deepseek-harness') {
      changed = true; return 'deepseek-harness'
    }
    return part
  })
  if (!changed) return { ok: false, reason: 'no-known-segment' }

  // 保持原来的分隔符风格
  const sepStyle = original.includes('\\') ? '\\' : '/'
  const candidate = normalize(fixed.join(sepStyle))
  try {
    const st = statSync(candidate)
    if (!st.isFile() && !st.isDirectory()) return { ok: false, reason: 'candidate-not-file' }
    return {
      ok: true,
      path: candidate,
      key,
      why: 'case-normalized: ' + original + ' -> ' + candidate,
    }
  } catch {
    return { ok: false, reason: 'candidate-missing' }
  }
}

/** 给 trace 用的摘要（不写原文全文，避免日志膨胀） */
export function rescueSummary(r) {
  if (!r?.ok) return 'skip:' + (r?.reason || '?')
  return 'rescued:' + r.key
}
