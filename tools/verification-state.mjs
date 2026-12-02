// 验证契约单一真相源（2026-12-01；2026-12-02 收口事件入口）
//
// 2026-12-02：原来 7 处 vsUpgrade 散落在 index.mjs，判定条件（正则扫 fullArgs、
// 工具白名单、edit 成功串）各自为政。现收口为 upgradeVerification(state, event, evidence)，
// 所有入口统一走它。同时用 verify_command_intent.mjs 只解析命令动词，不扫脚本内容
// （根治"文件名含 test_ 就被当成验证命令"的误判）。
// 背景：10+ 个散落 flag 用 OR 合成 verified，导致"成功态循环"里 verified:true
//       但 done:0/rejected:4 的自相矛盾。本模块把所有验证状态收敛为一个枚举。
//
// 设计原则：
//   1. 只有确定性证据（状态回读）或独立证据（独立验收员 PASS）才算"已验证"
//   2. 跑过验证命令（COMMAND）是弱证据，对外 verified=false，但可用于"不重复提醒"
//   3. FEP converged 只表示文件落盘 → 不是验证，绝不进枚举
//   4. 产物 hash 变化 → 状态必须回退到 NONE（防止改了产物还顶着旧 PASS）

export const VS = Object.freeze({
  NONE: 'NONE',
  COMMAND: 'COMMAND',        // 弱：跑过 test/pytest/语法检查等命令
  READBACK: 'READBACK',      // 强：确定性状态回读通过
  INDEPENDENT: 'INDEPENDENT' // 最强：独立验收员（无对话历史、temp=0）PASS
})

const RANK = { [VS.NONE]: 0, [VS.COMMAND]: 1, [VS.READBACK]: 2, [VS.INDEPENDENT]: 3 }

// 状态升级：只允许往更强的证据升，不允许降级（降级走 resetOnProductChange）
export function upgradeState(cur, next) {
  return (RANK[next] || 0) >= (RANK[cur] || 0) ? next : cur
}

// 对外"已验证"判据：只有确定性/独立证据算数
export function isVerified(state) {
  return state === VS.READBACK || state === VS.INDEPENDENT
}

// 弱证据：跑过命令，可用于抑制 verify-on-stop 的重复提醒，但绝不算 verified
export function hasCommandEvidence(state) {
  return state === VS.COMMAND || state === VS.READBACK || state === VS.INDEPENDENT
}

// 产物 hash 变化 → 回退到 NONE
export function resetOnProductChange(state, oldHash, newHash) {
  if (oldHash && newHash && oldHash !== newHash) return VS.NONE
  return state
}

// 从散落旧 flag 迁移到枚举（一次性迁移函数，便于灰度）
export function migrateFromFlags(f = {}) {
  // 强证据优先：独立验收 > 状态回读 > 命令验证
  if (f.verifierPassedFlag === true && f.verifierPassed?.hash) return VS.INDEPENDENT
  if (f.stateReadbackOk === true) return VS.READBACK
  if (f.verifyRan === true || (f.verifyEvidence || 0) > 0 || f.verifiedThisTurn === true) return VS.COMMAND
  return VS.NONE
}

// 决策门：canDeliver 只认 INDEPENDENT（与现有 _canDeliver 对齐）
export function canDeliverVerified(state) {
  return state === VS.INDEPENDENT
}

// ── 2026-12-02 事件入口收口 ──────────────────────────────────
import { verificationEvidenceOf } from './verify_command_intent.mjs'

export const VE = Object.freeze({
  TOOL: 'tool',     // 工具调用（验证命令）
  EDIT: 'edit',     // edit 成功串
  RB: 'rb',         // 状态回读
  PASS: 'pass',     // 独立验收员 PASS
  HASH: 'hash',     // 产物 hash 变化 → 降级
  TURN: 'turn',     // 新轮重置
})

const VERIFY_TOOLS = new Set(['verify_agent', 'regression_check', 'config_check',
  'test_turn_guard', 'test_new_guards', 'speed_probe', 'projectlab'])

/**
 * 唯一的验证状态转移函数：所有 7 个散落入口统一走这里。
 * @param {string} state 当前 VS
 * @param {string} event VE.*
 * @param {object} v 证据 {tool,args,ok,exact,pass,oldHash,newHash}
 * @returns {{state, changed, trace}}
 */
export function upgradeVerification(state, event, v = {}) {
  const from = state || VS.NONE
  let to = from
  let kind = ''
  if (event === VE.TOOL) {
    const tool = String(v.tool || '')
    const byCmd = verificationEvidenceOf(v.args, tool) === 'COMMAND'
    // 专门的验证脚本工具（不需要命令正则）
    if (byCmd || VERIFY_TOOLS.has(tool)) {
      to = upgradeState(from, VS.COMMAND)
      kind = 'verify_command'
    }
  } else if (event === VE.EDIT && v.ok === true && v.exact === true) {
    to = upgradeState(from, VS.COMMAND); kind = 'edit_is_verify'
  } else if (event === VE.RB && v.ok === true) {
    to = upgradeState(from, VS.READBACK); kind = 'verify_state_readback'
  } else if (event === VE.PASS && v.pass === true) {
    to = upgradeState(from, VS.INDEPENDENT); kind = 'verifier_pass'
  } else if (event === VE.HASH && v.oldHash && v.oldHash !== (v.newHash || '')) {
    to = VS.NONE; kind = 'verification_state_reset'   // 降级不受单调限制
  } else if (event === VE.TURN) {
    to = VS.NONE; kind = 'verification_turn_reset'
  }
  return { state: to, changed: to !== from, trace: kind ? { kind, from, to, evidence: v } : null }
}
