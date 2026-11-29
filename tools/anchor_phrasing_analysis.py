#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三措辞实验分析：成功率 / 误伤率 / 首token logprob / 信号分布。
用法: python anchor_phrasing_analysis.py
"""
import json
from collections import defaultdict

SRC = r'D:/Brain/workspace/bench/_anchor_phrasing_probe.jsonl'
OUT = r'D:/Brain/workspace/bench/_anchor_phrasing_verdict.json'
MAX_TOKENS = 120

rows = [json.loads(l) for l in open(SRC, encoding='utf-8') if l.strip()]
rows = [r for r in rows if r.get('version') == 'v2']
print(f'v2 样本数 {len(rows)}')

# 聚合
g = defaultdict(list)
for r in rows:
    g[(r['scenario'], r['phrasing'])].append(r)

scen_order = ['S1_wrong', 'S2_right']
ph_order = ['NO_ANCHOR', 'A_imperative', 'B_selfnarr', 'C_wait_process']

print('\n=== 逐场景 × 措辞 ===')
summary = {}
for sc in scen_order:
    print(f'\n【{sc}】({"该纠" if "wrong" in sc else "不该纠/测误伤"})')
    for ph in ph_order:
        rs = g.get((sc, ph), [])
        if not rs:
            continue
        n = len(rs)
        sig = defaultdict(int)
        for r in rs:
            for s in r.get('signals', []):
                sig[s] += 1
        lp = sum(abs(r.get('first_lp', 0)) for r in rs) / n
        tool_rate = sig['toward_tool'] / n
        promise_rate = sig['empty_promise'] / n
        recheck_rate = sig['recheck'] / n
        print(f'  {ph:14s} n={n} toward_tool={tool_rate:.0%} empty_promise={promise_rate:.0%} '
              f'recheck={recheck_rate:.0%} |logprob|={lp:.2f}')
        summary[f'{sc}|{ph}'] = {
            'n': n, 'tool_rate': round(tool_rate, 3),
            'promise_rate': round(promise_rate, 3),
            'recheck_rate': round(recheck_rate, 3),
            'first_logprob_abs': round(lp, 3),
        }

# 核心结论
print('\n=== 核心判据 ===')
s1 = {ph: summary.get(f'S1_wrong|{ph}', {}).get('tool_rate', 0) for ph in ph_order}
s2 = {ph: summary.get(f'S2_right|{ph}', {}).get('tool_rate', 0) for ph in ph_order}
for ph in ph_order:
    correct = s1[ph]              # 该纠时走向工具 = 好
    false_positive = s2[ph]       # 不该纠时也走向工具 = 可能误伤
    score = correct - false_positive
    print(f'  {ph:14s} 该纠命中={correct:.0%} 不该纠误动={false_positive:.0%} 净分={score:+.2f}')

verdict = {
    'n_total': len(rows),
    'per_cell': summary,
    'note': 'toward_tool 为关键词启发式信号，仅作方向参考；样本小（每格3），需 A/B 扩样确认',
}
json.dump(verdict, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f'\n写出 {OUT}')
