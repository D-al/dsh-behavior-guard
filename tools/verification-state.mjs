// 验证契约单一真相源（2026-12-01）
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
