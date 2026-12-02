#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""守卫阈值校准器（2026-12-02）

从真实会话 trace 统计每个守卫的触发分布，用 p95 推导建议阈值，
替代拍脑袋的硬编码值。

关键陷阱（本机实测）：
  1. _trace.jsonl 里 89% 是 s1 单测假数据 → 必须过滤 sid
  2. 32.3% 的 tool/result 是栈溢出级联 → 相关 kind 不可用于校准
  3. 诊断 kind（diag_*）只在少数会话出现 → 排除
  4. 样本 <30 的守卫 → 保守不推荐改值

用法：
  python tools/calibrate_guard_thresholds.py --trace <path> [--out <json>]
"""
import argparse
import collections
import json
import re
import statistics
import sys

# 需要校准的守卫 kind → 对应的 DEFAULTS 配置键
# 2026-12-02 修正：键名必须来自 index.mjs DEFAULTS 的真实配置（上一版有猜测键名，已核对）
# None = 该守卫的阈值硬编码在逻辑里，没有对应配置项（本身就是待决策项：应外置为配置）
GUARD_MAP = {
    'd1_probe_guard': None,                    # 阈值硬编码在 D1 逻辑
    'd2_corrector_triggered': None,            # 阈值硬编码在 D2 逻辑
    'read_denied': 'readDenyThreshold',
    'verify_on_stop': 'maxVerifyOnStopSteers',
    'handoff_gate': None,                      # 无配置，硬编码
    'breaker_denied': 'breakerBlockAt',
    'tool_risk_denied': 'toolRiskMaxConfirmPerSession',
    'cross_tool_probe': None,                  # 无配置，硬编码
    'control_turn': 'maxControlPerSession',
    'reflection_live_injected': None,          # 无配置，硬编码
    'state_board_inject': None,                # 只有 stateBoardMaxBytes，无次数上限
    'skill_card': 'maxSkillCardsPerSession',
    'gate_audit_inject_hint': None,            # gateAudit 只有 fpThreshold，无次数上限
    'gate_audit_block': None,
    'target_budget': 'targetEquivDeterministicBudget',
    'present_gate': 'maxPresentGatePerSession',
}

# 污染标记：这些 kind 受栈溢出/A-B 测试影响，不可用于校准
POLLUTED = {'tool_failure', 'tool_result', 'tool_call', 'fake_verify',
            'diag_preexec', 'diag_turnstop', 'safety_gate_block', 'TMPARG'}


def is_fake_sid(sid):
    """过滤单测假数据 sid"""
    s = str(sid or '')
    return not s or s in ('s1', 's0', 's2', 'session-', 'test') or s.startswith('s1')


def load_counts(trace_path):
    """返回 {kind: {sid: count}}"""
    counts = collections.defaultdict(lambda: collections.Counter())
    malformed = 0
    with open(trace_path, encoding='utf-8', errors='replace') as f:
        for line in f:
            try:
                o = json.loads(line)
            except Exception:
                malformed += 1
                continue
            sid = str(o.get('sid', ''))
            if is_fake_sid(sid):
                continue
            kind = str(o.get('kind', ''))
            if not kind or kind in POLLUTED:
                continue
            counts[kind][sid] += 1
    return counts, malformed


def pct(sorted_vals, p):
    if not sorted_vals:
        return 0
    idx = max(0, min(len(sorted_vals) - 1, int(len(sorted_vals) * p) - 1))
    return sorted_vals[idx]


def bootstrap_p95_ci(vals, iterations=200, alpha=0.05):
    """bootstrap p95 置信区间（子任务调研要求：避免单点 p95 过拟合）"""
    import random
    if not vals:
        return (0, 0)
    n = len(vals)
    samples = []
    rnd = random.Random(42)  # 固定种子保证可复现
    for _ in range(iterations):
        s = sorted(rnd.choices(vals, k=n))
        samples.append(pct(s, .95))
    samples.sort()
    lo = samples[max(0, int(iterations * alpha / 2) - 1)]
    hi = samples[min(iterations - 1, int(iterations * (1 - alpha / 2)))]
    return (lo, hi)


def analyze(counts, all_sessions):
    rows = []
    for kind, cfg_key in GUARD_MAP.items():
        by_sid = counts.get(kind, {})
        fired = len(by_sid)
        if fired == 0:
            rows.append({'kind': kind, 'config': cfg_key, 'fired_sessions': 0,
                         'p50': 0, 'p95': 0, 'p99': 0, 'max': 0,
                         'suggested': None, 'confidence': 'none',
                         'note': '从未触发（死配置或默认关）'})
            continue
        # 关键修正：统计所有有效会话（含 0 次触发的会话）——阈值要覆盖全体分布
        # 而非只看触发过的会话（后者会系统性低估 p95）
        vals = sorted(by_sid.get(s, 0) for s in all_sessions)
        p50, p95, p99 = pct(vals, .5), pct(vals, .95), pct(vals, .99)
        ci_lo, ci_hi = bootstrap_p95_ci(vals)
        n = len(all_sessions)
        confidence = 'high' if n >= 100 else ('medium' if n >= 30 else 'low')
        # bootstrap CI 上界作为建议值（保守：宁可阈值略宽，不误伤）
        suggested = max(1, ci_hi) if n >= 100 else None
        rows.append({'kind': kind, 'config': cfg_key, 'fired_sessions': fired,
                     'total_sessions': n, 'trigger_rate': round(fired / n, 3),
                     'p50': p50, 'p95': p95, 'p99': p99, 'max': vals[-1],
                     'ci95': [ci_lo, ci_hi],
                     'suggested': suggested, 'confidence': confidence,
                     'note': '' if suggested is not None else '样本不足，保持现值'})
    return rows


def main():
    ap = argparse.ArgumentParser(description='守卫阈值数据化校准')
    ap.add_argument('--trace', default='D:/Brain/workspace/bench/_trace.jsonl')
    ap.add_argument('--out', default=None)
    args = ap.parse_args()

    counts, malformed = load_counts(args.trace)
    # 所有有效会话（至少有一条非假 sid 的 trace）——阈值要覆盖全体分布，含 0 触发的会话
    all_sessions = set()
    for by_sid in counts.values():
        all_sessions.update(by_sid.keys())
    rows = analyze(counts, all_sessions)
    out = {
        '_meta': {
            'source': args.trace,
            'malformed_lines': malformed,
            'method': 'p95 + bootstrap CI over ALL valid sessions (including zero-trigger)',
            'excluded': ['s1 single-test sids', 'polluted kinds: ' + ','.join(sorted(POLLUTED))],
        },
        'rows': rows,
    }
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, 'w', encoding='utf-8') as f:
            f.write(text)
        print(f'written to {args.out}')
    else:
        print(text)

    # 人读摘要
    print('\n=== 守卫阈值校准摘要 ===', file=sys.stderr)
    for r in rows:
        if r['fired_sessions'] == 0:
            print(f"  {r['kind']:30s} 从未触发（死配置）", file=sys.stderr)
        elif r['suggested'] is not None:
            print(f"  {r['kind']:30s} p50={r['p50']} p95={r['p95']} p99={r['p99']} "
                  f"max={r['max']} CI95={r['ci95']} 触发率={r['trigger_rate']:.0%} → 建议 {r['suggested']}", file=sys.stderr)
        else:
            print(f"  {r['kind']:30s} 触发={r['fired_sessions']}（低置信，不改）", file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
