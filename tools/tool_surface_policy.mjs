/**
 * tool_surface_policy.mjs — 工具面 × 守卫闸门统一策略（2026-12-02）
 *
 * 问题：当前工具面（动态池，agent/inbox/inserted 时按关键词裁剪）和守卫
 * （tools/pre-execute 每次调用时拦截）是两套独立系统：
 *   1. 工具池选出的工具，守卫可能不认识（风险表缺项 → fail-open 放行）
 *   2. 守卫表里列的危险工具（rm/delete/shell）根本不在工具面上 → 防不存在的东西
 *   3. 守卫触发后无法反馈到工具面（不能把反复出问题的工具降级/隐藏）
 *
 * 方案：一张统一策略表，每个工具同时声明：
 *   - risk       : 风险级（read/reversible/dangerous）
 *   - profiles   : 在哪些任务画像下呈递（core/research/image/team/plan/ask）
 *   - guard      : 工具侧的确定性约束（maxCallsPerTurn / requireEvidence / dedupKey）
 *
 * 这样"呈递"与"治理"用同一份真相源，不再是两张互相不知道的表。
 *
 * 设计原则：
 *   1. fail-open 保留：未知工具按 core + read 处理，不阻断
 *   2. 时机约束：工具面决策必须在 tools.resolve() 之前（agent/inbox/inserted）
 *   3. 运行时守卫仍在 pre-execute——本模块提供"守卫结果→工具面反馈"的确定性入口
 */
import { RISK, riskOf, TOOL_RISK } from './tool_risk_policy.mjs'

/** 统一策略表：工具 → {risk, profiles, guard} */
export const TOOL_POLICY = Object.freeze({
  // 核心工具（所有画像都呈递）
  smart_read:     { risk: RISK.READ,       profiles: '*', guard: { dedupKey: 'target', maxCallsPerTurn: 8 } },
  smart_glob:     { risk: RISK.READ,       profiles: '*', guard: { dedupKey: 'pattern', maxCallsPerTurn: 6 } },
  smart_grep:     { risk: RISK.READ,       profiles: '*', guard: { dedupKey: 'pattern', maxCallsPerTurn: 6 } },
  smart_edit:     { risk: RISK.REVERSIBLE, profiles: '*', guard: { requirePriorRead: true } },
  smart_write:    { risk: RISK.REVERSIBLE, profiles: '*', guard: { requireEvidence: true } },
  orchestrate:    { risk: RISK.REVERSIBLE, profiles: '*', guard: { maxSteps: 12, maxCallsPerTurn: 2 } },
  todo_write:     { risk: RISK.READ,       profiles: '*', guard: { dedupKey: 'content', maxCallsPerTurn: 4 } },
  present:        { risk: RISK.REVERSIBLE, profiles: '*', guard: { requireEvidence: true } },
  pwsh:           { risk: RISK.REVERSIBLE, profiles: '*', guard: { maxCallsPerTurn: 12 } },

  // 画像扩展工具
  web_search:     { risk: RISK.READ,       profiles: ['research'], guard: { maxCallsPerTurn: 6 } },
  skill:          { risk: RISK.READ,       profiles: ['research', 'plan'], guard: {} },
  read_image:     { risk: RISK.READ,       profiles: ['image'], guard: { maxCallsPerTurn: 4 } },
  ask_user_question: { risk: RISK.READ,    profiles: ['plan', 'ask'], guard: { dedupKey: 'question', maxCallsPerTurn: 2 } },
  spawn_teammate: { risk: RISK.REVERSIBLE, profiles: ['team'], guard: { maxCallsPerTurn: 4 } },
  send_message:   { risk: RISK.READ,       profiles: ['team'], guard: {} },
  wait_agent:     { risk: RISK.READ,       profiles: ['team'], guard: {} },
  list_agents:    { risk: RISK.READ,       profiles: ['team'], guard: {} },
  team_task_create: { risk: RISK.REVERSIBLE, profiles: ['team'], guard: {} },
  team_task_get:  { risk: RISK.READ,       profiles: ['team'], guard: {} },
  team_task_list: { risk: RISK.READ,       profiles: ['team'], guard: {} },
  team_task_update: { risk: RISK.REVERSIBLE, profiles: ['team'], guard: {} },
  interrupt_agent: { risk: RISK.REVERSIBLE, profiles: ['team'], guard: {} },
  exit_plan_mode: { risk: RISK.READ,       profiles: ['plan'], guard: {} },
})

/** 查询工具策略（未知→core + read + 无约束，fail-open） */
export function policyOf(name) {
  return TOOL_POLICY[String(name || '')] || {
    risk: RISK.READ, profiles: '*', guard: {}, _unknown: true,
  }
}

/** 某画像下应呈递的工具集（与动态池的 CORE+扩展语义一致） */
export function surfaceForProfile(profile) {
  const p = String(profile || 'core-only')
  return Object.keys(TOOL_POLICY).filter((n) => {
    const ps = TOOL_POLICY[n].profiles
    return ps === '*' || (Array.isArray(ps) && ps.includes(p))
  })
}

/**
 * 运行时守卫结果 → 工具面反馈（确定性，不改已 resolve 的 view）
 * 返回 { demote?: [工具名], reason }；harness 可在下一条用户消息时据此重算工具面。
 * 注意：绝不在 pre-step 直接 restrict（会导致 UNKNOWN_TOOL，见 12-02 事故）。
 */
export function feedbackFromGuard(state, guardKind) {
  const demote = []
  // D1 重复探测：某工具反复空转 → 下轮降级（不呈递）
  if (guardKind === 'd1_probe_guard' && state?.lastProbeTool) demote.push(state.lastProbeTool)
  // read 门控触发：smart_read 不下架（它是解决方案），而是提示需带 offset/limit
  // 工具风险确认耗尽：dangerous 工具本就不在工具面，无需动作
  return { demote, reason: demote.length ? `${guardKind} 触发：${demote.join(',')} 降级` : 'no-action' }
}

/** 校验工具面是否与风险策略一致（单测/审计用） */
export function auditSurface(toolNames) {
  const issues = []
  for (const n of toolNames) {
    const p = policyOf(n)
    // 历史风险表标记 dangerous 的工具，即使不在呈递策略表里也要拦（纵深）
    const historicalRisk = TOOL_RISK[String(n)]
    if (p._unknown && !historicalRisk) issues.push({ tool: n, issue: '不在策略表（fail-open，需补录）' })
    if (p.risk === RISK.DANGEROUS || historicalRisk === RISK.DANGEROUS) {
      issues.push({ tool: n, issue: 'dangerous 工具不应直接呈递模型', dangerous: true })
    }
  }
  return issues
}
