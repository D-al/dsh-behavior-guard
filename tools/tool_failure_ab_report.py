#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""工具失败自愈 A/B 效果报告（2026-11-30）

对比改动前后（以 2026-11-30 07:32 为界）的工具失败指标：
- 失败率（tool_failure / tool_call）
- healer 覆盖率（tool_failure_heal / tool_failure）
- 同类失败复发率（heal 后同 code 再失败）
- 新打点（path_fuzzy_candidates / failure_family_*）

用法: python tools/tool_failure_ab_report.py
"""
import json
from datetime import datetime
from collections import defaultdict

TRACE = 'D:/Brain/workspace/bench/_trace.jsonl'
CUTOFF = '2026-11-30T07:32'  # 改动时刻（本地时间，trace 是 UTC 需 +8）

events = []
for l in open(TRACE, encoding='utf-8'):
    try:
        d = json.loads(l)
    except Exception:
        continue
    events.append(d)

# 按 sid+ts 分阶段：改动后 = ts UTC 日期 >= 2026-11-29T23:32
def phase(d):
    ts = str(d.get('ts', ''))
    if ts >= '2026-11-29T23:32':
        return 'after'
    return 'before'

st = defaultdict(lambda: defaultdict(int))
for d in events:
    p = phase(d)
    k = d.get('kind')
    if k == 'tool_call':
        st[p]['calls'] += 1
    elif k == 'tool_failure':
        st[p]['fails'] += 1
        tool = str(d.get('tool', ''))
        if tool in ('read', 'edit'):
            st[p]['fails_' + tool] += 1
    elif k == 'tool_failure_heal':
        st[p]['heals'] += 1
    elif k == 'path_fuzzy_candidates':
        st[p]['fuzzy'] += 1
        if d.get('clear'):
            st[p]['fuzzy_clear'] += 1
    elif k in ('failure_family_trip', 'failure_family_trip_injected'):
        st[p]['family_trip'] += 1
    elif k == 'failure_family_hint':
        st[p]['family_hint'] += 1

print('=== 工具失败自愈 A/B（cutoff 2026-11-30 07:32 本地）===')
print('%-10s %8s %8s %8s %10s %10s' % ('phase', 'calls', 'fails', 'fails%', 'heals', 'coverage%'))
for p in ('before', 'after'):
    s = st[p]
    fr = 100.0 * s['fails'] / s['calls'] if s['calls'] else 0
    cov = 100.0 * s['heals'] / s['fails'] if s['fails'] else 0
    print('%-10s %8d %8d %7.1f%% %10d %9.1f%%' % (p, s['calls'], s['fails'], fr, s['heals'], cov))
print()
print('新打点（after）: fuzzy候选=%d (明确赢家%d) / 族熔断=%d / 族提示=%d' % (
    st['after']['fuzzy'], st['after']['fuzzy_clear'],
    st['after']['family_trip'], st['after']['family_hint']))
print()
print('判据：')
print('  - healer 覆盖率 before 64% → after 目标 85%+')
print('  - 失败率 before read 12.3%/edit 14.9% → after 应下降')
print('  - 族熔断/提示出现说明新机制在工作（需人工确认是否误伤）')
