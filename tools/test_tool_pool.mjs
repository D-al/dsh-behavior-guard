// test_tool_pool.mjs — 工具池白名单回归测试（2026-12-02）
// 背景：CORE 白名单曾写原生 read/edit/write/glob/grep，而原生已被 restrict deny 卸载；
// 一旦 dynamicToolPoolEnabled 启用，allow 白名单不含 smart_* 会把全部工具裁掉 → 模型无工具可用。
// 本测试锁死：CORE 必须含全部 smart_*、不得含已被卸载的原生名。
import { choosePool, POOL_VERSION } from './dynamic_tool_pool.mjs'

let pass = 0
let fail = 0
const ok = (cond, msg) => { if (cond) { pass++ } else { fail++; console.error('FAIL:', msg) } }

const NATIVE_UNLOADED = ['read', 'edit', 'write', 'glob', 'grep']
const SMART = NATIVE_UNLOADED.map(n => 'smart_' + n)

// 1) 任一分类结果都不得含已卸载的原生工具名，且核心 smart_* 必须在
for (const text of ['读个文件', '搜索网页', '截图', '子代理并行', '', '需要你拍板']) {
  const r = choosePool(text)
  if (!r) continue // 分类不明 → fail-open，不裁剪，合法
  for (const n of NATIVE_UNLOADED) {
    ok(!r.allow.includes(n), `allow 不应含已卸载的 ${n} (text=${text})`)
  }
  for (const n of SMART) {
    ok(r.allow.includes(n), `allow 应含 smart 工具 ${n} (text=${text})`)
  }
  ok(r.allow.includes('pwsh'), `allow 应含 pwsh (text=${text})`)
}

// 2) 版本与结构稳定
ok(typeof POOL_VERSION === 'string' && POOL_VERSION.length > 0, 'POOL_VERSION 应为非空字符串')

console.log(`tool_pool: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
