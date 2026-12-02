/**
 * guard_budget.mjs — 集中式守卫预算账本（2026-12-02）
 *
 * 问题：原 harness 有 30+ 个拍脑袋阈值，预算判断散落在 7+ 处 `sharedInjections += 1`，
 * 守卫之间互相挤占额度（index.mjs:2706 注释记录 FEP 挤掉 D5 审计额度的真实事故）。
 *
 * 方案：所有守卫通过统一账本申请预算：
 *   1. 优先级分级——关键守卫（安全/交付闸门）优先于锦上添花（反思/提示）
 *   2. 数据驱动阈值——阈值从历史 trace 的 p95 推导，而非拍脑袋（见 calibrate_guard_thresholds.py）
 *   3. 预算可视——每次申请都记 trace，能看到谁吃了预算、谁被饿死
 *   4. 兼容——默认阈值保持现状，配置可覆盖；不改变现有守卫行为，只集中记账
 */

/** 守卫优先级：数值越大越优先（关键守卫不被低优先级挤掉） */
export const PRIORITY = Object.freeze({
  SAFETY: 100,        // 安全闸门 / 危险操作
  DELIVERY: 90,       // D4 交付闸门 / 独立验收
  CORRECTOR: 80,      // D2 纠正器 / 失败恢复
  AUDIT: 70,          // D5 审计 / Critic
  CONTINUITY: 60,     // 任务连续性 / todo 闹钟
  REFLECTION: 40,     // 反思 / 技能卡 / 提示
  DIAGNOSTIC: 10,     // 诊断（默认不计预算）
})

/**
 * 数据推导阈值：从历史分布算 p95（含小样本保守回退）
 * @param {number[]} values 每会话的触发次数
 * @param {object} opts { minSamples, fallback, max }
 */
export function deriveThreshold(values, opts = {}) {
  const minSamples = opts.minSamples ?? 30
  const fallback = opts.fallback ?? 1
  const max = opts.max ?? 20
  const arr = (Array.isArray(values) ? values : []).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b)
  if (arr.length < minSamples) return { value: fallback, confidence: 'low', samples: arr.length }
  // p95 位置，向上取整；至少 1
  const idx = Math.max(0, Math.ceil(arr.length * 0.95) - 1)
  const p95 = arr[idx]
  return { value: Math.max(1, Math.min(max, p95)), confidence: 'high', samples: arr.length, p50: arr[Math.floor(arr.length * 0.5)], p95 }
}

/**
 * 创建预算账本（每会话一个）
 * @param {object} cfg { perTurn, perSession, tokensPerTurn, tokensPerSession, priorityReserve }
 */
export function createGuardLedger(cfg = {}) {
  const limits = {
    perTurn: cfg.perTurn ?? 3,
    perSession: cfg.perSession ?? 12,
    tokensPerTurn: cfg.tokensPerTurn ?? 1200,
    tokensPerSession: cfg.tokensPerSession ?? 3600,
    // 高优先级守卫保留的额度（低优先级不能用满）
    priorityReserve: cfg.priorityReserve ?? PRIORITY.AUDIT,
  }
  let turnCount = 0, sessionCount = 0, turnTokens = 0, sessionTokens = 0
  let turn = 0
  const log = []

  return {
    limits,
    get usage() { return { turnCount, sessionCount, turnTokens, sessionTokens, turn } },
    get history() { return log.slice() },

    newTurn(n) {
      turn = n ?? turn + 1
      turnCount = 0
      turnTokens = 0
    },

    /**
     * 申请预算
     * @param {string} kind 守卫名
     * @param {number} priority 优先级（PRIORITY.*）
     * @param {object} opts { tokens, force } force=true 绕过额度（仅安全守卫）
     * @returns {object} { ok, reason }
     */
    request(kind, priority, opts = {}) {
      const tokens = Math.max(0, Number(opts.tokens) || 0)
      const isHigh = priority >= limits.priorityReserve
      const effectivePerTurn = isHigh ? limits.perTurn : Math.max(0, limits.perTurn - 1)
      const r = { kind, priority, turn, granted: false, reason: '', tokens }
      if (!opts.force) {
        if (turnCount >= effectivePerTurn) { r.reason = 'per-turn 额度耗尽'; log.push(r); return { ok: false, reason: r.reason } }
        if (sessionCount >= limits.perSession) { r.reason = 'per-session 额度耗尽'; log.push(r); return { ok: false, reason: r.reason } }
        if (turnTokens + tokens > limits.tokensPerTurn) { r.reason = 'turn token 预算耗尽'; log.push(r); return { ok: false, reason: r.reason } }
        if (sessionTokens + tokens > limits.tokensPerSession) { r.reason = 'session token 预算耗尽'; log.push(r); return { ok: false, reason: r.reason } }
      }
      r.granted = true
      turnCount++; sessionCount++; turnTokens += tokens; sessionTokens += tokens
      log.push(r)
      return { ok: true, usage: { turnCount, sessionCount, turnTokens, sessionTokens } }
    },

    /** 兼容旧代码：已注入时手动记账（不检查额度） */
    record(kind, priority = PRIORITY.AUDIT, tokens = 0) {
      turnCount++; sessionCount++; turnTokens += tokens; sessionTokens += tokens
      log.push({ kind, priority, turn, granted: true, recorded: true, tokens })
    },
  }
}
