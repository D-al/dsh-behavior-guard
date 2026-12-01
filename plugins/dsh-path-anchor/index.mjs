/**
 * dsh-smart-tools —— 把改造过的工具注册进工具面（2026-12-01）
 *
 * 用户定调："把我们改造好的工具放进去，把不好用的工具拿出来"。
 * 独立 cordis 插件（bridge 同款加载模式），inject:['tools'] 保证 service 就绪，
 * 在 apply 里注册 smart_read——工具侧 basename 锚定，35B 一次调用就成功。
 */
// 相对 import：工具文件随插件一起放（junction 后相对路径仍指向插件真实目录）
import { makeSmartReadTool } from './smart_read_tool.mjs'

export const name = 'dsh-smart-tools'
export const inject = ['tools']

export function apply(ctx, config) {
  const log = (t) => { try { ctx.logger?.info?.(t) } catch { /* ignore */ } }
  try {
    const def = makeSmartReadTool({ maxChars: config?.maxChars ?? 20000 })
    const dispose = ctx.tools.register(def)
    log('[dsh-smart-tools] smart_read registered')
    ctx.on('dispose', () => { try { dispose?.() } catch { /* ignore */ } })
  } catch (e) {
    log('[dsh-smart-tools] register failed: ' + String(e).slice(0, 160))
  }
}

