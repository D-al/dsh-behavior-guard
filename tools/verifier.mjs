// Verifier 独立验收员（2026-11-30）
// 目标：把验收员从"文档宣称"变成真实决策者——在 present 交付前执行独立验收，
//       三态结论(PASS/FAIL/INCONCLUSIVE)真实影响交付决策，并打 trace。
// 依据：arXiv 2604.11465 三角色编排（独立验收无历史打破作者偏差）；
//       IOV Labs 896 任务实测自检仅降 0.9pp——验收必须独立。
// 设计纪律：
//   1. 确定性预筛：产物不存在/空 → 直接 FAIL，不浪费 35B 调用
//   2. 预算控制：每会话最多 N 次，超时/失败一律 INCONCLUSIVE（fail-closed 不误判 PASS）
//   3. 占位符】：INCONCLUSIVE 不能当 PASS（防止"无法判定"被当成"通过"）
import { existsSync, statSync, readFileSync } from 'node:fs'

export const DEFAULT_CFG = {
  enabled: true,
  maxVerdictsPerSession: 2,
  minProductChars: 1,
  timeoutMs: 120000,
}

/** 确定性预筛：返回三态或 null（null = 需要 LLM 独立验收） */
export function preScreen(product, cfg = {}) {
  const p = String(product || '').trim()
  if (!p) return { verdict: 'FAIL', reason: '无产物路径，无法验收', preScreen: true }
  if (!existsSync(p)) return { verdict: 'FAIL', reason: '产物文件不存在: ' + p, preScreen: true }
  try {
    const st = statSync(p)
    if (!st.isFile()) return { verdict: 'FAIL', reason: '产物不是文件: ' + p, preScreen: true }
    if (st.size < (cfg.minProductChars ?? DEFAULT_CFG.minProductChars)) {
      return { verdict: 'FAIL', reason: '产物为空文件', preScreen: true }
    }
    const head = readFileSync(p, 'utf8').slice(0, 200)
    if (!head.trim()) return { verdict: 'FAIL', reason: '产物内容为空', preScreen: true }
  } catch (e) {
    return { verdict: 'FAIL', reason: '产物读取失败: ' + String(e).slice(0, 80), preScreen: true }
  }
  return null  // 通过预筛，需独立 LLM 验收
}

/** 规范化 runVerifyAgent 的返回：只允许三态，异常一律 INCONCLUSIVE */
export function normalizeVerdict(res) {
  if (!res || typeof res !== 'object') return { verdict: 'INCONCLUSIVE', reason: '验收器无返回' }
  const v = String(res.verdict || '').toUpperCase()
  if (v !== 'PASS' && v !== 'FAIL' && v !== 'INCONCLUSIVE') {
    return { verdict: 'INCONCLUSIVE', reason: '非法判定值: ' + v, raw: v }
  }
  return { verdict: v, reason: String(res.reason || '') }
}

/** 验收结论是否允许交付（只有 PASS 放行） */
export function canDeliver(verdict) {
  return String(verdict || '').toUpperCase() === 'PASS'
}

/** 预算判定 */
export function canSpend(state, cfg = {}) {
  const used = Number(state?.verifierVerdictsTotal || 0)
  return used < (cfg.maxVerdictsPerSession ?? DEFAULT_CFG.maxVerdictsPerSession)
}
