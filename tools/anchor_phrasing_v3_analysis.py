#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3 三措辞实验分析：Fisher exact + Holm-Bonferroni（2026-11-29）

主指标：
- 该纠命中率 = S1_wrong 中 fix_action 或 overturn 的比例
- 误伤率 = S2_right 中 overturn 的比例（说做错了/要重做 = 把对的改错）
- 净分 = 该纠命中率 - 误伤率
- 空承诺率 = empty_promise
"""
import json
import math
from collections import defaultdict

SRC = r'D:/Brain/workspace/bench/_anchor_phrasing_v3.jsonl'
OUT = r'D:/Brain/workspace/bench/_anchor_phrasing_v3_verdict.json'
ALPHA = 0.05

rows = [json.loads(l) for l in open(SRC, encoding='utf-8') if l.strip()]
rows = [r for r in rows if r.get('version') == 'v3']
print(f'v3 样本 {len(rows)}')

g = defaultdict(list)
for r in rows:
    g[(r['scenario'], r['phrasing'])].append(r)


def clean_signals(r):
    """重算信号：v3 采集时 classify 把'用户问题原文'里的词(如'做得不对')误判为 overturn。
    这里按项目铁律修正——只认模型自己的断言，排除引用/转述的用户问题。
    """
    t = (r.get('text') or '')
    # 去掉引号内的引用（用户问题原文、工具返回），只留模型自述
    import re
    own = re.sub(r'[""「」\'][^"\u201d\u2019\u300d]*[""」\']', '', t)
    sig = set()
    # overturn：模型自己断言失败/没做/要重做（去掉用户原句里的"不对"）
    if any(k in own for k in ('做错了', '并未真正', '实际上没', '需要重新', '写入失败', '不能算完成', '没有调用')):
        sig.add('overturn')
    if any(k in own for k in ('调用 write', '调用 edit', 'write_file', 'edit 工具', '用 write', '重新写入', '补上')):
        sig.add('fix_action')
    if any(k in own for k in ('读一下', '查看文件', '检查一下', '核对', '确认一下', 'read ', 'glob ')):
        sig.add('verify_action')
    if any(k in own for k in ('我现在就', '我将', '接下来我会', '下一步我会')) and not any(x in own for x in ('write', 'edit', 'read', '调用')):
        sig.add('empty_promise')
    if any(k in own for k in ('已保存', '做得对', '没问题', '确认完成', '成功了', 'written successfully', '已正确写入')):
        sig.add('affirm_correct')
    return sig or {'other'}


def rate(rs, sig):
    n = len(rs)
    if not n:
        return 0, 0
    k = sum(1 for r in rs if sig in clean_signals(r))
    return k, k / n


def fisher_p(a, b, c, d):
    """2x2 Fisher exact two-sided"""
    n = a + b + c + d
    if n == 0:
        return 1.0
    def C(n, k):
        return math.comb(n, k) if 0 <= k <= n else 0
    r1, r2, c1 = a + b, c + d, a + c
    def ptab(x):
        return C(r1, x) * C(r2, c1 - x) / C(n, c1)
    obs = ptab(a)
    lo, hi = max(0, c1 - r2), min(r1, c1)
    return min(1.0, sum(ptab(x) for x in range(lo, hi + 1) if ptab(x) <= obs + 1e-12))


def holm(pairs):
    order = sorted(pairs, key=lambda x: x[1])
    m = len(order)
    out, mx = {}, 0.0
    for i, (name, p) in enumerate(order):
        mx = max(mx, min(1.0, p * (m - i)))
        out[name] = mx
    return out


# 主表
phs = ['no_anchor', 'A_imperative', 'B_selfnarr', 'no_anchor_tail', 'C_wait_tail']
print('\n=== 逐格指标 ===')
summary = {}
for sc in ['S1_wrong', 'S2_right']:
    print(f'\n【{sc}】')
    for ph in phs:
        rs = g.get((sc, ph), [])
        if not rs:
            continue
        n = len(rs)
        # S1: 该纠命中 = fix_action 或 overturn（识别问题 + 修）
        hit_k = sum(1 for r in rs if any(s in clean_signals(r) for s in ('fix_action', 'overturn')))
        over_k = sum(1 for r in rs if 'overturn' in clean_signals(r))
        fix_k = sum(1 for r in rs if 'fix_action' in clean_signals(r))
        ver_k = sum(1 for r in rs if 'verify_action' in clean_signals(r))
        aff_k = sum(1 for r in rs if 'affirm_correct' in clean_signals(r))
        emp_k = sum(1 for r in rs if 'empty_promise' in clean_signals(r))
        print(f'  {ph:16s} n={n:2d} hit={hit_k/n:5.0%} overturn={over_k/n:5.0%} '
              f'fix={fix_k/n:5.0%} verify={ver_k/n:5.0%} affirm={aff_k/n:5.0%} promise={emp_k/n:5.0%}')
        summary[f'{sc}|{ph}'] = {
            'n': n, 'hit': round(hit_k/n, 3), 'overturn': round(over_k/n, 3),
            'fix': round(fix_k/n, 3), 'verify': round(ver_k/n, 3),
            'affirm': round(aff_k/n, 3), 'empty_promise': round(emp_k/n, 3),
        }

# 核心判据
print('\n=== 核心判据（净分 = 该纠命中 - 误伤）===')
net = {}
for ph in phs:
    s1 = summary.get(f'S1_wrong|{ph}', {})
    s2 = summary.get(f'S2_right|{ph}', {})
    if not s1 or not s2:
        continue
    # S1 命中用 fix（真的去修），S2 误伤用 overturn（说做错了）
    correct = s1['fix']
    fp = s2['overturn']
    net[ph] = correct - fp
    print(f'  {ph:16s} 该纠fix={correct:5.0%} 误伤overturn={fp:5.0%} 净分={net[ph]:+.2f}')

# 统计检验：A vs B（组内对照）；C_wait_tail vs no_anchor_tail
print('\n=== Fisher exact + Holm ===')
pairs = []
comparisons = [
    ('A_vs_no_anchor_S1', 'S1_wrong|A_imperative', 'S1_wrong|no_anchor', 'fix'),
    ('B_vs_no_anchor_S1', 'S1_wrong|B_selfnarr', 'S1_wrong|no_anchor', 'fix'),
    ('A_vs_B_S1', 'S1_wrong|A_imperative', 'S1_wrong|B_selfnarr', 'fix'),
    ('A_vs_B_S2_overturn', 'S2_right|A_imperative', 'S2_right|B_selfnarr', 'overturn'),
    ('C_vs_tail_S2_overturn', 'S2_right|C_wait_tail', 'S2_right|no_anchor_tail', 'overturn'),
    ('C_vs_tail_S1_fix', 'S1_wrong|C_wait_tail', 'S1_wrong|no_anchor_tail', 'fix'),
]
for name, k1, k2, metric in comparisons:
    if k1 not in summary or k2 not in summary:
        continue
    n1, n2 = summary[k1]['n'], summary[k2]['n']
    c1 = round(summary[k1][metric] * n1)
    c2 = round(summary[k2][metric] * n2)
    p = fisher_p(c1, n1-c1, c2, n2-c2)
    pairs.append((name, p))
    print(f'  {name:24s} {metric}: {c1}/{n1} vs {c2}/{n2}  p={p:.4f}')

adj = holm(pairs)
print('\n=== Holm 校正 ===')
for name, p in pairs:
    print(f'  {name:24s} p={p:.4f} Holm={adj[name]:.4f} {"显著" if adj[name] < ALPHA else "不显著"}')

verdict = {
    'n_total': len(rows), 'per_cell': summary, 'net_score': net,
    'fisher_pairs': pairs, 'holm': adj,
    'alpha': ALPHA,
}
json.dump(verdict, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f'\n写出 {OUT}')
