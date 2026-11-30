#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""守卫反馈路径分析（2026-11-30）

针对审计出的"高频孤儿 trace kind"——打了点、有数据，但没有任何脚本按 kind 做业务消费。
本脚本给它们补上**效果分析**（不是只看计数），产出可行动指标。

覆盖的高频孤儿 kind：
- tool_failure_heal：自愈成功率（heal 后同类失败是否再发生）
- d1_probe_guard：重复探测拦截后是否真停止（后续同工具调用数）
- handoff_gate：甩锅拦截后是否真改（后续是否有实质写入）
- evidence_cited / action_ledger_injected：注入后是否被采纳（后续 tool_call 是否引用）
- step_hard_warn/stop：步数硬限触发模式（集中在哪些 sid/step）
- safety_gate_block：早收尾拦截后是否真动手（后续 write 比例）
- skill_card：哪些技能从未注入（覆盖缺口）
- verifier_verdict：新增——三态分布与拦截效果

用法: python tools/guard_feedback_report.py [--top N] [--sid XXX]
"""
import json
import sys
from collections import Counter, defaultdict
from datetime import datetime

TRACE = 'D:/Brain/workspace/bench/_trace.jsonl'
OUT = 'D:/Brain/workspace/bench/_guard_feedback.json'


def load():
    events = []
    for line in open(TRACE, encoding='utf-8'):
        try:
            d = json.loads(line)
        except Exception:
            continue
        sid = str(d.get('sid', ''))
        if sid in ('s1', 'outcome-', 'budget-') or sid.startswith('test'):
            continue
        events.append(d)
    return events


def sig(d):
    """事件签名：sid + step，用于配对"""
    return (str(d.get('sid', '')), int(d.get('step', 0) or 0))


def analyze_heal(ev):
    """tool_failure_heal：heal 后同类失败是否再发生"""
    heals = [d for d in ev if d.get('kind') == 'tool_failure_heal']
    fails = [d for d in ev if d.get('kind') == 'tool_failure']
    repeat = 0
    by_code = defaultdict(lambda: [0, 0])
    for h in heals:
        sid, step = sig(h)
        code = str(h.get('code', ''))
        by_code[code][0] += 1
        # 同 sid、同 code、后续 step 是否再失败
        for f in fails:
            if (str(f.get('sid', '')) == sid and str(f.get('code', '')) == code
                    and int(f.get('step', 0) or 0) > step):
                repeat += 1
                by_code[code][1] += 1
                break
    n = len(heals)
    return {
        'total': n,
        'repeat_same_failure': repeat,
        'success_rate': round(1 - repeat / n, 3) if n else None,
        'by_code': {k: {'n': v[0], 'repeat': v[1],
                        'success': round(1 - v[1] / v[0], 3) if v[0] else None}
                    for k, v in sorted(by_code.items(), key=lambda x: -x[1][0])},
    }


def analyze_simple_followup(ev, trigger_kind, follow_kinds, window=5):
    """通用：触发后 window 步内是否出现后续动作。

    ⚠ 数据质量陷阱：部分历史 trace 的 sid 是 'session-'（旧版截断 bug），
    用 sid 配对会全部落空（实测 handoff/safety_gate 假 0%）。
    修正：sid 无效时用时间窗口（60s）配对，并标注 degraded 数量。
    """
    triggers = [d for d in ev if d.get('kind') == trigger_kind]
    follow = [d for d in ev if d.get('kind') in follow_kinds]

    def ts(d):
        try:
            return datetime.fromisoformat(str(d.get('ts', '')).replace('Z', '+00:00')).timestamp()
        except Exception:
            return 0

    # 预分组：有效 sid 的后续事件
    by_sid = defaultdict(list)
    for f in follow:
        s = str(f.get('sid', ''))
        if s and s != 'session-':
            by_sid[s].append(f)

    with_follow = 0
    degraded = 0
    for t in triggers:
        sid = str(t.get('sid', ''))
        step = int(t.get('step', 0) or 0)
        found = False
        if sid and sid != 'session-':
            for f in by_sid.get(sid, []):
                if step < int(f.get('step', 0) or 0) <= step + window:
                    found = True
                    break
        else:
            degraded += 1
            # 无有效 sid：时间窗口 60s 内同类型后续动作
            tt = ts(t)
            for f in follow:
                ft = ts(f)
                if tt < ft <= tt + 60:
                    found = True
                    break
        if found:
            with_follow += 1
    n = len(triggers)
    return {
        'total': n,
        'followup': with_follow,
        'followup_rate': round(with_follow / n, 3) if n else None,
        'degraded_sid_count': degraded,
        'note': 'sid=session- 用时间窗配对' if degraded else '',
    }


def analyze_skill_coverage(ev):
    used = Counter()
    for d in ev:
        if d.get('kind') == 'skill_card':
            names = str(d.get('names', ''))
            for name in names.split(','):
                if name.strip():
                    used[name.strip()] += 1
    import pathlib
    skill_dir = pathlib.Path('D:/Brain/publish/dsh-behavior-guard/skills')
    all_skills = {p.stem for p in skill_dir.glob('*.md')} if skill_dir.exists() else set()
    never = sorted(all_skills - set(used))
    return {
        'skills_total': len(all_skills),
        'used': dict(used.most_common()),
        'never_injected': never,
        'coverage': round((len(all_skills) - len(never)) / len(all_skills), 3) if all_skills else None,
    }


def analyze_verifier(ev):
    v = [d for d in ev if d.get('kind') == 'verifier_verdict']
    if not v:
        return {'total': 0, 'note': 'Verifier 尚未在真实会话触发（新功能）'}
    c = Counter(str(d.get('verdict', '?')) for d in v)
    pre = sum(1 for d in v if d.get('preScreen'))
    return {
        'total': len(v),
        'verdicts': dict(c),
        'pre_screened': pre,
        'pass_rate': round(c.get('PASS', 0) / len(v), 3),
    }


def main():
    ev = load()
    print('真实事件数:', len(ev))
    report = {
        'generated_at': datetime.now().isoformat(),
        'n_events': len(ev),
        'healer': analyze_heal(ev),
        'd1_probe': analyze_simple_followup(ev, 'd1_probe_guard', {'tool_call', 'write', 'edit'}),
        'handoff': analyze_simple_followup(ev, 'handoff_gate', {'write', 'edit', 'pwsh'}),
        'safety_gate': analyze_simple_followup(ev, 'safety_gate_block', {'write', 'edit', 'pwsh'}),
        'step_hard_warn': analyze_simple_followup(ev, 'step_hard_warn', {'tool_call'}),
        'evidence_cited': analyze_simple_followup(ev, 'evidence_cited', {'tool_call'}),
        'skill_coverage': analyze_skill_coverage(ev),
        'verifier': analyze_verifier(ev),
    }
    print('\n=== 守卫反馈路径效果 ===')
    print('healer 自愈成功率: %.1f%% (%d 次 heal, %d 次同类复发)' % (
        100 * (report['healer']['success_rate'] or 0), report['healer']['total'],
        report['healer']['repeat_same_failure']))
    for name in ('d1_probe', 'handoff', 'safety_gate', 'step_hard_warn', 'evidence_cited'):
        r = report[name]
        deg = r.get('degraded_sid_count', 0)
        flag = '  ⚠%d次sid缺失(可信度低)' % deg if deg else ''
        print('%-16s 触发 %4d 次，后续动作率 %s%s' % (
            name, r['total'],
            '%.1f%%' % (100 * r['followup_rate']) if r['followup_rate'] is not None else 'n/a', flag))
    sc = report['skill_coverage']
    print('技能卡覆盖: %d/%d (%.0f%%)，从未注入: %s' % (
        sc['skills_total'] - len(sc['never_injected']), sc['skills_total'],
        100 * (sc['coverage'] or 0), ','.join(sc['never_injected'][:6])))
    print('Verifier:', report['verifier'])
    json.dump(report, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print('\n写出', OUT)


if __name__ == '__main__':
    main()
