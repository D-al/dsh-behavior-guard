// 单测：复读循环修复（2026-11-30，会话级熔断/继续污染/criticDetail/FEP解耦）
import fs from 'node:fs'
let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))
const idx = fs.readFileSync('D:/Brain/publish/dsh-behavior-guard/index.mjs', 'utf8')

console.log('=== P0 会话级熔断 ===')
ok(idx.includes('loopCircuitEnabled: true'), '熔断开关已定义')
ok(idx.includes('if (cfg.loopCircuitEnabled && s0.loopCircuitBroken)'), 'pre-execute 检查熔断')
ok(idx.includes("kind: 'loop_circuit_denied'"), '拒绝工具有 trace')
ok(idx.includes('s.loopCircuitBroken = true'), 'L2 触发时置位')
ok(idx.includes("kind: 'loop_circuit_open'"), '熔断打开有 trace')
ok(idx.includes('if (_substantive && s.loopCircuitBroken)'), '真实用户新指令解除')
ok(idx.includes("kind: 'loop_circuit_reset'"), '解除有 trace')
ok(idx.includes("loopCircuitBroken = false"), '解除置false')

console.log('=== P1 继续不得覆盖目标 ===')
ok(idx.includes('const _substantive = t.length >= 12'), '用户消息有信息量判定')
ok(/如果.*继续.*以初始任务为准|以初始任务为准/.test(idx) || idx.includes('不要被它带偏'), '漂移文案改为初始任务为准')
ok(idx.includes('if (_substantive) {'), 'frame/bdi 只在有信息量时更新')

console.log('=== P1 criticRejected 重置 + 具体维度 ===')
ok(idx.includes('s.safetyFlags.criticRejected = false'), 'turn 重置清 safetyFlags.criticRejected')
ok(idx.includes('state.criticDetail = {'), 'REJECT 时存具体维度')
ok(idx.includes('评审具体原因：'), '闸门文案带具体原因')

console.log('=== P2 FEP 解耦 ===')
ok(idx.includes('const _fepVerified = !!state.stateReadbackOk'), 'fepVerified 不再跳过 verify-on-stop')
ok(!idx.includes('state.fepVerified || state.stateReadbackOk'), '旧的错误合并已移除')

console.log('=== 无信息量判定穷举（复制逻辑独立验证）===')
const isSubstantive = (t) => t.length >= 12 && !/^(继续|嗯|好的|ok|okay|go on|yes)\s*[。.!！~～]*$/i.test(t)
ok(isSubstantive('继续') === false, '"继续" → 无信息量')
ok(isSubstantive('嗯，好的') === false, '"嗯，好的" → 无信息量')
ok(isSubstantive('OK!') === false, '"OK!" → 无信息量')
ok(isSubstantive('请修复 client.js 的嵌入逻辑') === true, '具体指令 → 有信息量')
ok(isSubstantive('继续做下一张卡') === false, '"继续做下一张卡"(6字) → 无信息量（阶段切换非具体任务）')

console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
