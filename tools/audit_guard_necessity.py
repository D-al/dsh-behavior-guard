#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""守卫必要性审计：用反事实+精确率替代 p95 触发频率（2026-12-02）

核心问题：p95 只说明"触发多频繁"，不能说明"该不该有这个守卫"。
本脚本计算三个更科学的指标：

1. **精确率代理（precision proxy）**：守卫拦截时，是否确实处于异常状态
   - D1: escalated=true 表示确认重复探测（非误报）
   - read_denied: reads>=threshold 表示确实重复读同一文件
   - 用 trace 字段直接核验，不靠猜

2. **反事实基线（counterfactual baseline）**：如果没有这个守卫，问题会发生吗？
   - 用"守卫触发后会话是否继续正常完成"判断：
     * 拦截后成功 → 守卫起了作用（拦截有效）
     * 拦截后仍失败/反复触发 → 守卫没解决问题（可能该改机制而非阈值）
   - 关键混淆：守卫触发的会话本身就是异常会话（selection bias），
     必须与该会话的"拦截前状态"对比，不能只看拦截后。

3. **围堵集中度（containment）**：多少会话被多重守卫围堵（controlTotal>=3）
   - 少数会话贡献大部分触发 = 真问题会话（守卫在防真实故障）
   - 触发均匀分散 = 可能是正常行为被误伤

用法：
  python tools/audit_guard_necessity.py --trace <path> [--out <json>]

