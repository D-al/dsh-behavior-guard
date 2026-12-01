/**
 * dsh-smart-tools —— 把改造过的工具注册进工具面（2026-12-01）
 *
 * 用户定调："把我们改造好的工具放进去，把不好用的工具拿出来；让工具适配模型，争取一次成功"。
 * 独立 cordis 插件（bridge 同款加载模式），inject:['tools'] 保证 service 就绪。
 *
 * 工具（全部工具侧解析，模型不手打路径/原文）：
 *   smart_read  —— basename 锚定，路径写错也能一次读到
 *   smart_edit  —— 行号/symbol/前缀定位，模型不碰 old_string（14.5% 失败率的根源）
 *   smart_write —— 工作区内路径锚定 + 越界拒绝
 *   smart_glob  —— 目录锚定的 glob
 *   smart_grep  —— 目录锚定的 grep
 */
import { makeSmartReadTool } from './smart_read_tool.mjs'
import { makeSmartEditTool } from './smart_edit_tool.mjs'
import { makeSmartWriteTool } from './smart_write_tool.mjs'
import { makeSmartGlobTool, makeSmartGrepTool } from './smart_search_tool.mjs'

const UNLOAD_NATIVE = ['read', 'edit', 'write', 'glob', 'grep']

export const name = 'dsh-smart-tools'
export const inject = ['tools', 'agents']

export function apply(ctx, config) {
  const log = (t) => { try { ctx.logger?.info?.(t) } catch { /* ignore */ } }
  const disposers = []
  const defs = [
    ['smart_read', () => makeSmartReadTool({ maxChars: config?.maxChars ?? 20000 })],
    ['smart_edit', () => makeSmartEditTool({ maxChars: config?.editMaxChars ?? 8000 })],
    ['smart_write', () => makeSmartWriteTool({})],
    ['smart_glob', () => makeSmartGlobTool({})],
    ['smart_grep', () => makeSmartGrepTool({})],
  ]
  for (const [name, make] of defs) {
    try {
      const d = ctx.tools.register(make())
      if (d) disposers.push(d)
      log('[dsh-smart-tools] ' + name + ' registered')
    } catch (e) {
      log('[dsh-smart-tools] ' + name + ' register failed: ' + String(e).slice(0, 120))
    }
  }
  // 能力卸载：agent 创建时在该 agent 的 scoped ctx 上 deny 原生工具。
  // 源码依据：dsh-agent/src/index.ts:106-112（setup 在首次 prompt assembly 前）、
  //           dsh-tools/src/index.ts:162（restrict 需 scoped ctx——全局 ctx 会抛错）。
  if (config?.unloadNative !== false) {
    const unloaded = new WeakSet()
    ctx.on('agent/created', ({ agent } = {}) => {
      try {
        if (!agent?.ctx?.tools?.restrict) return
        if (unloaded.has(agent)) return
        unloaded.add(agent)
        const d = agent.ctx.tools.restrict({ deny: UNLOAD_NATIVE })
        if (d) disposers.push(d)
        log('[dsh-smart-tools] unloaded native tools: ' + UNLOAD_NATIVE.join(','))
      } catch (e) {
        log('[dsh-smart-tools] unload failed: ' + String(e).slice(0, 140))
      }
    })
  }

  ctx.on('dispose', () => { for (const d of disposers) { try { d() } catch { /* ignore */ } } })
}
