/**
 * task_profile.mjs — 任务画像：唯一真相源（2026-12-02 统一）
 *
 * 之前有三份实现（index.mjs:157 / 本文件 / selective_verification.mjs），
 * 行为已漂移：
 *   - index.mjs 权威版有 complexity 判定、shellWriteCount、简单写任务不触发 todo 闹钟
 *   - 本文件旧版缺这些 → 单测断言 artifact.needsTodo=true，与生产不符（测了个寂寞）
 *   - selective_verification.mjs 旧副本从未被引用
 *
 * 现在：本文件 = 权威实现；index.mjs 改为 import；其他两份标 deprecated。
 *
 * 纯确定性信号、零 LLM。依据 ADR-0012。
 */

/** 确定性复杂度判定（不让模型自评——arXiv:2509.03581 / 2409.12183） */
export function taskComplexity(s) {
  const first = String(s?.initial || '')
  const MULTI_MARK = /分别|逐一|依次|逐项|对比|比较|多个|每个|各[自个]|列表|清单|步骤|先.*再|然后|以及|同时|批量|一系列|几个|三项|多项|重构|迁移|排查|分析.*并/i
  return first.length >= 100 || MULTI_MARK.test(first) ? 'complex' : 'simple'
}

/**
 * @param {object} s - harness 的 session state
 * @returns {{kind, complexity, needsTodo, needsVerify, needsDeepReview, needsTreeCheck, reason}}
 */
export function taskProfile(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    return { kind: 'unknown', complexity: 'unknown',
      needsTodo: true, needsVerify: true, needsDeepReview: true, needsTreeCheck: true,
      reason: 'state 缺失——fail-closed，不放松任何守卫' }
  }
  const writeCalls = Number(s.writeCalls || 0) + Number(s.shellWriteCount || 0)
  const hasProduct = String(s.lastProduct || '').length > 0
  const complexity = taskComplexity(s)
  if (writeCalls === 0 && !hasProduct) {
    return { kind: 'read-only', complexity, needsTodo: false, needsVerify: false,
      needsDeepReview: false, needsTreeCheck: false,
      reason: '本轮无写调用且无产物——纯只读任务' }
  }
  return { kind: hasProduct ? 'artifact' : 'mutating', complexity,
    needsTodo: complexity === 'complex',   // 简单写文件任务不再被闹钟逼建 todo
    needsVerify: true, needsDeepReview: true, needsTreeCheck: true,
    reason: hasProduct ? '有产物，需验收/深检' : '有写调用，需验证' }
}