输出：每个守卫的 precision_proxy / counterfactual_signal / containment / verdict
"""
import argparse
import collections
import json
import sys

# (sid, step, ts) → 后续事件序列，用于判断拦截后行为
GUARDS = ['d1_probe_guard', 'd2_corrector_triggered', 'read_denied',
          'breaker_denied', 'gate_audit_block', 'mind_state', 'verify_on_stop',
          'control_turn', 'handoff_gate', 'fake_verify', 'target_equiv_block']

POLLUTED_KINDS = {'tool_failure', 'tool_result', 'tool_call', 'fake_verify',
                  'diag_preexec', 'diag_turnstop', 'safety_gate_block', 'TMPARG'}


def is_fake(sid):
    s = str(sid or '')
    # 2026-12-02 修正：空 sid 有 79 次 verify_on_stop —— 是诊断/测试残留，必须排除
    return (not s or s in ('s1', 's0', 's2', 'test', 'session-', 'none')
            or s.startswith('s1') or s.startswith('session-') and len(s) <= 12)


def load(trace_path):
    events = []
    for line in open(trace_path, encoding='utf-8', errors='replace'):
        try:
            o = json.loads(line)
        except Exception:
            continue
        sid = str(o.get('sid', ''))
        if is_fake(sid):
            continue
        events.append(o)
    return events


def audit(events):
    by_sid = collections.defaultdict(list)
    for o in events:
        by_sid[str(o.get('sid', ''))].append(o)
    for sid in by_sid:
        by_sid[sid].sort(key=lambda o: (o.get('ts', ''), o.get('step', 0)))

    rows = []
    for kind in GUARDS:
        hits = [o for o in events if o.get('kind') == kind]
        if not hits:
            rows.append({'guard': kind, 'fires': 0, 'verdict': 'DEAD',
                         'note': '从未触发——需判断是默认关还是防未来风险'})
            continue

        # 1) 精确率代理（每命中最多记 1 分，不能重复计数）
        precision_signals = sum(1 for o in hits if (
            o.get('escalated') is True
            or (isinstance(o.get('count'), (int, float)) and o.get('count') >= 3)
            or (isinstance(o.get('reads'), (int, float)) and o.get('reads') >= 3)
        ))
        precision_proxy = precision_signals / len(hits)

        # 2) 反事实信号：拦截后若干事件内会话是否继续推进
        # 注意：_trace.jsonl 是稀疏采样（不是每个 step 都有记录），所以"恢复"只能看
        # 后续是否还有任何活动事件；这是 weak supervision，不是因果效应。
        recovered = 0
        repeated = 0
        comparable = 0
        for o in hits:
            sid = str(o.get('sid', ''))
            ts, step = o.get('ts', ''), o.get('step', 0)
            seq = by_sid.get(sid, [])
            # 按 (ts, step, kind, json指纹) 定位，避免对象身份比较失效
            fingerprint = json.dumps(o, sort_keys=True, ensure_ascii=False)
            idx = next((i for i, e in enumerate(seq)
                        if json.dumps(e, sort_keys=True, ensure_ascii=False) == fingerprint), -1)
            if idx < 0:
                continue
            comparable += 1
            after = seq[idx + 1: idx + 20]
            kinds_after = [e.get('kind') for e in after]
            # 会话继续产生任意活动 = 没被卡死（放宽的信号）
            if any(k in ('tool_result', 'tool_call', 'evidence_cited', 'action_ledger_write',
                         'reflection_mined', 'step_hard_warn') for k in kinds_after):
                recovered += 1
            if kind in kinds_after:
                repeated += 1
        # 用可比较样本做分母，避免"找不到后续"被当成"没恢复"
        recovery_rate = recovered / comparable if comparable else 0
        repeat_rate = repeated / comparable if comparable else 0

        # 3) 围堵集中度：top 10% 会话贡献的触发占比
        by_sid_hits = collections.Counter(str(o.get('sid')) for o in hits)
        ordered = sorted(by_sid_hits.values(), reverse=True)
        top10_n = max(1, len(ordered) // 10)
        top10_share = sum(ordered[:top10_n]) / len(hits)

        # 判定（2026-12-02 修正）
        # 重要教训：第一版把 repeat_rate>=0.3 判为 FIX_MECHANISM，但人工核验发现
        # verify_on_stop 的 n=1→n=2→overflow 是**设计的升级序列**，不是无效循环。
        # 因此重复率不再作为自动判据，只输出供人工参考。
        if precision_proxy >= 0.8 and recovery_rate >= 0.3:
            verdict = 'KEEP'      # 拦截确认异常 + 拦截后能恢复 → 真守卫
            note = '高精确率且拦截后常恢复'
        elif precision_proxy < 0.3 and recovery_rate < 0.3:
            verdict = 'WEAK_SIGNAL'  # 改名：不做"该删"的结论，只标信号弱
            note = '精确率与恢复率双低——信号弱，需人工核验（可能是升级序列/稀疏采样）'
        else:
            verdict = 'REVIEW'
            note = '证据混合；repeat_rate 仅供参考（升级序列会造成假阳性），不可单独决策'

        rows.append({
            'guard': kind, 'fires': len(hits), 'sessions': len(by_sid_hits),
            'precision_proxy': round(precision_proxy, 3),
            'recovery_rate': round(recovery_rate, 3),
            'repeat_rate': round(repeat_rate, 3),
            'top10_share': round(top10_share, 3),
            'verdict': verdict, 'note': note,
        })
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--trace', default='D:/Brain/workspace/bench/_trace.jsonl')
    ap.add_argument('--out', default=None)
    args = ap.parse_args()

    events = load(args.trace)
    rows = audit(events)
    out = {
        '_meta': {
            'source': args.trace,
            'events_after_filter': len(events),
            'method': 'precision proxy (escalated/count>=3) + counterfactual recovery + containment',
            'caveat': 'selection bias: guarded sessions are abnormal to begin with; '
                      'recovery rate is weak supervision, not causal effect',
        },
        'rows': rows,
    }
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if args.out:
        open(args.out, 'w', encoding='utf-8').write(text)
        print('written to', args.out)
    else:
        print(text)

    print('\n=== 守卫必要性审计 ===', file=sys.stderr)
    for r in rows:
        if r['verdict'] == 'DEAD':
            print(f"  {r['guard']:26s} DEAD — {r['note']}", file=sys.stderr)
        else:
            print(f"  {r['guard']:26s} {r['verdict']:14s} fires={r['fires']:4d} "
                  f"precision={r['precision_proxy']:.2f} recovery={r['recovery_rate']:.2f} "
                  f"repeat={r['repeat_rate']:.2f} top10={r['top10_share']:.2f}", file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
