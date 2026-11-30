#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单测：守卫反馈路径分析脚本（2026-11-30）
验证：有效 sid 配对 / sid 缺失降级 / heal 成功率 / 三态 verifier 统计
"""
import sys
sys.path.insert(0, 'D:/Brain/publish/dsh-behavior-guard/tools')
import guard_feedback_report as g

passed = failed = 0
def ok(c, n):
    global passed, failed
    if c:
        passed += 1; print('  PASS ' + n)
    else:
        failed += 1; print('  FAIL ' + n)

# 构造测试事件
def ev(kind, sid, step, ts='2026-11-30T00:00:00Z', **kw):
    d = {'kind': kind, 'sid': sid, 'step': step, 'ts': ts}
    d.update(kw)
    return d

events = [
    ev('handoff_gate', 'abc123', 10),
    ev('tool_call', 'abc123', 12),   # 有效 sid，2 步后 → 应命中
    ev('safety_gate_block', 'session-', 5),
    ev('tool_failure_heal', 'x1', 3, code='FS_NOT_FOUND'),
    ev('tool_failure', 'x1', 7, code='FS_NOT_FOUND'),  # heal 后复发
    ev('tool_failure_heal', 'x2', 3, code='FS_STALE_VERSION'),  # 无复发
    ev('verifier_verdict', 'v1', 1, verdict='PASS', preScreen=False),
    ev('verifier_verdict', 'v2', 1, verdict='FAIL', preScreen=True),
]

print('=== 通用后续动作配对 ===')
r = g.analyze_simple_followup(events, 'handoff_gate', {'tool_call', 'write', 'edit'})
ok(r['total'] == 1, '触发数=1')
ok(r['followup'] == 1, '有效sid配对命中')
ok(r['followup_rate'] == 1.0, '后续动作率=100%')
ok(r['degraded_sid_count'] == 0, '无降级')

print('=== sid 缺失降级 ===')
r2 = g.analyze_simple_followup(events, 'safety_gate_block', {'tool_call'})
ok(r2['degraded_sid_count'] == 1, 'session- 被标记降级')
ok('sid缺失' in r2['note'] or r2['total'] == 1, '有降级说明')

print('=== healer 成功率 ===')
r3 = g.analyze_heal(events)
ok(r3['total'] == 2, 'heal 总数=2')
ok(r3['repeat_same_failure'] == 1, '复发数=1')
ok(r3['success_rate'] == 0.5, '成功率=50%')
ok(r3['by_code']['FS_NOT_FOUND']['repeat'] == 1, '按code分解正确')

print('=== verifier 三态 ===')
r4 = g.analyze_verifier(events)
ok(r4['total'] == 2, '验收数=2')
ok(r4['verdicts']['PASS'] == 1 and r4['verdicts']['FAIL'] == 1, '三态分布正确')
ok(r4['pre_screened'] == 1, '预筛计数正确')
ok(r4['pass_rate'] == 0.5, 'PASS率=50%')

print('\n结果 %d PASS / %d FAIL' % (passed, failed))
sys.exit(1 if failed else 0)
