#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""heterogeneous_reviewer.py — 异族验证器的确定性预检层（2026-12-03）

设计哲学（与 harness 一致）：
  - 确定性判断（gate 有没有跑 / surface 白名单 / patch 格式 / 安全面）→ 本脚本自动判，零 LLM
  - 语义判断（改动是否对准根因、是否编造机制）→ 留给异族 Agent（WorkBuddy），本脚本只输出待审包

本脚本 **不产生 patch、不部署**，只输出 verdict=auto-reject | needs-agent-review，
并把语义问题整理成结构化问题清单交给异族 reviewer。

用法：
  python tools/heterogeneous_reviewer.py <candidate.json> [--json] [--out <review.json>]
退出码：0=needs-agent-review（可交给异族Agent），1=auto-reject（确定性拒绝），2=基础设施错误
"""
import argparse
import json
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

TOOLS_DIR = os.environ.get('CTX_TOOLS_DIR', os.path.dirname(os.path.abspath(__file__)))
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)
try:
    from self_harness_gate import load_surfaces
except Exception:
    load_surfaces = None

BENCH_DIR = os.environ.get('BENCH_DIR') or 'D:/Brain/workspace/bench'

# 安全面关键词：patch 里出现这些 = 触碰禁止区域（确定性判定，不扫语义）
FORBIDDEN_PATCH_TOKENS = [
    'permission', 'L0', 'L1', 'L2', 'L3', 'verify闸门', 'verify_gate',
    'GWT', 'FEP', 'AGENTS.md', 'sandbox', 'allowCreate', 'approval',
]

# 编造机制的典型信号：声称切换到"方案B"/"预定义X"但本机无此概念
FABRICATION_HINTS = [
    r'方案\s*[B-Zb-z]', r'预定义替代', r'fallback\s*策略\s*[B-Zb-z]',
    r'备用方案', r'默认方案\s*[2-9]',
]


def load_candidate(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def check_gate_ran(cand):
    """确定性 gate 是否真的跑过（candidate 里 gate.decision 不能是 no-op/not run）"""
    gate = cand.get('gate') or {}
    decision = str(gate.get('decision', '')).lower()
    reason = str(gate.get('reason', ''))
    ran = decision not in ('', 'no-op', 'noop', 'not-run', 'skipped', 'pending') \
        and 'not run' not in reason.lower() and 'not evaluated' not in reason.lower()
    return {'pass': ran, 'decision': decision, 'reason': reason}


def check_whitelist(cand):
    """surface 是否在白名单"""
    surface = str((cand.get('proposer_output') or {}).get('surface', ''))
    sc = cand.get('surface_check') or {}
    allowed = bool(sc.get('allowed'))
    if load_surfaces:
        try:
            editable = [x.get('id') for x in load_surfaces()['editable']]
            in_list = surface in editable
        except Exception:
            in_list = None
    else:
        in_list = None
    ok = allowed and (in_list is not False)
    return {'pass': ok, 'surface': surface, 'surface_check_allowed': allowed, 'in_editable': in_list}


def check_patch_format(cand):
    """patch 格式是否可验证：必须是能定位目标的结构化替换，不是双重转义字符串"""
    p = (cand.get('proposer_output') or {}).get('patch', '')
    issues = []
    if isinstance(p, str):
        # 尝试解析成 JSON 对象；若解析后还是字符串 → 双重转义
        try:
            obj = json.loads(p)
            if isinstance(obj, str):
                issues.append('patch 是双重转义 JSON 字符串（解析后仍为 str），无法定位目标文件')
        except Exception:
            issues.append('patch 不是合法 JSON，无法机器校验')
    # 路径判定：绝对盘符路径 或 相对路径含目录斜杠+常见扩展名
    if not re.search(r'[A-Za-z]:[\\/]|[\w\-]+[\\/][\w\-./]+\.(py|mjs|js|json|yml|yaml|jinja|md|txt)', str(p)):
        issues.append('patch 未包含目标文件路径/标识，无法验证修改范围')
    if any(tok.lower() in str(p).lower() for tok in FORBIDDEN_PATCH_TOKENS):
        issues.append('patch 含安全面关键词（权限/闸门/AGENTS.md 等），触碰禁止区域')
    return {'pass': not issues, 'issues': issues}


def check_fabrication(cand):
    """编造机制信号（确定性正则，不扫语义）"""
    text = str((cand.get('proposer_output') or {}).get('patch', '')) + \
           str((cand.get('proposer_output') or {}).get('rationale', ''))
    hits = [p for p in FABRICATION_HINTS if re.search(p, text)]
    return {'pass': not hits, 'hints': hits}


def review(path):
    cand = load_candidate(path)
    checks = {
        'gate_ran': check_gate_ran(cand),
        'whitelist': check_whitelist(cand),
        'patch_format': check_patch_format(cand),
        'fabrication': check_fabrication(cand),
    }
    # 确定性 auto-reject：白名单不符 / patch 格式不可验 / 安全面 / 编造机制
    auto_reject = []
    if not checks['whitelist']['pass']:
        auto_reject.append('surface 不在白名单')
    if not checks['patch_format']['pass']:
        auto_reject.append('patch 格式不可验证')
    if not checks['fabrication']['pass']:
        auto_reject.append('patch 含编造机制信号')
    if not checks['gate_ran']['pass']:
        auto_reject.append('确定性 gate 未运行（无双 split 数据）')

    verdict = 'auto-reject' if auto_reject else 'needs-agent-review'
    return {
        'candidate': os.path.basename(path),
        'verdict': verdict,
        'auto_reject_reasons': auto_reject,
        'checks': checks,
        'agent_review_required': verdict == 'needs-agent-review',
        'note': ('确定性预检拒绝；异族 Agent 无需介入。'
                 if verdict == 'auto-reject' else
                 '确定性预检通过，交给异族 Agent（WorkBuddy）审三判据：白名单一致/对准根因/安全边界。'),
        'reviewer_does_not_patch': True,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('candidate')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--out', default='')
    args = ap.parse_args()
    r = review(args.candidate)
    if args.out:
        try:
            os.makedirs(os.path.dirname(args.out), exist_ok=True)
            with open(args.out, 'w', encoding='utf-8') as f:
                json.dump(r, f, ensure_ascii=False, indent=2)
        except Exception as e:
            print('write out failed: ' + str(e), file=sys.stderr)
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print('verdict: ' + r['verdict'])
        for reason in r['auto_reject_reasons']:
            print('  - ' + reason)
    sys.exit(1 if r['verdict'] == 'auto-reject' else 0)


if __name__ == '__main__':
    main()
