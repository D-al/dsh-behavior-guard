#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""context_embed.py — Qwen3-Embedding 客户端 + 向量化/混合检索（2026-12-02）

模型：Qwen3-Embedding-0.6B-Q8_0（639MB，1024 维，纯 CPU，不占 35B 显存）
服务：独立 llama-server 端口 8092（--pooling last --embd-normalize 2 -ngl 0）
  ⚠ Qwen3-Embedding 必须用 pooling=last（取 EOS 向量），不是 cls！

用法：
  python tools/context_embed.py health
  python tools/context_embed.py embed "中文查询"
  python tools/context_embed.py vectorize [--db ...] [--limit N]   # 给归档库补向量
  python tools/context_embed.py search "查询" [--db ...] [--limit 5]  # 混合检索
"""
import argparse
import json
import os
import sqlite3
import sys
import time
import urllib.request

try:
    import numpy as np
except ImportError:
    np = None

# 可移植配置（2026-12-03）：环境变量 > 原默认值。插件 ctx.effect 启动时注入这些变量。
EMB_PORT = int(os.environ.get('CTX_EMB_PORT', '8092'))
EMB_URL = os.environ.get('CTX_EMB_URL', 'http://127.0.0.1:%d/v1/embeddings' % EMB_PORT)
EMB_MODEL = os.environ.get('CTX_EMB_MODEL', 'Qwen3-Embedding-0.6B-Q8_0')
# Qwen3 官方检索指令前缀（+1~5% 分数）；只加在 query 上，文档不加
QUERY_PREFIX = 'Instruct: Given a Chinese query, retrieve relevant passages\nQuery: '
DEFAULT_DB = os.environ.get('CTX_ARCHIVE_DB', 'D:/Brain/dsh-data/context_archive.sqlite3')


def embed_one(text, is_query=False, timeout=30):
    if is_query:
        text = QUERY_PREFIX + text
    body = {'model': EMB_MODEL, 'input': text, 'encoding_format': 'float'}
    req = urllib.request.Request(EMB_URL, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    r = json.loads(urllib.request.urlopen(req, timeout=timeout).read())
    v = np.asarray(r['data'][0]['embedding'], dtype=np.float32)
    n = np.linalg.norm(v)
    return (v / n).astype(np.float32) if n > 0 else v


def embed_batch(texts, timeout=120):
    body = {'model': EMB_MODEL, 'input': texts, 'encoding_format': 'float'}
    req = urllib.request.Request(EMB_URL, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    r = json.loads(urllib.request.urlopen(req, timeout=timeout).read())
    out = []
    for d in sorted(r['data'], key=lambda x: x.get('index', 0)):
        v = np.asarray(d['embedding'], dtype=np.float32)
        n = np.linalg.norm(v)
        out.append((v / n).astype(np.float32) if n > 0 else v)
    return out


def cmd_health(args):
    t0 = time.time()
    v = embed_one('健康检查')
    print('OK dim=%d norm=%.4f latency=%.0fms' % (len(v), float(np.linalg.norm(v)), (time.time()-t0)*1000))
    return 0


def cmd_embed(args):
    v = embed_one(' '.join(args.text), is_query=True)
    print('dim=%d norm=%.4f first5=%s' % (len(v), float(np.linalg.norm(v)), v[:5].tolist()))
    return 0


def _text_hash(text):
    import hashlib
    return hashlib.sha256(str(text or '').encode('utf-8')).hexdigest()[:16]


def cmd_vectorize(args):
    """增量向量化。默认只补 NULL；--refresh 重算内容变了的；--force 全量重算。
    2026-12-03: 修改库文件后必须能感知——靠 text_hash 检测，避免旧向量配新文本。"""
    db = sqlite3.connect(args.db)
    # 确保 text_hash 列存在（老库兼容）
    try:
        db.execute('ALTER TABLE docs ADD COLUMN text_hash TEXT')
        db.commit()
    except sqlite3.Error:
        pass
    if getattr(args, 'force', False):
        rows = db.execute('SELECT id, text FROM docs ORDER BY id LIMIT ?', (args.limit,)).fetchall()
    elif getattr(args, 'refresh', False):
        # SQLite 无法在 SQL 算 sha256 → 取全部候选在 Python 侧比对 hash
        # 条件：向量缺失 OR hash不符（内容变了）——两个都要重算
        rows = db.execute('SELECT id, text, text_hash, embedding FROM docs ORDER BY id LIMIT ?',
                          (args.limit,)).fetchall()
        rows = [(i, t) for i, t, h, emb in rows
                if emb is None or h != _text_hash(t)]
    else:
        rows = db.execute('SELECT id, text FROM docs WHERE embedding IS NULL ORDER BY id LIMIT ?',
                          (args.limit,)).fetchall()
    if not rows:
        print('no docs need vectorize')
        return 0
    t0 = time.time()
    done = 0
    for i in range(0, len(rows), args.batch):
        chunk = rows[i:i+args.batch]
        try:
            vecs = embed_batch([r[1][:2000] for r in chunk])
        except Exception as e:
            print('batch failed: %s' % str(e)[:120], file=sys.stderr)
            continue
        for (doc_id, txt), v in zip(chunk, vecs):
            db.execute('UPDATE docs SET embedding=?, text_hash=? WHERE id=?',
                       (v.tobytes(), _text_hash(txt), doc_id))
        db.commit()
        done += len(chunk)
        print('vectorized %d/%d (%.1fs)' % (done, len(rows), time.time()-t0), file=sys.stderr)
    print('DONE %d vectors in %.1fs' % (done, time.time()-t0))
    return 0


def cmd_search(args):
    db = sqlite3.connect(args.db)
    q = ' '.join(args.query)
    qv = embed_one(q, is_query=True)

    # 向量检索：内存缓存矩阵（避免每次遍历 SQLite blob 重建，调研实测 p50 5s → 应 <1s）
    cache_path = args.db + '.veccache.npz'
    rows_meta = None
    mat = None
    try:
        import os as _os
        db_mtime = _os.path.getmtime(args.db)
        cache = np.load(cache_path, allow_pickle=False)
        if float(cache['mtime']) >= db_mtime - 1:
            mat = cache['mat']
            rows_meta = [tuple(x) for x in cache['meta']]
    except Exception:
        pass
    if mat is None or rows_meta is None:
        rows = db.execute('SELECT id, sid, seq, kind, text, embedding FROM docs WHERE embedding IS NOT NULL').fetchall()
        if rows:
            mat = np.frombuffer(b''.join(r[5] for r in rows), dtype=np.float32).reshape(len(rows), -1)
            rows_meta = [(r[0], r[1], r[2], r[3], r[4]) for r in rows]
            if len(rows) % 64 == 0:  # 稳定点才缓存，避免半途写
                try:
                    np.savez_compressed(cache_path, mat=mat,
                                        meta=np.array(rows_meta, dtype=object), mtime=_os.path.getmtime(args.db))
                except Exception:
                    pass
    scored = []
    if mat is not None and rows_meta:
        sims = mat @ qv
        for idx in np.argsort(-sims)[:args.limit * 3]:
            r = rows_meta[idx]
            scored.append((float(sims[idx]), r[1], r[2], r[3], r[4]))

    # 词法检索（FTS5 BM25）补充
    terms = [t for t in q.replace('"', '').split() if t]
    lexical = []
    if terms:
        fts_q = ' OR '.join('"%s"' % t.replace('"', '') for t in terms)
        try:
            lexical = db.execute('''SELECT d.sid, d.seq, d.kind, substr(d.text,1,240), bm25(docs_fts) s
                                    FROM docs_fts f JOIN docs d ON d.id=f.rowid
                                    WHERE docs_fts MATCH ? ORDER BY s LIMIT ?''',
                                 (fts_q, args.limit)).fetchall()
        except sqlite3.Error:
            pass

    # RRF 融合（k=60）
    rrf = {}
    for rank, r in enumerate(scored):
        key = (r[1], r[2], r[3])
        rrf[key] = rrf.get(key, 0) + 1.0 / (60 + rank + 1)
        rrf.setdefault('_text_' + str(key), r[4])
    for rank, r in enumerate(lexical):
        key = (r[0], r[1], r[2])
        rrf[key] = rrf.get(key, 0) + 1.0 / (60 + rank + 1)
        rrf.setdefault('_text_' + str(key), r[3])
    merged = sorted([k for k in rrf if isinstance(k, tuple)], key=lambda k: -rrf[k])[:args.limit]
    if not merged:
        print('no results (vectorized docs: %d)' % len(rows))
        return 0
    for k in merged:
        print('--- [%s] sid=%s seq=%s rrf=%.4f' % (k[2], k[0], k[1], rrf[k]))
        print(' '.join(str(rrf.get('_text_' + str(k), '')).split())[:args.snippet])
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default=DEFAULT_DB)
    sub = ap.add_subparsers(dest='cmd')
    sub.add_parser('health').set_defaults(func=cmd_health)
    p = sub.add_parser('embed'); p.add_argument('text', nargs='+'); p.set_defaults(func=cmd_embed)
    p = sub.add_parser('vectorize'); p.add_argument('--limit', type=int, default=10000)
    p.add_argument('--refresh', action='store_true', help='recompute vectors for docs whose text changed')
    p.add_argument('--force', action='store_true', help='recompute all vectors')
    p.add_argument('--batch', type=int, default=16); p.set_defaults(func=cmd_vectorize)
    p = sub.add_parser('search'); p.add_argument('query', nargs='+')
    p.add_argument('--limit', type=int, default=5); p.add_argument('--snippet', type=int, default=240)
    p.set_defaults(func=cmd_search)
    args = ap.parse_args()
    if not hasattr(args, 'func'):
        ap.print_help(); return 1
    return args.func(args)


if __name__ == '__main__':
    sys.exit(main())
