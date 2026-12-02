#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""context_recall_server.py — 常驻检索服务（2026-12-03）

解决 Node 侧 child_process 每次冷启动 Python（0.5s）+ import numpy + 加载 36MB 缓存（0.66s）
导致的 6.8s 延迟。常驻后：embedding HTTP ~1s + 矩阵乘 ~10ms → 预期 <1.5s。

接口（极简 HTTP，标准库）：
  GET  /health
  POST /search  {"query":"...", "limit":3, "snippet":300}
       -> {"ok":true,"hits":N,"text":"...","ms":M}

启动：python tools/context_recall_server.py --port 8093
"""
import argparse
import json
import os
import sqlite3
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from context_embed import embed_one, DEFAULT_DB

_mat = None
_meta = None
_db_mtime = None  # 内容指纹元组 (count, max_id, hash_len_sum)


def _content_sig(db_path):
    """内容指纹：文档数 + max_id + 所有 text_hash 的聚合（任意文档内容变化都能感知）"""
    con = sqlite3.connect(db_path)
    try:
        return con.execute('SELECT COUNT(*), COALESCE(MAX(id),0), '
                           'COALESCE(GROUP_CONCAT(text_hash),\'\') FROM docs '
                           'WHERE embedding IS NOT NULL').fetchone()
    finally:
        con.close()


def load_matrix(db_path):
    global _mat, _meta, _db_mtime
    con = sqlite3.connect(db_path)
    rows = con.execute('SELECT id, sid, seq, kind, text, embedding FROM docs WHERE embedding IS NOT NULL').fetchall()
    con.close()
    if not rows:
        return 0
    _mat = np.frombuffer(b''.join(r[5] for r in rows), dtype=np.float32).reshape(len(rows), -1)
    _meta = [(r[1], r[2], r[3], r[4]) for r in rows]
    _db_mtime = _content_sig(db_path)
    return len(rows)


def refresh_if_needed(db_path):
    """检测库变化并重载（2026-12-03）
    WAL 模式下主库 mtime 不动，改用内容指纹：文档数 + 最大 id + hash 聚合。
    每次检索只查一次轻量聚合 SQL（<1ms），可靠且不受 WAL checkpoint 影响。"""
    global _db_mtime
    try:
        sig = _content_sig(db_path)
        if sig != _db_mtime:
            load_matrix(db_path)
            _db_mtime = sig
    except Exception:
        pass


def search(query, limit=3, snippet=300, db_path=DEFAULT_DB):
    t0 = time.time()
    refresh_if_needed(db_path)
    if _mat is None or _meta is None:
        return {'ok': False, 'error': 'no vectors', 'ms': int((time.time()-t0)*1000)}
    qv = embed_one(query, is_query=True)
    sims = _mat @ qv
    top = np.argsort(-sims)[:max(limit * 2, 6)]
    blocks = []
    for idx in top:
        sid, seq, kind, text = _meta[idx]
        blocks.append('--- [%s] sid=%s seq=%s sim=%.3f\n%s' % (
            kind, sid, seq, float(sims[idx]), ' '.join(text.split())[:snippet]))
        if len(blocks) >= limit:
            break
    return {'ok': True, 'hits': len(blocks), 'text': '[harness 外部记忆 · 历史相关片段，仅供参考]\n' + '\n\n'.join(blocks),
            'ms': int((time.time()-t0)*1000)}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path == '/health':
            self._json({'ok': True, 'vectors': 0 if _mat is None else len(_mat)})
        else:
            self._json({'ok': False, 'error': 'not found'}, 404)

    def do_POST(self):
        if self.path != '/search':
            self._json({'ok': False, 'error': 'not found'}, 404)
            return
        try:
            n = int(self.headers.get('Content-Length', 0))
            req = json.loads(self.rfile.read(n) or b'{}')
            r = search(str(req.get('query', '')), int(req.get('limit', 3)),
                       int(req.get('snippet', 300)), str(req.get('db', DEFAULT_DB)))
            self._json(r)
        except Exception as e:
            self._json({'ok': False, 'error': str(e)[:200]}, 500)

    def _json(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode('utf8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8093)
    ap.add_argument('--db', default=DEFAULT_DB)
    ap.add_argument('--parent-pid', type=int, default=0,
                    help='watchdog: exit when parent process dies (avoids orphans on hard kill)')
    ap.add_argument('--parent-poll', type=float, default=2.0, help='parent check interval seconds')
    args = ap.parse_args()
    n = load_matrix(args.db)
    print('recall server ready: %d vectors, port %d parent=%d' % (n, args.port, args.parent_pid), flush=True)

    # 父进程看门狗（2026-12-03）：dsh 被强杀时 ctx.effect disposer 来不及跑，
    # detached 子进程会变孤儿。轮询父进程 PID，父死则 os._exit 立刻退出。
    if args.parent_pid > 0:
        import threading
        def watchdog():
            while True:
                time.sleep(args.parent_poll)
                if not _process_alive(args.parent_pid):
                    print('parent %d gone, exiting' % args.parent_pid, flush=True)
                    os._exit(0)  # 不走 finally（无状态服务，直接退出最可靠）
        t = threading.Thread(target=watchdog, daemon=True)
        t.start()

    ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()


def _process_alive(pid):
    """跨平台判断进程存活：Windows 用 os.kill(pid,0)，Unix 同样可用"""
    try:
        if os.name == 'nt':
            import ctypes
            handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            if not handle:
                return False
            code = ctypes.c_ulong()
            ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
            ctypes.windll.kernel32.CloseHandle(handle)
            return bool(ok) and code.value == 259  # STILL_ACTIVE
        os.kill(pid, 0)
        return True
    except Exception:
        return False


if __name__ == '__main__':
    main()
