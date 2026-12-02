// dynamic_tool_pool.mjs — 会话级工具面裁剪（D-006 / ADR-0029 落地）
// 设计原则：
//   1. 只在会话第一步应用一次（ADR-0029 建议的会话级，避免逐步切换破坏工具调用）
//   2. 分类不确定 → 不裁剪（fail-open，保证低频关键工具不丢）
//   3. 全程 trace，可观测可回滚
//   4. 用 agent.ctx.tools.restrict({allow}) —— 本机 rc.3 已静态验证存在

export const POOL_VERSION = '1.1.0'  // 2026-12-02: CORE 从统一策略表派生

// 2026-12-02 工具面×守卫融合：CORE 不再是手写清单，从 TOOL_POLICY 派生
// （profiles:'*' 的工具即核心集）——避免两张表手工维护不一致
import { surfaceForProfile, TOOL_POLICY } from './tool_surface_policy.mjs'
const CORE = Object.keys(TOOL_POLICY).filter((n) => TOOL_POLICY[n].profiles === '*')

// 场景扩展集：只在明确命中时追加
// 关键词保留在池（这是唯一的"语义路由"），工具清单从统一策略表派生
const PROFILE_KW = {
  research: [/搜索|联网|最新|网页|查资料|news|web|search|查一下|调研/i],
  image:    [/截图|图片|图像|看图|image|screenshot|视觉|读图/i],
  team:     [/子代理|子任务|团队|并行|teammate|subagent|spawn|分工/i],
  plan:     [/计划模式|先规划|exit.?plan|plan mode/i],
  ask:      [/需要你决定|需要你拍板|请拍板|你选|ask.?user/i],
}
const PROFILES = Object.fromEntries(Object.entries(PROFILE_KW).map(([name, kw]) => [
  name, { kw, add: surfaceForProfile(name).filter((n) => !CORE.includes(n)) },
]))

// 已由 S22 在 harness 层拦截，工具面里不应再出现
export const PERMANENT_DENY = ['job_output', 'job_kill', 'web_fetch']

/** 依据首条用户消息选工具集；不确定返回 null（不裁剪） */
export function choosePool(firstUserText = '') {
  const text = String(firstUserText || '')
  if (!text.trim()) return null

  const matched = []
  for (const [name, p] of Object.entries(PROFILES)) {
    if (p.kw.some(re => re.test(text))) matched.push(name)
  }

  // 没有任何场景命中 → 核心集（这是最常见的编码任务）
  if (matched.length === 0) {
    return { profile: 'core-only', allow: [...CORE], matched }
  }
  // 命中过多（>2）说明分类不可靠 → 不裁剪，fail-open
  if (matched.length > 2) return null

  const allow = new Set(CORE)
  for (const name of matched) for (const t of PROFILES[name].add) allow.add(t)
  return { profile: matched.join('+'), allow: [...allow], matched }
}

/**
 * 在 agent 上应用一次工具面裁剪。
 * @returns {object} 结果，含 applied / reason / profile / allow
 */
export function applyPoolOnce(agent, state, trace) {
  if (!agent || !agent.ctx || !agent.ctx.tools) {
    return { applied: false, reason: 'no agent.ctx.tools' }
  }
  if (typeof agent.ctx.tools.restrict !== 'function') {
    return { applied: false, reason: 'ctx.tools.restrict not a function' }
  }
  if (state.toolPoolApplied) return { applied: false, reason: 'already applied' }

  const text = state.firstUserText || ''
  const decision = choosePool(text)
  state.toolPoolApplied = true // 一旦尝试过就不再重试，避免中途切换

  if (!decision) {
    trace?.({ kind: 'tool_pool', status: 'skip-ambiguous', textLen: text.length })
    return { applied: false, reason: 'ambiguous-task', profile: null }
  }

  // 过滤掉永久禁用与未知工具，避免 restrict() 抛错
  const allow = decision.allow.filter(n => !PERMANENT_DENY.includes(n))
  try {
    const disposer = agent.ctx.tools.restrict({ allow })
    state.toolPoolDisposer = disposer
    trace?.({ kind: 'tool_pool', status: 'applied', profile: decision.profile,
              allow, matched: decision.matched, version: POOL_VERSION })
    return { applied: true, profile: decision.profile, allow, matched: decision.matched }
  } catch (e) {
    trace?.({ kind: 'tool_pool', status: 'error', error: String(e).slice(0, 200) })
    return { applied: false, reason: 'restrict-threw: ' + String(e).slice(0, 120) }
  }
}
