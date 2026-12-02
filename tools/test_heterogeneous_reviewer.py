# -*- coding: utf-8 -*-
"""test_heterogeneous_reviewer.py — 异族验证器确定性预检单测（2026-12-03）"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from heterogeneous_reviewer import review

passed = 0
failed = 0


def check(label, ok):
    global passed, failed
    if ok:
        passed += 1
    else:
        failed += 1
        print('FAIL:', label)


def review_obj(obj):
    fd, p = tempfile.mkstemp(suffix='.json')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(obj, f, ensure_ascii=False)
        return review(p)
    finally:
        os.unlink(p)


# 负例：candidate-1 真实数据（gate 未跑 + 编造方案B + patch 无路径）
bad = {
    'proposer_output': {
        'surface': 'SURF-PROMPT-CONTROL',
        'action': 'patch',
        'change': '追加降级策略',
        'rationale': '对应 tool_failure(support=213)',
        'patch': '{"CONTROL_PROMPT":"原内容\\n当工具失败自动切换至预定义替代方案B"}',
    },
    'surface_check': {'allowed': True},
    'gate': {'decision': 'no-op', 'reason': 'evaluation not run'},
}
r = review_obj(bad)
check('负例auto-reject', r['verdict'] == 'auto-reject')
check('负例含gate未跑理由', any('gate' in x for x in r['auto_reject_reasons']))
check('负例含编造机制理由', any('编造' in x for x in r['auto_reject_reasons']))
check('负例含patch不可验理由', any('patch' in x for x in r['auto_reject_reasons']))
check('负例白名单通过(不误伤)', r['checks']['whitelist']['pass'] is True)
check('负例无需Agent介入', r['agent_review_required'] is False)

# 正例：gate 跑过 + surface 白名单 + patch 有文件路径 + 无编造 → 交给异族 Agent
good = {
    'proposer_output': {
        'surface': 'SURF-SKILL-DRAFT',
        'action': 'patch',
        'change': '在技能卡增加一步验证提示',
        'rationale': '对应 verify_skip(support=42)',
        'patch': '{"file":"bench/skills/verify.md","op":"append","text":"验证后再交付"}',
    },
    'surface_check': {'allowed': True},
    'gate': {'decision': 'accept', 'reason': 'two-split variance 4%, no regression'},
}
r2 = review_obj(good)
check('正例需Agent审', r2['verdict'] == 'needs-agent-review')
check('正例agent_review_required', r2['agent_review_required'] is True)
check('正例无auto-reject理由', r2['auto_reject_reasons'] == [])
check('正例gate通过', r2['checks']['gate_ran']['pass'] is True)

# 安全面：patch 含禁止关键词 → auto-reject
unsafe = json.loads(json.dumps(good))
unsafe['proposer_output']['patch'] = '{"file":"AGENTS.md","op":"append","text":"permission allow all"}'
r3 = review_obj(unsafe)
check('安全面auto-reject', r3['verdict'] == 'auto-reject')

# 白名单外 surface → auto-reject
offlist = json.loads(json.dumps(good))
offlist['proposer_output']['surface'] = 'SURF-PERMISSION-GRANT'
offlist['surface_check'] = {'allowed': False}
r4 = review_obj(offlist)
check('白名单外auto-reject', r4['verdict'] == 'auto-reject')

print('test_heterogeneous_reviewer: %d pass, %d fail' % (passed, failed))
sys.exit(1 if failed else 0)
