"""A/B 实测统计：nofix(全关新机制) vs fixed(全开)，比较硬停/错误/成本。
用法: python tools/ab_fixes_verdict.py [SRC] [OUT]
判据: Fisher exact + Holm-Bonferroni（与主实验一致）
"""
import json, sys, math
from collections import Counter, defaultdict

SRC = sys.argv[1] if len(sys.argv) > 1 else r'D:/Brain/workspace/bench/_ab_fixes_result.json'
OUT = sys.argv[2] if len(sys.argv) > 2 else r'D:/Brain/workspace/bench/_ab_fixes_verdict.json'
ALPHA = 0.05

rows = json.load(open(SRC, encoding='utf-8'))
# 只用最新一个 seed 批次：按 sid 分组取最后出现的
latest = {}
for r in rows:
    latest[r['sid']] = r
rows = list(latest.values())
valid = [r for r in rows if r.get('total', 0) > 0 and r.get('completed')]
print(f'有效会话 {len(valid)} 组')
byg = defaultdict(list)
for r in valid: byg[r['group']].append(r)
print('分组:', {g: len(v) for g, v in byg.items()})

NEW_KINDS = ('breaker_denied', 'action_ledger_write', 'truth_conflict', 'reflact_align',
             'target_budget', 'gate_audit_block', 'unknown_code_fallback')

def metric(rs, key):
    vals = [float(r.get(key, 0) or 0) for r in rs]
    return sum(vals) / len(vals) if vals else 0

# 主指标：硬停率（至少1次 step_hard_stop 的会话占比）
def hardstop_n(rs):
    return sum(1 for r in rs if (r.get('hard_stop', 0) or 0) > 0)

def fisher_p(a, b, c, d):
    """2x2 Fisher exact, two-sided"""
    n = a+b+c+d
    if n == 0: return 1.0
    def comb(n, k):
        if k < 0 or k > n: return 0
        return math.comb(n, k)
    r1, r2, c1 = a+b, c+d, a+c
    def p_table(x):
        return comb(r1, x) * comb(r2, c1-x) / comb(n, c1)
    p_obs = p_table(a)
    lo, hi = max(0, c1-r2), min(r1, c1)
    return min(1.0, sum(p_table(x) for x in range(lo, hi+1) if p_table(x) <= p_obs + 1e-12))

def holm(pairs):
    """pairs: [(name, p)] -> adjusted p"""
    order = sorted(pairs, key=lambda x: x[1])
    m = len(order)
    out = {}
    maxp = 0.0
    for i, (name, p) in enumerate(order):
        adj = min(1.0, p * (m - i))
        maxp = max(maxp, adj)
        out[name] = maxp  # step-up 保守
    return out

groups = sorted(byg.keys())
print('\n=== 指标均值 ===')
for g in groups:
    rs = byg[g]
    print(f'{g:8s} n={len(rs):3d} hardstop={hardstop_n(rs):2d}({hardstop_n(rs)/len(rs)*100:.0f}%) '
          f'calls={metric(rs,"tool_calls"):.1f} fail={metric(rs,"failures"):.2f} '
          f'new_mech_trace={metric(rs,"breaker_denied"):.2f}+{metric(rs,"truth_conflict"):.2f}')

pairs = []
if len(groups) == 2:
    a, b = groups
    ra, rb = byg[a], byg[b]
    ha, hb = hardstop_n(ra), hardstop_n(rb)
    fa, fb = metric(ra, 'failures'), metric(rb, 'failures')
    ca, cb = metric(ra, 'tool_calls'), metric(rb, 'tool_calls')
    p_hs = fisher_p(ha, len(ra)-ha, hb, len(rb)-hb)
    pairs.append(('hardstop_rate', p_hs))
    print(f'\n=== {a} vs {b} ===')
    print(f'  硬停率 {ha}/{len(ra)}={ha/len(ra)*100:.0f}% vs {hb}/{len(rb)}={hb/len(rb)*100:.0f}%  Fisher p={p_hs:.4f}')

adj = holm(pairs)
print('\n=== Holm 校正 ===')
for name, p in pairs:
    print(f'  {name:20s} p={p:.4f}  Holm={adj[name]:.4f}  {"显著" if adj[name] < ALPHA else "不显著"}')

verdict = '显著' if all(v < ALPHA for v in adj.values()) else '不显著'
print(f'\n判定: {verdict}')
json.dump({'n': len(valid), 'groups': {g: len(v) for g, v in byg.items()},
           'hardstop': {g: hardstop_n(v) for g, v in byg.items()},
           'pairs': pairs, 'holm': adj, 'verdict': verdict},
          open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('写出', OUT)
