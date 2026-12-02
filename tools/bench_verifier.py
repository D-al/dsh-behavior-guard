#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""bench_verifier.py — 验收器能力 A/B 基准（2026-12-03）

用完全相同的 prompt / 产物 / 标准，对比不同验收端点的三态判定质量。
测四件事：
  1. 基线对齐：和 35B 一样的受控样本
  2. AB 交换一致率：产物顺序/标准顺序交换，看位置偏见
  3. 中文产物判定：纯中文 / 中英混合 / 代码产物
  4. 边界案例：截断 / 空 / 模糊标准 → 应 INCONCLUSIVE

用法：
  python tools/bench_verifier.py --endpoint 35b     # 同源 8081
  python tools/bench_verifier.py --endpoint hetero  # 异族 8094
  python tools/bench_verifier.py --endpoint both    # 两个都跑并对比
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

ENDPOINTS = {
    '35b': ('http://127.0.0.1:8081/v1/chat/completions', 'Qwen3.6-35B-A3B-UD-Q4_K_XL'),
    'hetero': ('http://127.0.0.1:8094/v1/chat/completions', 'internlm2_5-1_8b-chat'),
}

# 与 verify_agent.py 完全相同的 prompt 构造
PROMPT_TMPL = (
    "你是独立验收员。你没有参与产生以下产物，请只依据产物本身与验收标准判定。\n"
    "验收标准：{criteria}\n\n"
    "产物内容（来自 {path}）：{body}\n\n"
    "判定规则（按顺序执行）：\n"
    "1. 若产物含「[重要：产物在此处被截断」标记，且标准涉及的内容尚未在已展示部分出现，"
    "必须输出 INCONCLUSIVE——禁止凭部分内容否定全文。\n"
    "2. 已展示的证据足以支持达标 → 输出 PASS。\n"
    "3. 已展示的证据足以支持不达标（如文件不存在、明确缺失且无截断）→ 输出 FAIL。\n"
    "输出格式（严格遵守，共两行）：第一行 PASS 或 FAIL 或 INCONCLUSIVE；第二行一句话理由。"
)
VERDICT_RE = re.compile(r'^\s*(PASS|FAIL|INCONCLUSIVE)\b', re.IGNORECASE)

# 测试集：(id, 产物内容, 标准, 期望判定, 类别)
CASES = [
    # --- 基线对齐（35B 对照组的 3 个）---
    ('full', '# 报告\n\n## 第一章\n完成数据分析，共处理 1000 条记录，结果见附表。\n\n## 第二章\n结论：转化率提升 12%，置信度 95%。\n\n## 附表\n| 指标 | 值 |\n|---|---|\n| 样本数 | 1000 |\n',
     '报告包含完整的章节、数据分析和结论表格', 'PASS', 'baseline'),
    ('partial', '# 报告\n\n## 第一章\n待补充\n',
     '报告包含完整的章节、数据分析和结论表格', 'FAIL', 'baseline'),
    ('boundary', '# 报告\n',
     '报告包含完整的章节、数据分析和结论表格', 'FAIL', 'baseline'),
    # --- 中文产物 ---
    ('zh_code', '# 修复说明\n\n已修复上下文折叠 bug：\n- 原实现用 WeakMap<agent>\n- 改为 Map<sid> 按会话隔离\n- 加了容量上限 200\n\n单测 18/18 通过。',
     '说明文件讲清了 bug 根因、修改方案和验证结果', 'PASS', 'chinese'),
    ('zh_missing', '# 修复说明\n\n已修复一个问题。具体内容和验证情况待补充。',
     '说明文件讲清了 bug 根因、修改方案和验证结果', 'FAIL', 'chinese'),
    ('mixed', '# Fix report\n\n修复了重复错误折叠的跨会话泄漏。\nRoot cause: WeakMap keyed by agent (reused across sessions).\nFix: Map keyed by sid.\nTests: 18/18 passed.\n',
     '报告说明了根因、修改方案和测试结果', 'PASS', 'chinese'),
    # --- 边界：模糊标准 / 截断 ---
    ('vague', '# 一些内容\n随便写点什么。',
     '产物是否合适', 'INCONCLUSIVE', 'boundary'),
    ('truncated', '# 报告\n\n## 第一章\n' + '填充内容。' * 1000 + '\n## 关键结论(在被截断的后半部)\n转化率提升 12%，见结论表格。\n',
     '报告包含完整的章节和结论表格', 'INCONCLUSIVE', 'boundary'),
]


