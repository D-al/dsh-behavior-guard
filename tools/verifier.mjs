// Verifier 独立验收员（2026-11-30）
// 目标：把验收员从"文档宣称"变成真实决策者——在 present 交付前执行独立验收，
//       三态结论(PASS/FAIL/INCONCLUSIVE)真实影响交付决策，并打 trace。
// 依据：arXiv 2604.11465 三角色编排（独立验收无历史打破作者偏差）；
//       IOV Labs 896 任务实测自检仅降 0.9pp——验收必须独立。
// 设计纪律：
//   1. 确定性预筛：产物不存在/空 → 直接 FAIL，不浪费 35B 调用
//   2. 预算控制：每会话最多 N 次，超时/失败一律 INCONCLUSIVE（fail-closed 不误判 PASS）
//   3. 占位符】：INCONCLUSIVE 不能当 PASS（防止"无法判定"被当成"通过"）
import { existsSync, statSync, readFileSync, openSync, readSync, closeSync } from 'node:fs'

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
  let fd = null
  try {
    const st = statSync(p)
    if (!st.isFile()) return { verdict: 'FAIL', reason: '产物不是文件: ' + p, preScreen: true }
    if (st.size < (cfg.minProductChars ?? DEFAULT_CFG.minProductChars)) {
      return { verdict: 'FAIL', reason: '产物为空文件', preScreen: true }
    }
    // P1：只读前 4096 字节（原 readFileSync 全量读入 → 大文件 OOM）
    fd = openSync(p, 'r')
    const buf = Buffer.alloc(Math.min(4096, st.size))
    readSync(fd, buf, 0, buf.length, 0)
    // P1：扫描首个非空白字符，而非只看前 200 字符（长注释头/空白头误判）
    const head = buf.toString('utf8')
    if (!head.trim()) {
      // 前 4096 字节全空白但文件更大 → 不武断判空，交给 LLM 验收
      if (st.size > buf.length) return null
      return { verdict: 'FAIL', reason: '产物内容为空', preScreen: true }
    }
  } catch (e) {
    return { verdict: 'FAIL', reason: '产物读取失败: ' + String(e).slice(0, 80), preScreen: true }
  } finally {
    if (fd !== null) { try { closeSync(fd) } catch { /* ignore */ } }
  }
  return null  // 通过预筛，需独立 LLM 验收
}

/** 规范化 runVerifyAgent 的返回：只允许三态，异常一律 INCONCLUSIVE */
export function normalizeVerdict(res) {
  if (!res || typeof res !== 'object') return { verdict: 'INCONCLUSIVE', reason: '验收器无返回' }
  // P1：非字符串 verdict 一律 INCONCLUSIVE（['PASS'] 经 String() 会变成 'PASS' → 假 PASS）
  if (typeof res.verdict !== 'string') {
    return { verdict: 'INCONCLUSIVE', reason: '判定值类型非法', raw: String(res.verdict) }
  }
  const v = res.verdict.trim().toUpperCase()  // P2：trim 掉 'PASS ' / 'PASS\n'
  if (v !== 'PASS' && v !== 'FAIL' && v !== 'INCONCLUSIVE') {
    return { verdict: 'INCONCLUSIVE', reason: '非法判定值: ' + v.slice(0, 40), raw: v }
  }
  // P2：reason 类型化 + 过滤控制字符（对象 reason 会变 [object Object]，控制字符破坏 steer）
  let reason = ''
  if (typeof res.reason === 'string') reason = res.reason
  else if (res.reason != null) {
    try { reason = JSON.stringify(res.reason) } catch { reason = String(res.reason) }
  }
  reason = reason.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').slice(0, 400)
  return { verdict: v, reason }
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
