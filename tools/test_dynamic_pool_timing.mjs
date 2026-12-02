// test_dynamic_pool_timing.mjs — M4 动态工具池时机修复回归（2026-12-02）
// 锁死：CORE 含全部 smart_*、不含原生；choosePool 分类与 fail-open 正确；
// PERMANENT_DENY 已导出（inbox/inserted 监听器要用）。
import { choosePool, PERMANENT_DENY, applyPoolOnce } from './dynamic_tool_pool.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('FAIL:', m) } }

const SMART = ['smart_read', 'smart_edit', 'smart_write', 'smart_glob', 'smart_grep']
const NATIVE = ['read', 'edit', 'write', 'glob', 'grep']

// 1) 分类决策
const research = choosePool('搜索最新新闻')
ok(research?.profile === 'research' && research.allow.includes('web_search'), 'research 分类应加 web_search')
const image = choosePool('截图看看')
ok(image?.profile === 'image' && image.allow.includes('read_image'), 'image 分类应加 read_image')
const core = choosePool('读个文件')
ok(core?.profile === 'core-only', '普通任务应 core-only')

// 2) 多命中 >2 → fail-open
const ambiguous = choosePool('搜索图片子代理计划')
ok(ambiguous === null || ambiguous === undefined, '多场景命中应 fail-open 不裁剪')

// 3) 硬边界：所有 allow 都含 smart_*、不含原生
for (const text of ['读文件', '搜索网页', '截图', '子代理', '']) {
  const r = choosePool(text)
  if (!r) continue
  for (const n of SMART) ok(r.allow.includes(n), `${text}: allow 应含 ${n}`)
  for (const n of NATIVE) ok(!r.allow.includes(n), `${text}: allow 不应含原生 ${n}`)
  for (const n of PERMANENT_DENY) ok(!r.allow.includes(n), `${text}: allow 不应含永久禁用 ${n}`)
}

// 4) PERMANENT_DENY 已导出（新监听器依赖）
ok(Array.isArray(PERMANENT_DENY) && PERMANENT_DENY.length > 0, 'PERMANENT_DENY 应导出为非空数组')

// 5) applyPoolOnce 仍可用（旧路径保留兼容）
ok(typeof applyPoolOnce === 'function', 'applyPoolOnce 应仍导出')

console.log(`dynamic_pool_timing: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
