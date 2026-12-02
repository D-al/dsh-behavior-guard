#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""GitHub API 推送（走 api.github.com，绕过 github.com:443 阻断）

场景：github.com:443 被网络阻断但 api.github.com 通畅时，git push 失败，
用 GitHub REST API 的 git data 流程一次 commit 推多个文件：
  get ref -> create blobs -> create tree -> create commit -> update ref

用法：
  python tools/gh_api_push.py                  # 推送当前 HEAD 相对 origin/main 的改动
  python tools/gh_api_push.py --dry-run        # 只列改动文件，不推
"""
import argparse
import base64
import json
import subprocess
import sys
import urllib.request
import urllib.error

OWNER = 'D-al'
REPO = 'dsh-behavior-guard'
BRANCH = 'main'
API = 'https://api.github.com'


def get_token():
    r = subprocess.run(['git', 'credential', 'fill'],
                       input='protocol=https\nhost=github.com\n\n',
                       capture_output=True, text=True)
    for line in (r.stdout or '').splitlines():
        if line.startswith('password='):
            return line.split('=', 1)[1]
    return None


def api(path, method='GET', body=None, token=None):
    # 用 curl 而非 urllib：Windows Python 的 SSL 证书链不完整，curl 用系统证书库可正常验证。
    cmd = ['curl', '-s', '--noproxy', '*', '--max-time', '40',
           '-X', method, '-H', 'Accept: application/vnd.github+json',
           '-H', 'X-GitHub-Api-Version: 2022-11-28',
           '-w', '\n%{http_code}']
    if token:
        cmd += ['-H', 'Authorization: Bearer ' + token]
    if body is not None:
        cmd += ['-H', 'Content-Type: application/json', '--data-binary', '@-']
    cmd.append(API + path)
    r = subprocess.run(cmd, input=(json.dumps(body) if body is not None else '').encode('utf-8'),
                       capture_output=True, timeout=50)
    out = r.stdout.decode('utf-8', errors='replace')
    if chr(10) not in out:
        raise RuntimeError(f'{method} {path} -> curl 无响应: {out[:200]} {r.stderr.decode()[:200]}')
    payload, code = out.rsplit(chr(10), 1)
    if not code.startswith('2'):
        raise RuntimeError(f'{method} {path} -> HTTP {code}: {payload[:400]}')
    return json.loads(payload) if payload.strip() else {}


def changed_files(base_ref):
    r = subprocess.run(['git', 'diff', '--name-status', f'{base_ref}..HEAD'],
                       capture_output=True, text=True)
    out = []
    for line in (r.stdout or '').splitlines():
        parts = line.split('\t')
        if len(parts) != 2:
            continue
        status, path = parts
        if status.startswith('D'):
            out.append((path, None))
        else:
            try:
                out.append((path, open(path, encoding='utf-8').read()))
            except Exception as e:
                print(f'跳过 {path}: {e}', file=sys.stderr)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--base', default='origin/main', help='基线 ref（默认 origin/main）')
    ap.add_argument('--message', default=None, help='commit message（默认取本地 HEAD）')
    args = ap.parse_args()

    changes = changed_files(args.base)
    if not changes:
        print('无改动，跳过')
        return 0
    print(f'待推送 {len(changes)} 个文件：')
    for path, content in changes:
        print(f'  {path} ({len(content or "")} chars)' if content else f'  {path} (删除)')
    if args.dry_run:
        return 0

    token = get_token()
    if not token:
        print('无法获取 GitHub token', file=sys.stderr)
        return 2

    # 1) 当前 ref / commit / tree
    ref = api(f'/repos/{OWNER}/{REPO}/git/ref/heads/{BRANCH}', token=token)
    base_sha = ref['object']['sha']
    base_commit = api(f'/repos/{OWNER}/{REPO}/git/commits/{base_sha}', token=token)
    base_tree = base_commit['tree']['sha']

    # 2) 每个文件建 blob
    entries = []
    for path, content in changes:
        if content is None:
            entries.append({'path': path, 'mode': '100644', 'type': 'blob', 'sha': None})
            continue
        blob = api(f'/repos/{OWNER}/{REPO}/git/blobs', 'POST',
                   {'content': content, 'encoding': 'utf-8'}, token)
        entries.append({'path': path, 'mode': '100644', 'type': 'blob', 'sha': blob['sha']})
        print(f'  blob {path} -> {blob["sha"][:8]}')

    # 3) 建 tree（base_tree 保留未改动文件）
    tree_entries = []
    for e in entries:
        if e['sha'] is None:
            tree_entries.append({'path': e['path'], 'mode': e['mode'],
                                 'type': 'blob', 'sha': None})
        else:
            tree_entries.append(e)
    tree = api(f'/repos/{OWNER}/{REPO}/git/trees', 'POST',
               {'base_tree': base_tree, 'tree': tree_entries}, token)
    print(f'tree -> {tree["sha"][:8]}')

    # 4) 建 commit
    if args.message:
        msg = args.message
    else:
        r = subprocess.run(['git', 'log', '-1', '--format=%B'], capture_output=True, text=True)
        msg = (r.stdout or '').strip() or 'chore: sync via API'
    commit = api(f'/repos/{OWNER}/{REPO}/git/commits', 'POST',
                 {'message': msg, 'tree': tree['sha'], 'parents': [base_sha]}, token)
    print(f'commit -> {commit["sha"][:8]}')

    # 5) 更新 ref
    api(f'/repos/{OWNER}/{REPO}/git/refs/heads/{BRANCH}', 'PATCH',
       {'sha': commit['sha'], 'force': False}, token)
    print(f'✅ 已推送到 {OWNER}/{REPO}@{BRANCH}: {commit["sha"][:8]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
