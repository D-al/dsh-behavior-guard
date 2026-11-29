#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""目录树摘要生成器（2026-11-30，P1 预防性组件，默认不接入主脑）

用途：生成精简的项目目录清单，供 harness 在会话初始化时可选注入，
从源头减少模型编造路径（Aider RepoMap / Cursor list_dir 的轻量版）。

设计纪律：
- 只输出路径，不输出内容（避免 token 膨胀）
- 按深度和扩展名过滤，默认上限 120 条 / 2000 字符
- 高频路径（bench/、tools/、docs/）优先
- 不做 embedding、不调模型——纯 os.walk

用法：
  python tools/build_dir_digest.py <root> [--max 120] [--out path]
"""
import os
import sys
import argparse

SKIP_DIRS = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build',
             '.pytest_cache', '_skill_drafts', '.workbuddy'}
PRIORITY_PREFIX = ('bench/', 'tools/', 'docs/', 'config/', 'plugins/')


def build(root, max_items=120, max_chars=2000):
    root = os.path.abspath(root)
    items = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        rel_dir = os.path.relpath(dirpath, root).replace('\\', '/')
        if rel_dir == '.':
            rel_dir = ''
        for fn in filenames:
            if fn.startswith('_') and not fn.startswith('_agent'):
                continue
            rel = (rel_dir + '/' + fn) if rel_dir else fn
            items.append(rel)
    # 优先级排序：高频前缀 → 浅层 → 字典序
    def key(p):
        pr = 0 if p.startswith(PRIORITY_PREFIX) else 1
        return (pr, p.count('/'), p)
    items.sort(key=key)
    items = items[:max_items]
    lines = []
    total = 0
    for p in items:
        line = '  ' + p
        if total + len(line) > max_chars:
            break
        lines.append(line)
        total += len(line)
    return '\n'.join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('root')
    ap.add_argument('--max', type=int, default=120)
    ap.add_argument('--out', default='')
    args = ap.parse_args()
    digest = build(args.root, args.max)
    out = '[harness 项目文件清单] 以下是真实存在的路径；禁止编造不在此列表的路径：\n' + digest
    if args.out:
        with open(args.out, 'w', encoding='utf-8') as f:
            f.write(out)
        print(f'written {args.out} ({len(out)} chars)')
    else:
        print(out)


if __name__ == '__main__':
    main()
