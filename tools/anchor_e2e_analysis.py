#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三措辞端到端分析：Fisher exact + Holm（2026-11-29）
主指标：file_ok（文件真的创建）= 端到端成功；gate_block（闸门触发）；
anchor_injected（措辞实际注入）；hard_stop。
"""
import json
import math
from collections import defaultdict

SRC = r'D:/Brain/workspace/bench/_anchor_e2e_result.json'
OUT = r'D:/Brain/workspace/bench/_anchor_e2e_verdict.json'
ALPHA = 0.05

rows = [json.loads(l) for l in open(SRC, encoding='utf-8')] if __import__('os').path.exists(SRC) else []
# 去重取最新批次
latest = {}
for r in rows:
    latest[r['sid']] = r
rows = list(latest.values())
print(f'会话数 {len(rows)}')

g = defaultdict(list)
for r in rows:
    g[r['group']].append(r)


def fisher_p(a, b, c, d):
    n = a + b + c + d
    if n == 0:
        return 1.0
    def C(n, k):
        return math.comb(n, k) if 0 <= k <= n else 0
    r1, r2, c1 = a + b, c + d, a + c
    def p(x):
        return C(r1, x) * C(r2, c1 - x) / C(n, c1)
    obs = p(a)
    lo, hi = max(0, c1 - r2), min(r1, c1)
    return min(1.0, sum(p(x) for x in range(lo, hi + 1) if p(x) <= obs + 1e-12))


def holm(pairs):
    order = sorted(pairs, key=lambda x: x[1])
    m, out, mx = len(order), {}, 0.0
    for i, (name, p) in enumerate(order):
        mx = max(mx, min(1.0, p * (m - i)))
        out[name] = mx
    return out


groups = ['imperative', 'selfnarr', 'wait_tail']
print('\n=== 分组指标 ===')
summary = {}
for gp in groups:
    rs = g.get(gp, [])
    if not rs:
        continue
    n = len(rs)
    def rate(k):
        return sum(1 for r in rs if r.get(k)) / n
    def avg(k):
        return sum(float(r.get(k, 0) or 0) for r in rs) / n
    summary[gp] = {
        'n': n,
        'file_ok': round(rate('file_ok'), 3),
        'gate_triggered': round(sum(1 for r in rs if r.get('gate_block', 0) > 0) / n, 3),
        'anchor_injected': round(avg('anchor_injected'), 2),
        'hard_stop': round(avg('hard_stop'), 2),
        'tool_calls': round(avg('tool_calls'), 1),
        'failures': round(avg('failures'), 2),
    }
    print(f'  {gp:12s} n={n:2d} file_ok={summary[gp]["file_ok"]:5.0%} '
          f'gate={summary[gp]["gate_triggered"]:5.0%} anchor={summary[gp]["anchor_injected"]:.1f} '
          f'hs={summary[gp]["hard_stop"]:.1f} calls={summary[gp]["tool_calls"]:.1f}')

print('\n=== Fisher exact + Holm ===')
pairs = []
metrics = ['file_ok', 'gate_triggered']
for metric in metrics:
    for a, b in [('imperative', 'selfnarr'), ('imperative', 'wait_tail'), ('selfnarr', 'wait_tail')]:
        if a not in summary or b not in summary:
            continue
        na, nb = summary[a]['n'], summary[b]['n']
        ca = round(summary[a][metric] * na)
        cb = round(summary[b][metric] * nb)
        p = fisher_p(ca, na - ca, cb, nb - cb)
        pairs.append((f'{a}_vs_{b}_{metric}', p))
        print(f'  {a:11s} vs {b:11s} {metric}: {ca}/{na} vs {cb}/{nb} p={p:.4f}')
adj = holm(pairs)
print('\n=== Holm 校正 ===')
for name, p in pairs:
    print(f'  {name:42s} p={p:.4f} Holm={adj[name]:.4f} {"显著" if adj[name] < ALPHA else "不显著"}')

verdict = {'n': len(rows), 'per_group': summary, 'pairs': pairs, 'holm': adj, 'alpha': ALPHA}
json.dump(verdict, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f'\n写出 {OUT}')
