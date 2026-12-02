/**
 * tool_risk_policy.mjs — 工具风险分级（M5，2026-12-02）
 *
 * 背景：dsh 的 DefineToolOptions 不支持 MCP 的 annotations 字段
 * （dsh-tools/src/schema.ts:484 只有 name/description/parameters/output/deferLoading/timeoutMs/isConcurrencySafe），
 * 所以 readOnlyHint/destructiveHint 那套用不了。改为在 harness 侧维护「工具名 → 风险级」静态表。
 *
 * 风险级：
 *   read      —— 只读，自动放行
 *   reversible—— 可逆写（edit/write 在工作区内），自动放行但记 trace
 *   dangerous —— 不可逆/外部副作用（删除、系统命令、网络写入），gate 模式需确认
 *
 * 设计原则：
 *   1. 默认放行（fail-open）——未知工具不拦，避免漏配工具导致全系统瘫痪
 *   2. 只拦「明确标为 dangerous」且处于 gate 模式的工具
 *   3. 全局预算：每会话 dangerous 工具确认次数上限，防绕过
 */
export const RISK = Object.freeze({ READ: 'read', REVERSIBLE: 'reversible', DANGEROUS: 'dangerous' })

// 工具风险分级表（白名单式：只列已知的，未知=放行）
export const TOOL_RISK = Object.freeze({
  // 只读工具
  smart_read: RISK.READ,
  smart_glob: RISK.READ,
  smart_grep: RISK.READ,
  orchestrate: RISK.REVERSIBLE,  // 内含 write 步骤，但工作区内可逆且有摘要回传
  read_image: RISK.READ,
  todo_write: RISK.READ,          // 内部状态，非用户产物
  skill: RISK.READ,
  web_search: RISK.READ,
  // 可逆写（工作区内）
  smart_edit: RISK.REVERSIBLE,
  smart_write: RISK.REVERSIBLE,
  present: RISK.REVERSIBLE,
  // 危险：不可逆或外部副作用
  rm: RISK.DANGEROUS,
  delete: RISK.DANGEROUS,
  'fs.delete': RISK.DANGEROUS,
  'fs.move': RISK.DANGEROUS,
  shell: RISK.DANGEROUS,
  // 注：pwsh 在权限 preset=full-access 下已由 dsh sandbox 管理，这里不重复拦
})

/** 查工具风险级；未知工具默认 read（放行） */
export function riskOf(name) {
  return TOOL_RISK[String(name || '')] || RISK.READ
}

/**
 * 评估一次工具调用是否放行。
 * @param {string} name 工具名
 * @param {object} opts { mode: 'off'|'audit'|'gate', confirmed:Set, sessionCount:number, maxPerSession:number }
 * @returns {object} { allow:boolean, risk, reason?, needConfirm?, action? }
 */
export function evaluate(name, opts = {}) {
  const risk = riskOf(name)
  const mode = opts.mode || 'off'
  if (mode === 'off' || risk === RISK.READ) return { allow: true, risk }

  if (risk === RISK.REVERSIBLE) {
    // 审计模式：只 trace 不拦；gate 模式同样放行（可逆写在 harness verify-on-edit 已有后置验证）
    return { allow: true, risk, audit: true }
  }

  // DANGEROUS
  if (mode === 'audit') return { allow: true, risk, audit: true }
  if (opts.confirmed?.has(name)) return { allow: true, risk, confirmed: true }
  if ((opts.sessionCount || 0) >= (opts.maxPerSession ?? 3)) {
    return { allow: false, risk, reason: '本会话危险操作确认次数已达上限，请说明必要性或换方案', action: 'budget-exceeded' }
  }
  return {
    allow: false, risk, needConfirm: true, action: 'confirm-required',
    reason: `[风险门控] 工具 ${name} 属不可逆/外部副作用操作。如确认执行，请明确回复「确认执行 ${name}」。`,
  }
}