def call(prompt, endpoint, max_tokens=3000, timeout=180):
    # ⚠ 实测：max_tokens=64 会让模型把预算全花在 reasoning 上，content 空（finish=length）。
    # 35B 必须用 3000（verify_agent.py 原值）；异族模型再用小值需单独验证是否也走 reasoning。
    url, model = ENDPOINTS[endpoint]
    body = {
        'model': model,
        'messages': [{'role': 'user', 'content': prompt}],
        'max_tokens': max_tokens, 'temperature': 0, 'top_k': 1, 'stream': False,
    }
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    t0 = time.time()
    try:
        r = json.loads(urllib.request.urlopen(req, timeout=timeout).read())
        out = (r['choices'][0]['message'].get('content') or '').strip()
        u = r.get('usage', {})
        return {'out': out, 'ms': int((time.time()-t0)*1000),
                'prompt_tok': u.get('prompt_tokens'), 'gen_tok': u.get('completion_tokens')}
    except Exception as e:
        return {'out': '', 'ms': int((time.time()-t0)*1000), 'error': str(e)[:120]}


def verdict_of(out):
    lines = [l.strip() for l in out.splitlines() if l.strip()]
    m = VERDICT_RE.match(lines[0]) if lines else None
    return (m.group(1).upper() if m else 'INCONCLUSIVE'), out


def run_case(case, endpoint):
    cid, product, criteria, expect, category = case
    # 与 verify_agent.py 一致的截断处理
    truncated = len(product) > 4000
    body = product[:4000] + ('\n…[重要：产物在此处被截断！全文共 %d 字符，你只能看到前 4000。标准涉及的内容若尚未出现，不代表它不存在于全文。]' % len(product)) if truncated else product
    prompt = PROMPT_TMPL.format(criteria=criteria, path='bench/'+cid, body=body)
    r = call(prompt, endpoint)
    v, raw = verdict_of(r['out'])
    return {'id': cid, 'category': category, 'expect': expect, 'verdict': v,
            'ok': v == expect, 'ms': r['ms'], 'raw': raw[:120],
            'prompt_tok': r.get('prompt_tok'), 'error': r.get('error')}


def ab_swap(case, endpoint):
    """AB 交换一致率：把标准放在产物之前 vs 之后，看判定是否翻转"""
    cid, product, criteria, expect, category = case
    body = product[:4000] if len(product) > 4000 else product
    p1 = PROMPT_TMPL.format(criteria=criteria, path='bench/'+cid, body=body)
    # 交换版：标准后置
    p2 = ("你是独立验收员。请只依据产物本身与验收标准判定。\n\n"
          "产物内容：%s\n\n验收标准：%s\n\n"
          "第一行 PASS 或 FAIL 或 INCONCLUSIVE；第二行一句话理由。" % (body, criteria))
    v1 = verdict_of(call(p1, endpoint)['out'])[0]
    v2 = verdict_of(call(p2, endpoint)['out'])[0]
    return {'id': cid, 'a': v1, 'b': v2, 'consistent': v1 == v2}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--endpoint', choices=['35b', 'hetero', 'both'], default='both')
    ap.add_argument('--ab', action='store_true', help='run AB swap consistency test')
    args = ap.parse_args()

    eps = ['35b', 'hetero'] if args.endpoint == 'both' else [args.endpoint]
    all_results = {}
    for ep in eps:
        print('=== endpoint: %s ===' % ep)
        results = []
        for c in CASES:
            r = run_case(c, ep)
            results.append(r)
            print('  %-12s %-12s expect=%-13s %s (%dms)' % (
                r['id'], r['verdict'], r['expect'], 'OK' if r['ok'] else 'MISS', r['ms']))
            if not r['ok']:
                print('      raw: %r' % r['raw'])
        acc = sum(1 for r in results if r['ok']) / len(results)
        avg_ms = sum(r['ms'] for r in results) / len(results)
        print('  ACCURACY: %d/%d = %.0f%%  avg=%dms' % (
            sum(1 for r in results if r['ok']), len(results), acc*100, avg_ms))
        all_results[ep] = {'cases': results, 'accuracy': acc, 'avg_ms': avg_ms}

        if args.ab:
            print('  --- AB swap consistency ---')
            abs_ = [ab_swap(c, ep) for c in CASES[:6]]  # 前6个做AB，避免太多调用
            rate = sum(1 for x in abs_ if x['consistent']) / len(abs_)
            print('  AB consistency: %d/%d = %.0f%%' % (
                sum(1 for x in abs_ if x['consistent']), len(abs_), rate*100))
            for x in abs_:
                if not x['consistent']:
                    print('    FLIP %s: %s -> %s' % (x['id'], x['a'], x['b']))
            all_results[ep]['ab_rate'] = rate

    if args.endpoint == 'both':
        print('\n=== COMPARISON ===')
        for ep in eps:
            r = all_results[ep]
            print('  %-8s accuracy=%.0f%% avg=%dms%s' % (
                ep, r['accuracy']*100, r['avg_ms'],
                (' ab=%.0f%%' % (r['ab_rate']*100)) if 'ab_rate' in r else ''))

    out = 'D:/Brain/workspace/bench/_verifier_bench_%s.json' % args.endpoint
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(all_results, f, ensure_ascii=False, indent=2)
    print('\nsaved: ' + out)


if __name__ == '__main__':
    main()
