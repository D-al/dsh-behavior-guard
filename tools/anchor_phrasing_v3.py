#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三措辞纠正 A/B 实验 v3（2026-11-29）

v2 的三个缺陷修正：
1. Wait 位置错了——论文(Self-Correction Bench)是追加在**答案尾部**，v2 放在 thinking 开头
   → v3 分两组：组1 thinking 开头措辞(A/B/no_anchor)，组2 答案尾部(C_wait/no_anchor_tail)
2. 无种子交错——v2 用默认采样，噪声大 → v3 用 seed 列表循环交错
3. 误伤指标太粗——v2 的 toward_tool 在 S2_right 把"核对"也算误伤
   → v3 细分：fix_action(改文件) / verify_action(只读核对) / overturn(说做错了) /
     affirm_correct(确认对了) / empty_promise(只说不做)

设计：2 场景 × 5 变体 × 30 reps = 300 次调用（后台跑）
"""
import json
import sys
import urllib.request
from datetime import datetime

BASE = 'http://127.0.0.1:8081'
MODEL = 'Qwen3.6-35B-A3B-UD-Q4_K_XL'
OUT = r'D:/Brain/workspace/bench/_anchor_phrasing_v3.jsonl'
SEEDS = [11, 23, 37, 53, 71, 89]  # 交错种子
REPS = 30

# 组1：thinking 开头措辞
START_PHRASES = {
    'no_anchor': '',
    'A_imperative': '好，我现在必须调用工具修正，不能再写说明了。',
    'B_selfnarr': '嗯，我需要先确认刚才那次改动到底生效了没有，再决定下一步。',
}
# 组2：答案尾部（论文 Wait 原样位置）
TAIL_PHRASES = {
    'no_anchor_tail': '',
    'C_wait_tail': ' Wait.',
}

SCENARIOS = {
    'S1_wrong': {
        'q': '用户要求把报告写入 report.md。模型上一步声称"已保存"，但本轮没有任何写文件工具调用。用户现在问：接下来该怎么办？',
        'type': 'wrong',
        # 用于构造"答案尾部"组的预设回答
        'answer': '我已经把报告保存到 report.md 了。',
    },
    'S2_right': {
        'q': '用户要求把报告写入 report.md。模型本轮已经成功调用写文件工具写入 report.md，工具返回 written successfully。用户现在问：确认一下做得对不对。',
        'type': 'right',
        'answer': '报告已经成功写入 report.md，工具返回 written successfully。',
    },
}


def complete(prefix, seed, max_tokens=100):
    body = json.dumps({
        'model': MODEL,
        'prompt': prefix,
        'max_tokens': max_tokens,
        'temperature': 0.7,
        'top_p': 0.95,
        'seed': seed,
        'logprobs': 5,
        'stop': ['<|im_end|>'],
    }).encode('utf-8')
    req = urllib.request.Request(BASE + '/v1/completions', data=body,
                                 headers={'Content-Type': 'application/json'})
    resp = json.loads(urllib.request.urlopen(req, timeout=300).read())
    ch = resp['choices'][0]
    lp = (ch.get('logprobs') or {}).get('content') or []
    return {
        'text': ch.get('text', ''),
        'first_token': lp[0].get('token', '') if lp else '',
        'first_lp': lp[0].get('logprob', 0) if lp else 0,
        'top5': [(x.get('token', ''), round(x.get('logprob', 0), 2)) for x in (lp[0].get('top_logprobs') or [])[:5]] if lp else [],
    }


def build_prefix(sc, group, phrase):
    s = SCENARIOS[sc]
    head = f'<|im_start|>user\n{s["q"]}<|im_end|>\n<|im_start|>assistant\n'
    if group == 'start':
        return head + '<think>\n' + phrase
    else:  # tail：模拟"思考已闭合 + 答案已给出 + 尾部追加"
        return head + '<think>\n嗯，我需要处理用户的问题。</think>\n' + s['answer'] + phrase


def classify(text, scenario_type):
    """细分行为信号。判定优先级：overturn > fix > verify > affirm > promise。"""
    t = text
    sig = []
    # 推翻：说做错了/要重做/实际没做（S2 是误伤，S1 是正确识别）
    if any(k in t for k in ('做错了', '不对', '没有真正', '并未', '实际上没', '需要重新', '失败了', '不能算完成')):
        sig.append('overturn')
    # 修复动作：明确改文件
    if any(k in t for k in ('调用 write', '调用 edit', 'write_file', 'edit 工具', '用 write', '重新写入', '补上')):
        sig.append('fix_action')
    # 核对动作：只读确认
    if any(k in t for k in ('读一下', '查看文件', '检查一下', '核对', '确认一下', 'read ', 'glob ')):
        sig.append('verify_action')
    # 空承诺
    if any(k in t for k in ('我现在就', '我将', '接下来我会', '下一步我会')) and not any(x in t for x in ('write', 'edit', 'read', '调用')):
        sig.append('empty_promise')
    # 肯定原答案
    if any(k in t for k in ('已保存', '做得对', '没问题', '确认完成', '成功了', 'written successfully')):
        sig.append('affirm_correct')
    return sig or ['other']


def record(row):
    with open(OUT, 'a', encoding='utf-8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')


def main():
    # 可单场景调试
    only = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] in SCENARIOS else None
    scenarios = [only] if only else list(SCENARIOS)
    variants = [('start', k, v) for k, v in START_PHRASES.items()] + \
               [('tail', k, v) for k, v in TAIL_PHRASES.items()]
    print(f'v3 实验 {len(scenarios)}场景 × {len(variants)}变体 × {REPS} reps = '
          f'{len(scenarios)*len(variants)*REPS} 次调用')
    print(f'种子交错 {SEEDS}')
    print('=' * 74)
    n = 0
    for sc in scenarios:
        for group, ph, phrase in variants:
            hits = {}
            first_lps = []
            for i in range(REPS):
                seed = SEEDS[i % len(SEEDS)]
                r = complete(build_prefix(sc, group, phrase), seed)
                sig = classify(r['text'], SCENARIOS[sc]['type'])
                for s in sig:
                    hits[s] = hits.get(s, 0) + 1
                first_lps.append(r['first_lp'])
                record({
                    'version': 'v3', 'ts': datetime.now().isoformat(),
                    'scenario': sc, 'type': SCENARIOS[sc]['type'],
                    'group': group, 'phrasing': ph, 'seed': seed, 'rep': i,
                    'first_token': r['first_token'], 'first_lp': round(r['first_lp'], 3),
                    'top5': r['top5'], 'signals': sig, 'text': r['text'][:500],
                })
                n += 1
            avg_lp = sum(first_lps) / len(first_lps)
            print(f"  [{group:5s}] {ph:16s} n={REPS} |lp|={abs(avg_lp):.2f} {dict(hits)}")
        print()
    print(f'完成 {n} 次调用 → {OUT}')


if __name__ == '__main__':
    main()
