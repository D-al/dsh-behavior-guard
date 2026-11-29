// 工具级断路器 + 调用指纹归一化（2026-11-29）
// 依据：4 路调研共识（论文 ToolScan RAC / 框架断路器三态 / 社区 loopKey / 专项三层门控）
// 设计原则：所有逻辑在 harness 层确定性执行，不依赖模型自述、不占注入预算。
//
// 核心差异（vs 现有 read guard）：
//   - 现有：单工具 basename 计数 → deny 一次 → 重新计数（会反复）
//   - 本模块：工具名+归一化参数+目标 指纹 → 三态断路器 Closed→Open→Half-open
//     Open 时"摘除工具"（deny 且明确告知不可用），恢复需显式授权，防止自动 reset 后立即再入循环。

const DEFAULT_CFG = {
  enabled: true,
  breakerEnabled: true,
  // 阶梯：第2次记录、第3次拦截、第6次终止
  warnAt: 2,
  blockAt: 3,
  terminateAt: 6,
  cooldownMs: 60000,        // Open → Half-open 冷却
  halfOpenProbes: 1,        // Half-open 允许的受控探测次数
  stickyArgsKeys: [],       // 不参与指纹的参数（如超时参数）
  classifyErrors: true,
}

const WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'multi_edit', 'create_file',
  'str_replace', 'write_file', 'notebook_edit'])

// 不参与指纹的键：超时/retry 类参数会让同一逻辑调用看起来不同（专项调研 INV-2291↔inv-2291 反模式）
const NOISE_KEYS = new Set(['timeout', 'timeoutMs', 'retry', 'attempt', 'timestamp', 'nonce', 'seed'])

export class ToolBreaker {
  constructor(cfg = {}, hooks = {}) {
    this.cfg = { ...DEFAULT_CFG, ...cfg }
    this.hooks = hooks   // { trace?, info? }
    this.states = new Map()   // fingerprint -> { count, state, openedAt, probes, lastStep }
    this.callHistory = new Map()  // sid -> recent fingerprints（滑窗，供 watchdog 用）
  }

  _trace(rec) { try { this.hooks.trace?.(rec) } catch { /* ignore */ } }
  _info(msg)  { try { this.hooks.info?.(msg) } catch { /* ignore */ } }

  // 归一化参数：按键排序 + 字符串 trim/lowercase 路径分隔符 + 去噪声键。
  // 复用本地 normArgs 思想（index.mjs:98），扩展到忽略大小写/空格差异。
  normalizeArgs(args, toolName) {
    let o = args
    if (typeof args === 'string') {
      try { o = JSON.parse(args) } catch { return String(args).replace(/\s+/g, '').toLowerCase() }
    }
    if (!o || typeof o !== 'object' || Array.isArray(o)) {
      return String(o ?? '').replace(/\s+/g, '').toLowerCase()
    }
    const out = {}
    for (const k of Object.keys(o).sort()) {
      if (NOISE_KEYS.has(k) || this.cfg.stickyArgsKeys.includes(k)) continue
      let v = o[k]
      // 路径归一：反斜杠→正斜杠、去重复分隔符、统一盘符大小写
      if (typeof v === 'string' && (v.includes('/') || v.includes('\\'))) {
        v = v.replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase()
      } else if (typeof v === 'string' && WRITE_TOOLS.has(toolName)) {
        v = v.replace(/\s+/g, ' ').trim()
      }
      out[k] = v
    }
    return JSON.stringify(out)
  }

  fingerprint(toolName, args) {
    return String(toolName || '') + '|' + this.normalizeArgs(args, toolName)
  }

  // 错误三分：transient（代码层退避，不进上下文）/ deterministic（结构化报错，禁止换工具重试）/ semantic（交模型）
  classifyError(toolName, result) {
    if (!this.cfg.classifyErrors) return 'semantic'
    const raw = String(result?.error || result?.message || result?.content || '')
    const code = String(result?.code || result?.status || '')
    // 确定性：文件不存在、权限、schema 错——换工具重试不会改变结果
    if (/ENOENT|not\s*found|does\s*not\s*exist|no\s*such|EACCES|permission\s*denied|403|404/i.test(raw + ' ' + code)) {
      return 'deterministic'
    }
    // 瞬态：超时/限流/5xx——代码层退避，模型无需介入
    if (/ETIMEDOUT|timeout|429|rate\s*limit|50[0-9]\b|temporar/i.test(raw + ' ' + code)) return 'transient'
    return 'semantic'
  }

