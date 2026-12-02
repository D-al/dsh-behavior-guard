/**
 * context_live_archive.mjs — 实时上下文归档（2026-12-02）
 *
 * 无限上下文的数据流入口：在工具结果产生时（post-execute）同步 append 到 JSONL。
 * 为什么不直接写 SQLite：Node 侧无 better-sqlite3；append 一行 JSON 零依赖、零阻塞。
 * Python 侧 context_archive.py 定期把 JSONL 扫进 SQLite + FTS5 + 向量。
 *
 * 关键：这是 **append-only**，不碰历史消息 → 零 KV 后缀税。
 * 归档内容：tool/result 正文（截断 20K 字符）+ sid + tool + step + 时间。
 * 不归档：assistant reasoning（一次性念头，context rot 来源）。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const DEFAULT_PATH = 'D:/Brain/dsh-data/context_live.jsonl'

export function createLiveArchive(opts = {}) {
  const path = opts.path || DEFAULT_PATH
  const maxChars = opts.maxChars || 20000
  const enabled = opts.enabled !== false
  try { mkdirSync(dirname(path), { recursive: true }) } catch { /* ignore */ }

  return {
    path,
    /** 归档一次工具结果；失败静默（归档不能影响主流程） */
    record(exec, result) {
      if (!enabled || !exec || !result) return false
      try {
        const msg = result.value?.content ?? result.content
        let text = ''
        if (typeof msg === 'string') text = msg
        else if (Array.isArray(msg)) {
          text = msg.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n')
        }
        if (!text || text.length < 8) return false
        const row = {
          ts: new Date().toISOString(),
          sid: String(exec.agent?.session?.id || ''),
          tool: String(exec.name || ''),
          step: Number(exec.agent?.session?.step || 0),
          isError: result.isError === true,
          text: text.slice(0, maxChars),
        }
        appendFileSync(path, JSON.stringify(row) + '\n', 'utf8')
        return true
      } catch { return false }
    },
  }
}
