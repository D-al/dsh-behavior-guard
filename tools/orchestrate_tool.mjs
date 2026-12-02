/**
 * orchestrate —— 编排元工具（2026-12-02）
 *
 * 把「工具编排的语法细节」全部外包：
 *   模型只输出极简 JSON 意图（do/target/after），不写 await/tools./Promise.all/try-catch；
 *   本工具负责解析、校验、拓扑调度、调用真实 smart_* 工具、聚合摘要、错误恢复。
 *
 * 与 smart_* 同源：模型给语义，工具侧做确定性。区别是 smart_* 外包的是单个参数，
 * 这里外包的是「多步之间的语法结构」。
 */
import { parsePlan, schedule, stepArgs } from './orchestration_plan.mjs'
import { makeSmartReadTool } from './smart_read_tool.mjs'
import { makeSmartWriteTool } from './smart_write_tool.mjs'
import { makeSmartGlobTool, makeSmartGrepTool } from './smart_search_tool.mjs'

/** 把工具返回压成一行摘要（不把全文塞回上下文） */
function summarize(name, value) {
  if (!value) return `${name}: (无返回)`
  if (typeof value === 'string') return `${name}: ${value.slice(0, 60)}`
  const parts = []
  if (value.path) parts.push(String(value.path).split(/[\\/]/).pop())
  if (value.totalLines) parts.push(`共${value.totalLines}行`)
  if (value.content) parts.push(`内容${value.content.length}字符`)
  if (value.matches) parts.push(`${value.matches.length}个匹配`)
  if (value.paths) parts.push(`${value.paths.length}个匹配`)
  if (value.message) parts.push(value.message.slice(0, 60))
  if (value.created !== undefined) parts.push(value.created ? '已创建' : '未创建')
  return `${name}: ${parts.join(' / ') || JSON.stringify(value).slice(0, 60)}`
}

export function makeOrchestrateTool(opts = {}) {
  const trace = opts.trace
  const limit = opts.maxSteps ?? 12
  const tools = {
    smart_read: makeSmartReadTool(opts),
    smart_write: makeSmartWriteTool(opts),
    smart_glob: makeSmartGlobTool(opts),
    smart_grep: makeSmartGrepTool(opts),
  }

  return {
    name: 'orchestrate',
    description: '执行一个多步工具计划。你只需给出「做什么」的 JSON 意图，所有语法、依赖调度、参数构造由工具完成。'
      + '格式：{"steps":[{"do":"read|grep|glob|write","target":"路径或模式","in":"可选：grep的文件","content":"可选：write的内容","after":[步骤序号]}]}。'
      + 'do 只能是 read/grep/glob/write；target 用文件名即可（工具会定位）。'
      + 'after 是依赖的第几步（从1开始）；不填则只读步骤并行、写步骤自动排在所有前置步骤之后。'
      + 'content 可写 "$2.count" 引用第2步的结果数量（也支持 $n.text / $n.path），不要自己猜数字。'
      + '最多 ' + limit + ' 步。返回每步的一行摘要。',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: '步骤数组。每步：{do, target, in?, content?, after?}',
          items: {
            type: 'object',
            properties: {
              do: { type: 'string', enum: ['read', 'grep', 'glob', 'write'] },
              target: { type: 'string', description: '文件名/路径/搜索模式，工具会锚定' },
              in: { type: 'string', description: 'grep 限定在哪个文件内' },
              content: { type: 'string', description: 'write 的内容' },
              after: { type: 'array', items: { type: 'number' }, description: '依赖的步骤序号' },
            },
            required: ['do', 'target'],
          },
        },
      },
      required: ['steps'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          steps: { type: 'number' },
          summary: { type: 'string' },
          error: { type: 'string' },
        },
        required: ['ok', 'summary'],
      },
      render: (_args, v) => [{ type: 'text', text: v.summary }],
    },
    isConcurrencySafe: () => false,

    async execute(args) {
      const parsed = parsePlan(args)
      if (!parsed.ok) return { ok: false, summary: '计划无效：' + parsed.reason + '。请按格式重给 steps。' }
      if (parsed.steps.length > limit) return { ok: false, summary: `步骤数 ${parsed.steps.length} 超过上限 ${limit}` }
      const sched = schedule(parsed.steps)
      if (!sched.ok) return { ok: false, summary: '调度失败：' + sched.reason }

      const results = new Map()
      const lines = []
      // 解析 $n.field 引用（语法外包：模型写引用，工具侧取真实中间值）
      const resolveRefs = (step) => {
        const deref = (v) => {
          if (v && typeof v === 'object' && v.refStep) {
            const prev = results.get(v.refStep)
            const val = prev?.[v.refField]
            return val === undefined ? '' : String(val)
          }
          if (v && typeof v === 'object' && v.template) {
            return String(v.template).replace(/\$(\d+)\.(\w+)/g, (_m, n, field) => {
              const val = results.get(Number(n))?.[field]
              return val === undefined ? '' : String(val)
            })
          }
          return v
        }
        const base = stepArgs(step)
        // target 可能是引用
        if (step.targetRef) {
          const key = Object.keys(base)[0]
          base[key] = deref(step.targetRef)
        }
        if (base.content !== undefined) base.content = deref(step.content)
        return base
      }
      for (const batch of sched.batches) {
        // 同批只读：并行执行（语法外包——模型不用写 Promise.all）
        const settled = await Promise.all(batch.map(async (step) => {
          const t = tools[step.tool]
          let value
          try { value = await t.execute(resolveRefs(step)) }
          catch (e) { value = { message: 'Error: ' + String(e).slice(0, 120) } }
          // 统一引用别名：$n.count / $n.text / $n.path —— 模型不用知道每种工具的返回字段
          if (value && typeof value === 'object') {
            if (value.matches) value.count = value.matches.length
            if (value.paths) value.count = value.paths.length
            if (value.content !== undefined) value.text = String(value.content).slice(0, 500)
          }
          trace?.({ ts: new Date().toISOString(), kind: 'orchestrate_step',
            index: step.index, tool: step.tool, target: step.target, after: step.after })
          return { step, value, line: summarize(step.tool, value) }
        }))
        for (const r of settled) {
          results.set(r.step.index, r.value)
          lines.push(`${r.step.index}. ${r.line}`)
        }
      }
      return {
        ok: true,
        steps: parsed.steps.length,
        summary: '编排完成（' + parsed.steps.length + ' 步）：\n' + lines.join('\n')
          + '\n提示：中间结果未进入上下文；如需查看完整内容请单独用 smart_read。',
      }
    },
  }
}