  // 主判定：返回 { decision: 'allow'|'warn'|'block'|'terminate', reason, fingerprint, count, state, errorClass? }
  // 调用阶段（result=null）：推进计数 + 应用阶梯；结果阶段（result!=null）：成功复位 / 失败分类。
  check(toolName, args, result = null, sid = '', step = 0) {
    if (!this.cfg.enabled || !this.cfg.breakerEnabled) return { decision: 'allow' }
    const fp = this.fingerprint(toolName, args)
    let st = this.states.get(fp)
    const now = Date.now()

    // ── 结果阶段 ──
    if (result !== null) {
      if (this._isSuccess(result)) {
        if (st) {
          this._trace({ kind: 'breaker_reset', tool: toolName, fp: fp.slice(0, 80), step })
          this.states.delete(fp)   // 成功即解封：结果证明该操作可行，无需保留失败记录
        }
        return { decision: 'allow', fingerprint: fp, count: 0, state: 'closed' }
      }
      // 失败分类：瞬态错误代码层退避，不累加（避免把可自愈错误误杀）
      const ec = this.classifyError(toolName, result)
      this._trace({ kind: 'breaker_failure', tool: toolName, errorClass: ec, fp: fp.slice(0, 80), step })
      if (ec === 'transient') {
        if (!st) {
          st = { count: 0, state: 'closed', openedAt: 0, probes: 0, lastStep: step }
          this.states.set(fp, st)
        }
        return { decision: 'allow', fingerprint: fp, count: st.count,
          state: st.state, errorClass: ec }
      }
      // 只对"确定性失败"累加：文件不存在/权限/schema 换工具重试无益。
      // semantic（200但空）交模型决策，不累加——实测混入了不同文件 read 导致误拦。
      if (ec !== 'deterministic') {
        return { decision: 'allow', fingerprint: fp, count: st?.count ?? 0,
          state: st?.state ?? 'closed', errorClass: ec }
      }
      if (!st) {
        st = { count: 0, state: 'closed', openedAt: 0, probes: 0, lastStep: step }
        this.states.set(fp, st)
      }
      st.count += 1   // 只由确定性失败驱动
      st.lastStep = step
      this._trace({ kind: 'breaker_failure_count', tool: toolName, errorClass: ec,
        count: st.count, fp: fp.slice(0, 80), step })
      if (st.count >= this.cfg.terminateAt) {
        st.state = 'open'; st.openedAt = now
        return { decision: 'terminate', fingerprint: fp, count: st.count, state: 'open', errorClass: ec,
          reason: this._reason(toolName, st.count, 'terminate', ec) }
      }
      if (st.count >= this.cfg.blockAt) {
        st.state = 'open'; st.openedAt = now
        return { decision: 'block', fingerprint: fp, count: st.count, state: 'open', errorClass: ec,
          reason: this._reason(toolName, st.count, 'block', ec) }
      }
      return { decision: st.count >= this.cfg.warnAt ? 'warn' : 'allow',
        fingerprint: fp, count: st.count, state: st.state, errorClass: ec }
    }

    // ── 调用阶段 ──
    if (!st) {
      st = { count: 0, state: 'closed', openedAt: 0, probes: 0, lastStep: step }
      this.states.set(fp, st)
    }
    // 冷却到期：Open → Half-open，给一次受控探测机会
    if (st.state === 'open' && now - st.openedAt >= this.cfg.cooldownMs) {
      st.state = 'half-open'
      st.probes = 0
      this._trace({ kind: 'breaker_half_open', tool: toolName, fp: fp.slice(0, 80), step })
    }
    // Open 且未到 Half-open → 摘除工具
    if (st.state === 'open') {
      return { decision: 'block', fingerprint: fp, count: st.count, state: 'open',
        reason: this._reason(toolName, st.count, 'block') }
    }
    // Half-open：只允许一次受控探测
    if (st.state === 'half-open') {
      st.probes += 1
      if (st.probes > this.cfg.halfOpenProbes) {
        st.state = 'open'; st.openedAt = now
        return { decision: 'block', fingerprint: fp, count: st.count, state: 'open',
          reason: this._reason(toolName, st.count, 'block') }
      }
      return { decision: 'allow', fingerprint: fp, count: st.count, state: 'half-open', probe: true }
    }
    // Closed：调用本身不计数（计数由结果阶段的真实失败驱动）。
    // 否则 pre-execute 被重复触发或正常成功调用会误累积到 block——实测第1步就 deny 的 bug。
    st.lastStep = step
    if (st.count >= this.cfg.terminateAt) {
      st.state = 'open'; st.openedAt = now
      return { decision: 'terminate', fingerprint: fp, count: st.count, state: 'open',
        reason: this._reason(toolName, st.count, 'terminate') }
    }
    if (st.count >= this.cfg.blockAt) {
      st.state = 'open'; st.openedAt = now
      return { decision: 'block', fingerprint: fp, count: st.count, state: 'open',
        reason: this._reason(toolName, st.count, 'block') }
    }
    if (st.count >= this.cfg.warnAt) {
      return { decision: 'warn', fingerprint: fp, count: st.count, state: 'closed',
        reason: this._reason(toolName, st.count, 'warn') }
    }
    return { decision: 'allow', fingerprint: fp, count: st.count, state: 'closed' }
  }

  _isSuccess(result) {
    if (result === null || result === undefined) return false
    if (typeof result === 'boolean') return result
    if (result.ok === true) return true
    if (result.isError === false) return true
    if (result.success === true) return true
    return false
  }

  _reason(tool, n, level, errorClass) {
    const head = level === 'terminate'
      ? '[harness 断路器] 同一操作已连续失败 ' + n + ' 次，本轮强制停止。'
      : level === 'block'
        ? '[harness 断路器] 工具 ' + tool + ' 的相同调用已失败 ' + n + ' 次，现已从可用工具中移除。'
        : '[harness 提示] 相同调用已出现 ' + n + ' 次。'
    if (errorClass === 'deterministic') {
      return head + '\n错误类型：确定性失败（文件不存在/权限/schema）——换工具重试不会改变结果。'
        + '\n请改变目标本身（换路径/换方法）或说明阻塞，不要再用等价方式访问同一目标。'
    }
    return head + '\n请换一种策略，或明确报告卡在哪一步。'
  }

  // 授权恢复（人工/Critic）：解封某个指纹
  authorize(fp, reason = '') {
    const st = this.states.get(fp)
    if (!st) return false
    this.states.delete(fp)
    this._trace({ kind: 'breaker_authorize', fp: fp.slice(0, 80), reason: String(reason).slice(0, 120) })
    return true
  }

  stats() {
    const byState = {}
    for (const st of this.states.values()) byState[st.state] = (byState[st.state] || 0) + 1
    return { tracked: this.states.size, byState }
  }
}

export function makeToolBreaker(cfg, hooks) { return new ToolBreaker(cfg, hooks) }
