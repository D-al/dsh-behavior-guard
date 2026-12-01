/**
 * tool_surface.mjs — 工具面替换（2026-12-01）
 *
 * 用户定调："把我们改造好的工具放进去，把不好用的工具拿出来"。
 * 用 ctx.tools.restrict({allow}) 把原生 read 换成 smart_read：
 *   - 注册 smart_read（工具侧 basename 锚定，一次成功）
 *   - allow = 原工具面 - read + smart_read
 * 只在会话首次应用一次，全程 trace，失败静默 fail-open。
 */
import { makeSmartReadTool } from './smart_read_tool.mjs'

const BASE_ALLOW = ['read', 'pwsh', 'edit', 'glob', 'grep', 'write', 'todo_write', 'present']

/** 注册 smart_read 并替换工具面。
 *  @returns {{applied:boolean, reason?:string, allow?:string[]}}
 */
export function applySmartToolSurface(agent, state, trace) {
  if (!agent?.ctx?.tools) return { applied: false, reason: 'no tools service' }
  if (state.smartToolSurfaceApplied) return { applied: false, reason: 'already applied' }
  state.smartToolSurfaceApplied = true

  const tools = agent.ctx.tools
  try {
    // 1) 注册改造工具（重复注册会抛错，视为已应用）
    const def = makeSmartReadTool({ trace, maxChars: 20000 })
    if (typeof tools.register === 'function') {
      tools.register(def)
    } else {
      return { applied: false, reason: 'tools.register unavailable' }
    }
  } catch (e) {
    return { applied: false, reason: 'register failed: ' + String(e).slice(0, 80) }
  }

  // 2) 工具面替换：原 allow 里 read -> smart_read
  try {
    if (typeof tools.restrict !== 'function') {
      return { applied: false, reason: 'tools.restrict unavailable' }
    }
    // 若 dynamic pool 已应用过，取其 allow；否则用基础集
    const prev = Array.isArray(state.toolPoolAllow) ? state.toolPoolAllow : BASE_ALLOW
    const allow = prev.map((t) => t === 'read' ? 'smart_read' : t)
    if (!allow.includes('smart_read')) allow.push('smart_read')
    tools.restrict({ allow })
    trace?.({ ts: new Date().toISOString(), kind: 'tool_surface_smart',
      removed: ['read'], added: ['smart_read'], allow })
    return { applied: true, allow }
  } catch (e) {
    return { applied: false, reason: 'restrict failed: ' + String(e).slice(0, 80) }
  }
}
