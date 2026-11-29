#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""水位触发 + 三级分诊 + 循环开关（Self-Harness v2 阶段 1，2026-11-29）

设计纪律（docs/SELF_HARNESS_V2_THRESHOLD_REVIEW_20261129.md）：
- 零新增 → 完全休眠（不扫盘、不启动 35B、不消耗 token）
- 三级分诊：P0 立即修 / P1 顺带修（攒批）/ P2 归档
- 人只管 _harness_loop.json 的 running 布尔，不审单条候选

纯函数，零 I/O（读写由调用方 watcher 负责），便于单测。
"""
import json
import os

LOOP_PATH = r'D:/Brain/workspace/bench/_harness_loop.json'

# 唤醒阈值（经验起点，需实测调）
DEFAULT_WAKE = {
    'new_signatures': 20,   # 新失败签名数
    'new_traces': 50,       # 新 trace 行数
}

# P0 高危签名：命中即立即提案（verify 闸门被短路 / 误拦超阈值 / 连续硬停 / 交付绕过）
P0_SIGNATURES = (
    'verify_short_circuit', 'verify_bypassed', 'diag_turnstop_zero',
    'false_positive_spike', 'breaker_false_deny',
    'step_hard_stop', 'hard_stop_streak', 'handoff_bypass',
    'safety_gate_block', 'present_gate_bypass',
)

# P1 中低危：攒批，留到下次顺带修（不立即启动 35B）
P1_SIGNATURES = (
    'd1_probe_guard', 'tool_detour', 'tool_failure', 'unknown_code_fallback',
    'target_equiv_block', 'intent_drift', 'truth_conflict', 'recall_blind',
)


def load_loop(path=LOOP_PATH):
    """读循环开关。文件不存在/损坏 → 默认停机（fail-closed）。"""
    try:
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        return {
            'running': bool(d.get('running', False)),
            'paused_by': d.get('paused_by', ''),
            'ts': d.get('ts', ''),
        }
    except Exception:
        return {'running': False, 'paused_by': 'fail-closed', 'ts': ''}


def triage(signatures, seen_before=None):
    """三级分诊。signatures: 新签名列表[str]；seen_before: 已归档签名集合。
    返回 {'p0': [...], 'p1': [...], 'p2': [...]}（去重后）。
    """
    seen = set(seen_before or [])
    out = {'p0': [], 'p1': [], 'p2': []}
    for s in signatures:
        name = str(s)
        if name in seen:
            continue  # 已在 critbank/已归档 → 不重复提案
        if any(h == name or h in name for h in P0_SIGNATURES):
            out['p0'].append(name)
        elif any(m == name or m in name for m in P1_SIGNATURES):
            out['p1'].append(name)
        else:
            out['p2'].append(name)
    for k in out:
        out[k] = list(dict.fromkeys(out[k]))
    return out


def should_wake(state, new_signatures, new_traces, wake_cfg=None, loop=None):
    """是否唤醒一轮提案。
    条件：running=True 且（命中 P0 高危）或（水位达到阈值）。
    零新增恒返回 False——这是"零新增零动作"的核心保证。
    """
    wake = {**DEFAULT_WAKE, **(wake_cfg or {})}
    loop = loop or {'running': False}
    if not loop.get('running'):
        return {'wake': False, 'reason': 'loop_paused'}
    if not new_signatures and not new_traces:
        return {'wake': False, 'reason': 'no_new_data'}
    t = triage(new_signatures, state.get('archived_signatures', []))
    if t['p0']:
        return {'wake': True, 'reason': 'p0_immediate', 'triage': t}
    if len(new_signatures) >= wake['new_signatures'] or new_traces >= wake['new_traces']:
        return {'wake': True, 'reason': 'water_mark', 'triage': t}
    return {'wake': False, 'reason': 'below_water_mark', 'triage': t}


def should_propose(triage_result, p1_queue, batch_size=5):
    """P0 立即提案；P1 攒够 batch_size 才批量提案；P2 从不提案。"""
    if not triage_result:
        return False, 'no_triage'
    if triage_result.get('p0'):
        return True, 'p0'
    if len(p1_queue) >= batch_size:
        return True, 'p1_batch'
    return False, 'p1_queued'


def extract_signatures(trace_rows):
    """从新 trace 行提取失败签名（kind 字段）。零 LLM、纯字段读取。"""
    return [str(r.get('kind', '')) for r in trace_rows if r.get('kind')]
