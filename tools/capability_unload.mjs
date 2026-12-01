/**
 * capability_unload —— 工具面作为"能力卸载"突破点（2026-12-01）
 *
 * 核心洞察（dsh 源码 dsh-tools/src/index.ts:162）：
 *   ctx.tools.restrict({deny:[...]}) 在 scoped context（agent.ctx）把工具从模型可见面移除。
 *   模型看不到 = 该能力归零 —— 这是比"改 package.json bundles 卸载插件"更细粒度的卸载：
 *     - 粒度：单个工具（能力），不是整个插件包
 *     - 可逆：返回 disposer，调用即恢复
 *     - 动态：可按会话/任务类型决定卸哪些
 *
 * 本轮用途：卸载原生 read/edit/write/glob/grep（已被 smart_* 工具替代，原生无价值）。
 * 用 deny 而非 allow 白名单——避免 allow 漏列工具 / 未知工具名抛错（源码 :176 unknown 检查）。
 */

// 被 smart_* 完全替代的原生工具——从模型工具面卸载
export const UNLOAD_NATIVE = ['read', 'edit', 'write', 'glob', 'grep']

/**
 * 在 agent 的 scoped ctx 上卸载指定工具。
 * @param agentCtx agent.ctx（必须是 scoped context；全局 ctx 会抛错，源码 :163）
 * @param tools 要卸载的全局工具名
 * @returns {ok, applied, reason, dispose}
 */
export function unloadCapabilities(agentCtx, tools, opts = {}) {
  const result = { ok: false, applied: false, reason: '', dispose: null }
  if (!agentCtx?.tools?.restrict) {
    result.reason = 'no scoped tools.restrict'
    return result
  }
  try {
    const disposer = agentCtx.tools.restrict({ deny: tools })
    result.ok = true
    result.applied = true
    result.dispose = disposer
    opts.trace?.({ ts: new Date().toISOString(), kind: 'capability_unloaded',
      deny: tools, sid: opts.sid || '' })
  } catch (e) {
    result.reason = String(e).slice(0, 160)
    opts.trace?.({ ts: new Date().toISOString(), kind: 'capability_unload_failed',
      deny: tools, error: result.reason, sid: opts.sid || '' })
  }
  return result
}
