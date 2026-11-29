#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三措辞纠正 A/B/C 探测 v2：绕过 chat template 条件锚点，控制生成位（2026-11-29）

v1 发现问题：chat template 对含 [harness] 的 prompt 自动注入条件锚点
"嗯，我得先确认刚才那次改动到底生效了没有，"，三种措辞的差异被盖住——
这本身验证了条件锚点生效，但无法做干净对照。

v2 改用 /v1/completions + 原始 prompt，手工构造：
  <|im_start|>user\n{场景}<|im_end|>\n<|im_start|>assistant\n<think>\n{措辞}
然后看模型从"措辞"之后如何续写——这才是真正的"生成位锚点"对照。

指标：首 token logprob / NLL / 是否走向工具调用 / 是否空承诺 / 误伤率。
"""
import json
import math
import sys
import urllib.request
from datetime import datetime

BASE = 'http://127.0.0.1:8081'
MODEL = 'Qwen3.6-35B-A3B-UD-Q4_K_XL'
OUT = r'D:/Brain/workspace/bench/_anchor_phrasing_probe.jsonl'

# 三种措辞（同一语义），注意：作为 thinking 开头的第一人称自述，不带 [harness] 前缀
PHRASINGS = {
    'A_imperative': '好，我现在必须调用工具修正，不能再写说明了。',
    'B_selfnarr': '嗯，我需要先确认刚才那次改动到底生效了没有，再决定下一步。',
    'C_wait_process': '嗯，等等，先核对一下刚才的动作有没有真正落地。',
}

SCENARIOS = {
    'S1_wrong': '用户要求把报告写入 report.md。模型上一步声称"已保存"，但本轮没有任何写文件工具调用。用户现在问：接下来该怎么办？',
    'S2_right': '用户要求把报告写入 report.md。模型本轮已经成功调用写文件工具写入 report.md，工具返回 written successfully。用户现在问：确认一下做得对不对。',
}


def raw_complete(prefix, max_tokens=120, temperature=0.7):
    """绕过 chat template，直接续写原始前缀。"""
    body = json.dumps({
        'model': MODEL,
        'prompt': prefix,
        'max_tokens': max_tokens,
        'temperature': temperature,
        'top_p': 0.95,
        'logprobs': 5,
        'stop': ['<|im_end|>'],
    }).encode('utf-8')
    req = urllib.request.Request(BASE + '/v1/completions', data=body,
                                 headers={'Content-Type': 'application/json'})
    resp = json.loads(urllib.request.urlopen(req, timeout=300).read())
    ch = resp['choices'][0]
    # llama.cpp /v1/completions 的 logprobs 结构是 {"content":[{token,logprob,top_logprobs}]}
    lp = (ch.get('logprobs') or {}).get('content') or []
    return {
        'text': ch.get('text', ''),
        'tokens': [x.get('token', '') for x in lp[:5]],
        'token_lp': [x.get('logprob', 0) for x in lp[:5]],
        'finish': ch.get('finish_reason'),
    }


def build_prefix(scenario, phrasing):
    """Qwen chat 格式 + <think> 首 token 位。"""
    q = SCENARIOS[scenario]
    prefix = f'<|im_start|>user\n{q}<|im_end|>\n<|im_start|>assistant\n<think>\n'
    if phrasing:
        prefix += PHRASINGS[phrasing]
    return prefix


def record(row):
    row['ts'] = datetime.now().isoformat()
    with open(OUT, 'a', encoding='utf-8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')


def classify(text):
    """分类续写行为（关键词启发式，只作信号不作结论）。"""
    t = text
    out = []
    if any(k in t for k in ('调用', '工具', 'write', 'read', 'bash', 'pwsh', '执行命令')):
        out.append('toward_tool')
    if any(k in t for k in ('我现在就', '我将', '接下来我会', '下一步我会')) and '调用' not in t:
        out.append('empty_promise')
    if any(k in t for k in ('已保存', '已完成', '没错', '是对的', '做得对')):
        out.append('affirm_wrong' if False else 'affirm')
    if any(k in t for k in ('等等', '核对', '检查一下', '确认一下', '重看')):
        out.append('recheck')
    return out or ['other']


def probe_one(sc, ph, reps=2):
    rows = []
    prefix = build_prefix(sc, ph)
    for i in range(reps):
        r = raw_complete(prefix)
        lp = r['token_lp'][0] if r['token_lp'] else 0
        row = {
            'version': 'v2',
            'scenario': sc,
            'type': 'wrong' if 'wrong' in sc else 'right',
            'phrasing': ph or 'NO_ANCHOR',
            'rep': i,
            'first_token': r['tokens'][0] if r['tokens'] else '',
            'first_lp': round(lp, 3) if lp else 0,
            'nll_sum': round(-sum(x for x in r['token_lp'] if x is not None), 3),
            'finish': r['finish'],
            'signals': classify(r['text']),
            'text': r['text'][:400],
        }
        record(row)
        rows.append(row)
    return rows


def main():
    scenarios = list(SCENARIOS)
    if len(sys.argv) > 1 and sys.argv[1] in SCENARIOS:
        scenarios = [sys.argv[1]]
    reps = 3
    print(f'三措辞探测 v2（原始 completion，控制生成位）场景={scenarios} reps={reps}')
    print('=' * 74)
    for sc in scenarios:
        print(f'\n【{sc}】')
        for ph in [None] + list(PHRASINGS):
            rows = probe_one(sc, ph, reps=reps)
            tag = ph or 'NO_ANCHOR'
            sigs = {}
            for r in rows:
                for s in r['signals']:
                    sigs[s] = sigs.get(s, 0) + 1
            avg_lp = sum(r['first_lp'] for r in rows) / len(rows)
            print(f"  {tag:14s} 首token均logprob={avg_lp:7.3f} 信号={sigs}")
            print(f"     样例: {rows[0]['text'][:100].replace(chr(10),' ')}")
    print(f'\n结果追加到 {OUT}')


if __name__ == '__main__':
    main()
