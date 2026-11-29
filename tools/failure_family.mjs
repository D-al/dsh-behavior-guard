// 失败族熔断器（2026-11-30）
// 依据 Zenstory 上线实证：
//   - file_not_found（猜路径）：跨**不同**路径累计 3 次即熔断——模型在枚举猜测
//   - anchor_not_found（锚点漂移）：**不能早熔断**。改前 78% 后续能成功，
//     3 次熔断后 0% 恢复。差异常只是一个字/直弯引号/全角缩进 → 第2次起给提示即可。
// 与现有 tool_breaker（同指纹重复）互补：本模块管"同类错误跨不同参数"。
// 纯函数、零 I/O。

const DEFAULT_CFG = {
  enabled: true,
  fileNotFoundTrips: 3,   // 猜路径：3 次不同路径熔断
  anchorHintAt: 2,        // 锚点漂移：第2次给提示，不熔断
  maxAnchorCount: 10,     // 锚点族仅计入请求累计上限
}

/** 错误族 key：null 表示不参与族计数 */
export function familyOf(failure) {
  if (!failure) return null
  const code = String(failure.code || '')
  if (code === 'FS_NOT_FOUND') return 'file_not_found'          // 跨路径累计
  if (code === 'FS_EDIT_NOT_FOUND' || /ANCHOR/i.test(code)) {
    return 'anchor:' + String(failure.path || failure.file || '')  // 按准确文件累计
  }
  // FS_STALE_VERSION 单独成族：重读后可恢复，给提示不熔断
  if (code === 'FS_STALE_VERSION') return 'stale:' + String(failure.path || failure.file || '')
  return null
}

export class FailureFamilyBreaker {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks
    this.counts = new Map()     // family key -> count
    this.tripped = new Set()    // 已熔断的族
  }

  _trace(rec) { try { this.hooks.trace?.(rec) } catch { /* ignore */ } }

  /**
   * 记录一次失败，返回判定。
   * @returns {{action:'none'|'hint'|'trip'|'blocked', reason:string, count:number}}
   */
  onFailure(failure) {
    if (!this.cfg.enabled) return { action: 'none', reason: 'disabled', count: 0 }
    const fam = familyOf(failure)
    if (!fam) return { action: 'none', reason: 'not_family', count: 0 }
    if (this.tripped.has(fam)) {
      return { action: 'blocked', reason: 'family_tripped', count: this.counts.get(fam) || 0 }
    }

    const n = (this.counts.get(fam) || 0) + 1
    this.counts.set(fam, n)

    if (fam === 'file_not_found' && n >= this.cfg.fileNotFoundTrips) {
      this.tripped.add(fam)
      this._trace({ kind: 'failure_family_trip', family: fam, count: n })
      return { action: 'trip', reason: 'stop_guessing_paths', count: n }
    }
    if (fam.startsWith('anchor:')) {
      if (n === this.cfg.anchorHintAt) {
        this._trace({ kind: 'failure_family_hint', family: fam, count: n })
        return { action: 'hint', reason: 'reread_anchor_no_trip', count: n }
      }
      if (n >= this.cfg.maxAnchorCount) {
        this._trace({ kind: 'failure_family_trip', family: fam, count: n })
        return { action: 'trip', reason: 'anchor_budget_exhausted', count: n }
      }
    }
    if (fam.startsWith('stale:') && n === 2) {
      return { action: 'hint', reason: 'reread_before_edit', count: n }
    }
    return { action: 'none', reason: 'counted', count: n }
  }

  /** 成功后清除该族（避免跨任务累积） */
  onSuccess(failure) {
    const fam = familyOf(failure)
    if (fam) {
      this.counts.delete(fam)
      this.tripped.delete(fam)
    }
  }

  /** 任一工具成功后调用：清除所有族计数（表示上一类失败已恢复） */
  onAnySuccess() {
    this.counts.clear()
    this.tripped.clear()
  }

  reset() {
    this.counts.clear()
    this.tripped.clear()
  }
}
