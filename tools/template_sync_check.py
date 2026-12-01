#!/usr/bin/env python3
"""
template_sync_check.py — chat template 三副本漂移守卫（零 LLM，2026-12-01）

背景：2026-12-01 踩坑——bias 锚点改了权威源 config/ 但运行版是 bench/，
      查错副本导致"以为锚点已移除实际上是内化"的误判。
      consistency_guard.py 只检查 repo key_files（index.mjs 等），
      不覆盖 bench/ 的 template——本脚本补这个缺口。

检查三处：
  A-repo   D:/Brain/publish/dsh-behavior-guard/config/chat_template_zh.jinja
  B-bench  D:/WorkBuddyWorkSpace/.../bench/chat_template_zh.jinja  (llama --chat-template-file 指向)
  C-run    llama-server 进程命令行 --chat-template-file 指向的实际文件

退出码：0=一致；1=漂移；2=守卫自身错误

用法：
  python tools/template_sync_check.py
  python tools/template_sync_check.py --json
"""
import os
import re
import sys
import json
import hashlib
import argparse
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
REPO_TPL = ROOT / 'config' / 'chat_template_zh.jinja'
BENCH_TPL = Path(os.environ.get('BENCH_DIR') or r'D:\Brain\workspace\bench') / 'chat_template_zh.jinja'
# llama 实际使用的路径（b12244 router 命令行硬编码，见 memory）
RUNTIME_TPL = Path(r'D:\WorkBuddyWorkSpace\2026-10-13-20-41-43\bench\chat_template_zh.jinja')


def sha(p):
    try:
        return hashlib.sha256(p.read_bytes()).hexdigest()[:16]
    except Exception:
        return None


def llama_cmdline_path():
    """从 llama-server 进程命令行解析 --chat-template-file 实际指向"""
    try:
        ps = r'''Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | ForEach-Object { $_.CommandLine }'''
        r = subprocess.run(['powershell', '-NoProfile', '-Command', ps],
                           capture_output=True, timeout=12)
        # PowerShell 5.1 输出可能是 GBK，不能用 text=True 强制 utf-8
        out = r.stdout.decode('utf-8', errors='replace')
        for line in out.splitlines():
            m = re.search(r'--chat-template-file\s+(\S+)', line)
            if m:
                return m.group(1).replace('\\', '/')
    except Exception:
        pass
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--json', action='store_true')
    args = ap.parse_args()

    paths = {'A-repo': REPO_TPL, 'B-bench': BENCH_TPL, 'C-runtime-file': RUNTIME_TPL}
    hashes = {k: sha(v) for k, v in paths.items()}
    cmdline = llama_cmdline_path()

    issues = []
    for name, h in hashes.items():
        if h is None:
            issues.append(f'{name}: MISSING ({paths[name]})')
    present = [h for h in hashes.values() if h]
    if len(set(present)) > 1:
        issues.append('DRIFT: ' + ', '.join(f'{k}={v}' for k, v in hashes.items() if v))
    if cmdline:
        cmd_norm = cmdline.replace('\\', '/').lower()
        want = str(RUNTIME_TPL).replace('\\', '/').lower()
        if cmd_norm != want:
            issues.append(f'RUNTIME-PATH: llama uses {cmdline}, expected {RUNTIME_TPL}')

    verdict = 'FAIL' if issues else 'PASS'
    out = {
        'verdict': verdict,
        'hashes': hashes,
        'llama_cmdline_template': cmdline,
        'issues': issues,
    }
    if args.json:
        print(json.dumps(out, indent=2, ensure_ascii=False))
    else:
        print(f'TEMPLATE SYNC CHECK: {verdict}')
        for k, v in hashes.items():
            print(f'  {k:16s} {v or "MISSING"}  {paths[k]}')
        print(f'  llama cmdline     {cmdline or "N/A"}')
        for i in issues:
            print('  [!] ' + i)
    return 1 if issues else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:
        print(f'GUARD ERROR: {e}', file=sys.stderr)
        sys.exit(2)
