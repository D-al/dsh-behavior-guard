/**
 * context_fact_card.mjs — 确定性事实卡（2026-12-02）
 *
 * 目标：让 35B 在压缩后看到"该看的"——把可观测事实在写入时就结构化抽取，
 * 压缩后由确定性层重放事实卡，而不是让 35B 事后写自由文本摘要。
 *
 * 依据（调研）：
 *   - Anthropic Effective Context Engineering 2025-09：structured note-taking / just-in-time context
 *   - Claude Code compact：9 段摘要 + 重读最近文件
 *   - MemGPT arXiv:2310.08560：main context + external memory + recall
 *   - 本机已有骨架 index.mjs:4140-4235（todo/排除项/纠错/去重/自检三问）
 *
 * 边界：
 *   ✅ 外包：从 state 结构化字段抽取 9 段事实（路径、参数、错误、todo、用户原话）
 *   ❌ 不外包："为什么放弃方案 X"这类因果语义——前移到决策时由模型填字段，
 *       不事后让 35B 写长摘要（本机 maxTokens:1024 曾致 fail-closed 丢弃整份摘要，空耗 172s）
 *
 * 关键：fact card 是 **append-only 的新消息**，不改写历史 → 零 KV 后缀税。
 */

/** 安全截取：只保留结构化字段，不扫正文当真值 */
const s = (v, n = 120) => String(v ?? '').replace(/\s+/g, ' ').slice(0, n)

/**
 * 生成确定性事实卡（9 段）
 * @param {object} st harness session state
 * @param {object} opts { maxChars: 4096 }
 * @returns {{text:string, sections:string[], truncated:boolean}}
 */
export function buildFactCard(st, opts = {}) {
  if (!st || typeof st !== 'object' || Array.isArray(st)) return { text: '', sections: [], truncated: false }
  const maxChars = opts.maxChars || 4096
  const parts = []
  const add = (title, content) => { if (content) parts.push(`【${title}】${content}`) }

  // 1 目标 —— 用户原话（最高保真，不改写）
  add('目标', s(st.initial, 300))

  // 2 文件锚点 —— 已确认的产物路径（不猜，只取 state 记录的）
  const products = Array.isArray(st.products) ? st.products
    : (st.lastProduct ? [st.lastProduct] : [])
  add('文件锚点', products.slice(-8).map((p) => s(p, 160)).join('；'))

  // 3 工具结论 —— 只取已结构化的证据，不扫结果正文
  const evidence = Array.isArray(st.frame?.evidence) ? st.frame.evidence : []
  add('工具结论', evidence.slice(-6).map((e) => s(e, 80)).join('；'))

  // 4 错误与修复 —— 未闭环纠错（具体值优先）
  const corrections = Array.isArray(st.openCorrections)
    ? st.openCorrections.filter((c) => c && !c.resolved && c.text) : []
  add('未闭环纠错', corrections.slice(-3).map((c, i) => `${i + 1}. ${s(c.text, 160)}`).join('；'))

  // 5 已排除项 —— 防止重试同一死路
  const rejected = Array.isArray(st.rejectedItems) ? st.rejectedItems : []
  add('已排除', rejected.slice(-5).map((r) => s(typeof r === 'object' ? r?.text || r?.reason : r, 100)).join('；'))

  // 6 决策 —— 模型在决策时填的结构化字段（不事后生成）
  const decisions = Array.isArray(st.decisions) ? st.decisions : []
  add('已定决策', decisions.slice(-5).map((d) => s(typeof d === 'object' ? d?.text || d?.reason : d, 120)).join('；'))

  // 7 待办 —— 状态原样保留
  const todos = Array.isArray(st.lastTodos) ? st.lastTodos : []
  if (todos.length) {
    const mark = (t) => (t?.status === 'completed' ? '☑' : t?.status === 'in_progress' ? '◐' : '☐') + s(t?.content, 90)
    add('待办', todos.map(mark).join('；'))
  }

  // 8 验证状态 —— 单一真相源（verification-state.mjs 的枚举）
  const vs = String(st.verificationState || 'NONE')
  add('验证状态', vs === 'NONE' ? '尚未验证' : vs === 'COMMAND' ? '跑过验证命令（弱证据）'
    : vs === 'READBACK' ? '状态回读通过' : vs === 'INDEPENDENT' ? '独立验收通过' : vs)

  // 9 下一步 —— 只写"已知的安全动作"，不编造
  const next = st.nextSafeAction ? s(st.nextSafeAction, 160) : ''
  add('下一步', next)

  let text = '[harness 事实卡 · 压缩后重放，仅结构化事实]\n' + parts.join('\n')
  const truncated = text.length > maxChars
  if (truncated) text = text.slice(0, maxChars) + '\n（事实卡已截断，优先保留前段）'
  return { text, sections: parts.length, truncated }
}

/** 与现有存档签名对比：事实卡是否实质变化（防止重复注入刷屏） */
export function factCardSig(st) {
  return JSON.stringify([
    s(st?.initial, 300),
    Array.isArray(st?.lastTodos) ? st.lastTodos.map((t) => [t?.content, t?.status]) : [],
    Array.isArray(st?.openCorrections) ? st.openCorrections.map((c) => [c?.text, c?.resolved]) : [],
    String(st?.verificationState || 'NONE'),
    (st?.products || []).slice(-3),
  ])
}
