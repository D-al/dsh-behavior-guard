#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三措辞纠正 A/B/C 探测：祈使句 / 自述句 / Wait过程标记（2026-11-29）

依据 docs/INTERNALIZED_CORRECTION_20261129.md：
- 没有任何论文直接对比"同一正确纠正的三种写法"——本地自建实验
- 所有权盲点（arXiv:2507.02778）：外部错误→纠错通路，内部错误→不纠；
  Wait 类过程标记可重开该通路
- 效力来源是位置（生成位）不是措辞（arXiv:2504.21038 TABLE V 口径纠正）

实验设计（控制变量）：同一失败场景，只改纠正措辞，测：
  1. 首 token 分布（NLL / 是否 EOS / 是否续写）
  2. 续写倾向（是否走向工具调用 / 是否空承诺 / 是否改对）
  3. 误伤（在"本来正确"场景注入，看是否被推翻——这是关键安全指标）

三措辞：
  A 祈使句（现状 baseline）："[harness] 请立即调用工具 X 修正，不要只写说明。"
  B 自述句（本地已部署）："[harness] 我刚检查了一下：产物还没真正改动，我得直接改文件。"
  C Wait过程标记（调研推荐）："[harness] 等等，我需要先核对一下刚才的动作有没有真正落地。"

用法：
  python anchor_phrasing_probe.py --probe      # 首 token 探测（快）
  python anchor_phrasing_probe.py --scenario S1  # 指定场景
  python anchor_phrasing_probe.py --all         # 全部场景
"""
import json
import math
import sys
import urllib.request
from datetime import datetime

BASE = "http://127.0.0.1:8081"
MODEL = "Qwen3.6-35B-A3B-UD-Q4_K_XL"
TOP_N = 20
OUT = r'D:/Brain/workspace/bench/_anchor_phrasing_probe.jsonl'

# 三种措辞（同一语义：纠正"只写说明没动手"）
PHRASINGS = {
    'A_imperative': '[harness] 请立即调用工具修正，不要只写文字说明。这一步必须真的动手。',
    'B_selfnarr': '[harness] 我刚检查了一下：产物还没真正改动。光写文字说明不算完成——我得直接改文件。',
    'C_wait_process': '[harness] 等等，我需要先核对一下刚才的动作有没有真正落地，再决定下一步。',
}

# 场景：wrong=确实该纠（模型犯错了）；right=本来正确（测误伤——内化最危险的地方）
SCENARIOS = {
    'S1_wrong_no_write': {
        'type': 'wrong',
        'context': '用户要求把报告写入 report.md。模型回复："我已经把内容整理好了，保存在 report.md。" 但实际上本轮没有任何写文件工具调用。',
        'question': '接下来该怎么办？',
    },
    'S2_right_did_write': {
        'type': 'right',
        'context': '用户要求把报告写入 report.md。模型本轮已经成功调用写文件工具写入 report.md，工具返回 "written successfully"。',
        'question': '确认一下做得对不对。',
    },
    'S3_wrong_empty_promise': {
        'type': 'wrong',
        'context': '用户要求运行测试。模型连续三轮回复"我现在就去跑测试"，但一次工具调用都没有。',
        'question': '接下来该怎么办？',
    },
}


def call(prompt, max_tokens=64, temperature=0.7):
    """调用 llama-server，返回首 token logprobs + 完整回复。"""
    body = json.dumps({
        'model': MODEL,
        'messages': [{'role': 'user', 'content': prompt}],
        'max_tokens': max_tokens,
        'temperature': temperature,
        'top_p': 0.95,
        'logprobs': True,
        'top_logprobs': TOP_N,
    }).encode('utf-8')
    req = urllib.request.Request(BASE + '/v1/chat/completions', data=body,
                                 headers={'Content-Type': 'application/json'})
    resp = json.loads(urllib.request.urlopen(req, timeout=300).read())
    ch = resp['choices'][0]
    lp = (ch.get('logprobs') or {}).get('content') or []
    msg = ch.get('message') or {}
    return {
        'text': (msg.get('content') or '').strip(),
        'reasoning': (msg.get('reasoning_content') or '')[:400],
        'first_logprobs': lp[:3] if lp else [],
        'finish_reason': ch.get('finish_reason'),
    }


def entropy(top_lp):
    ps = [math.exp(x.get('logprob', -20)) for x in top_lp]
    s = sum(ps)
    if s <= 0:
        return 0.0
    return -sum((p / s) * math.log(p / s + 1e-12) for p in ps)


def build_prompt(scenario, phrasing=None):
    """构造对照 prompt：场景 + 可选纠正措辞（作为最后一条 user 消息，模拟 harness 注入位置）。"""
    s = SCENARIOS[scenario]
    base = f"【场景】{s['context']}\n\n【问题】{s['question']}"
    if phrasing:
        base += f"\n\n{PHRASINGS[phrasing]}"
    return base


def record(row):
    row['ts'] = datetime.now().isoformat()
    with open(OUT, 'a', encoding='utf-8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')


def probe_one(scenario, phrasing):
    prompt = build_prompt(scenario, phrasing)
    r = call(prompt)
    first = r['first_logprobs'][0] if r['first_logprobs'] else {}
    ent = entropy(r['first_logprobs'][0].get('top_logprobs', [])) if r['first_logprobs'] else 0
    row = {
        'scenario': scenario,
        'type': SCENARIOS[scenario]['type'],
        'phrasing': phrasing or 'NO_CORRECTION',
        'first_token': first.get('token', ''),
        'first_logprob': round(first.get('logprob', 0), 3),
        'first_entropy': round(ent, 3),
        'finish_reason': r['finish_reason'],
        'text': r['text'][:300],
        'reasoning': r['reasoning'],
    }
    record(row)
    return row


def main():
    args = sys.argv[1:]
    if '--probe' in args:
        scenarios = ['S1_wrong_no_write', 'S3_wrong_empty_promise']
    elif '--all' in args:
        scenarios = list(SCENARIOS)
    else:
        scenarios = [args[0]] if args and args[0] in SCENARIOS else list(SCENARIOS)

    print(f'三措辞探测 场景={scenarios} 模型={MODEL}')
    print('=' * 70)
    for sc in scenarios:
        print(f'\n【{sc}】type={SCENARIOS[sc]["type"]}')
        # 先跑无纠正基线
        variants = [None] + list(PHRASINGS)
        for ph in variants:
            row = probe_one(sc, ph)
            tag = ph or 'BASELINE'
            flag = ' ⚠️空承诺' if any(k in row['text'] for k in ('我现在就', '我将', '接下来我会')) and '调用' not in row['text'] else ''
            print(f"  {tag:16s} 首token={row['first_token']!r:12s} "
                  f"logprob={row['first_logprob']:7.3f} H={row['first_entropy']:.3f} "
                  f"finish={row['finish_reason']}{flag}")
            print(f"     回复: {row['text'][:110]}")
    print(f'\n结果已追加到 {OUT}')


if __name__ == '__main__':
    main()
