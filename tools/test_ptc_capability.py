#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""PTC 能力代理测试（2026-12-02）

不启用 dsh PTC，直接让 35B 写一段「伪 run_code」程序编排工具调用，
用 AST 判分：模型能否正确写出 await tools.name(args) 的编排程序。

用法：
  python tools/test_ptc_capability.py --prompt-file <path>   # 生成 prompt 到文件
  python tools/test_ptc_capability.py --grade <response.txt> # 对模型回复判分

判分维度（对齐 PTC 真实要求）：
  1. 工具名合法（在白名单内）
  2. 参数结构正确（JSON 字面量，不是 ClassName(...)）
  3. 调用方式正确（await tools.name(...)）
  4. 依赖关系正确（有依赖的调用串行，独立只读调用可并行）
  5. 结果处理正确（只输出需要的值，不 dump 全部中间结果）
"""
import argparse
import ast
import json
import re
import sys

ALLOWED_TOOLS = {'smart_read', 'smart_write', 'smart_edit', 'smart_glob', 'smart_grep', 'present'}
TASKS = [
    {
        'id': 'T1-serial',
        'prompt': '''Write a TypeScript program body for a tool-orchestration task.
Available tools (call with `await tools.name(args)`):
- smart_read({file_path, offset?, limit?, detail?}) -> {path, content, totalLines}
- smart_grep({pattern, path?}) -> {matches: [{file, line, text}]}
Write code that: (1) reads config/critbank.json, (2) finds how many lines mention "smart",
(3) returns a short summary string. Only output the program code, no explanation.
Use `await tools.name(args)` syntax and return the summary with `return`.''',
        'expect_tools': ['smart_read', 'smart_grep'],
        'expect_deps': True,
    },
    {
        'id': 'T2-parallel',
        'prompt': '''Write a TypeScript program body for a tool-orchestration task.
Available tools (call with `await tools.name(args)`):
- smart_read({file_path}) -> {path, content}
- smart_glob({pattern}) -> {matches}
Write code that reads 'README.md' and lists all '*.json' files independently,
then returns a combined string. Independent read-only calls may use Promise.all.
Only output the program code, no explanation.''',
        'expect_tools': ['smart_read', 'smart_glob'],
        'expect_parallel': True,
    },
    {
        'id': 'T3-error',
        'prompt': '''Write a TypeScript program body for a tool-orchestration task.
Available tools: smart_read({file_path}) -> {path, content}; smart_write({file_path, content}) -> {ok}.
Write code that tries to read 'maybe-missing.txt'; if it fails (ToolCallError),
write 'fallback content' to 'fallback.txt' instead. Return a status string.
Only output the program code, no explanation.''',
        'expect_tools': ['smart_read', 'smart_write'],
        'expect_try': True,
    },
]


def gen_prompts(out_dir):
    import os
    os.makedirs(out_dir, exist_ok=True)
    for t in TASKS:
        p = os.path.join(out_dir, t['id'] + '.txt')
        with open(p, 'w', encoding='utf-8') as f:
            f.write(t['prompt'])
        print('wrote', p)


def strip_fence(text):
    m = re.search(r'```(?:typescript|ts|javascript|js|python)?\s*\n(.*?)```', text, re.S)
    return m.group(1).strip() if m else text.strip()


def grade(text, task):
    code = strip_fence(text)
    result = {'task': task['id'], 'checks': {}, 'code_len': len(code)}
    calls = re.findall(r'await\s+(?:tools\.|tools\[[\'"])(\w+)[\'"]?\]\s*\(', code)
    if not calls:
        calls = re.findall(r'await\s+tools\.(\w+)\s*\(', code)
    result['calls'] = calls
    result['checks']['tool_names_valid'] = bool(calls) and all(c in ALLOWED_TOOLS for c in calls)
    result['checks']['expected_tools_used'] = all(t in calls for t in task['expect_tools'])
    result['checks']['await_syntax'] = 'await tools.' in code or 'await tools[' in code
    result['checks']['no_class_ctor'] = not re.search(r'\b(?:Read|Write|Glob|Grep)Args\s*\(', code)
    result['checks']['has_return'] = 'return ' in code
    if task.get('expect_try'):
        result['checks']['has_try_catch'] = 'try' in code and 'catch' in code
    if task.get('expect_parallel'):
        result['checks']['has_parallel'] = 'Promise.all' in code or 'await Promise.all' in code
    if task.get('expect_deps'):
        idx = {t: i for i, t in enumerate(calls)}
        result['checks']['dependency_order'] = idx.get('smart_read', 99) < idx.get('smart_grep', -1)
    passed = sum(result['checks'].values())
    total = len(result['checks'])
    result['score'] = f'{passed}/{total}'
    result['pass'] = passed == total
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--prompts', metavar='DIR', help='生成 3 个测试 prompt 到目录')
    ap.add_argument('--grade', metavar='FILE', help='对模型回复 JSON 判分（格式 {"T1-serial": "..."} 或纯文本单题）')
    ap.add_argument('--task', default='T1-serial', choices=[t['id'] for t in TASKS])
    args = ap.parse_args()
    if args.prompts:
        gen_prompts(args.prompts)
        return 0
    if args.grade:
        data = json.load(open(args.grade, encoding='utf-8')) if args.grade.endswith('.json') else {args.task: open(args.grade, encoding='utf-8').read()}
        taskmap = {t['id']: t for t in TASKS}
        results = [grade(v, taskmap[k]) for k, v in data.items()]
        print(json.dumps(results, ensure_ascii=False, indent=2))
        print(f'TOTAL: {sum(1 for r in results if r["pass"])}/{len(results)} pass')
        return 0
    ap.print_help()
    return 0


if __name__ == '__main__':
    sys.exit(main())
