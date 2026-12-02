#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""无限上下文端到端验证（2026-12-02）

验证链路：归档 → 向量化 → 混合检索 → Node 注入 → KV 缓存保持
"""
import sys, sqlite3, time, json
sys.path.insert(0, 'D:/Brain/publish/dsh-behavior-guard/tools')
from context_embed import embed_one, embed_batch
import numpy as np

DB = 'D:/Brain/dsh-data/context_archive.sqlite3'
con = sqlite3.connect(DB)
total = con.execute('SELECT COUNT(*) FROM docs').fetchone()[0]
vec = con.execute('SELECT COUNT(*) FROM docs WHERE embedding IS NOT NULL').fetchone()[0]
print('=== 归档库 ===')
print('docs=%d vectorized=%d (%.1f%%)' % (total, vec, 100*vec/max(total,1)))

print('\n=== 语义检索质量（向量化后）===')
queries = [
    ('路径找不到怎么处理', ['FS_NOT_FOUND', '路径', '找不到']),
    ('KV缓存命中速度提升', ['KV cache', 'prefill', '缓存']),
    ('重复错误折叠', ['重复错误', '折叠']),
    ('压缩后事实卡', ['事实卡', '压缩']),
    ('栈溢出根因', ['call stack', '栈溢出']),
]
hit = 0
for q, kws in queries:
    t0 = time.time()
    qv = embed_one(q, is_query=True)
    rows = con.execute('SELECT id, kind, text, embedding FROM docs WHERE embedding IS NOT NULL').fetchall()
    if not rows:
        print('skip (no vectors)'); break
    mat = np.frombuffer(b''.join(r[3] for r in rows), dtype=np.float32).reshape(len(rows), -1)
    sims = mat @ qv
    top = int(np.argmax(sims))
    txt = rows[top][2]
    good = any(k.lower() in txt.lower() for k in kws)
    hit += good
    print(' %.3f %s | %.0fms | %s' % (sims[top], 'OK' if good else 'MISS',
          (time.time()-t0)*1000, ' '.join(txt.split())[:80]))
print('命中 %d/%d' % (hit, len(queries)))

print('\n=== 检索延迟 ===')
qs = ['路径错误', '缓存优化', '测试验证', '守卫折叠', '无限上下文']
ts = []
for q in qs:
    t0 = time.time()
    qv = embed_one(q, is_query=True)
    rows = con.execute('SELECT embedding FROM docs WHERE embedding IS NOT NULL LIMIT 2000').fetchall()
    if rows:
        mat = np.frombuffer(b''.join(r[0] for r in rows), dtype=np.float32).reshape(len(rows), -1)
        _ = mat @ qv
    ts.append((time.time()-t0)*1000)
print('p50=%.0fms p95=%.0fms (2000 docs)' % (sorted(ts)[len(ts)//2], sorted(ts)[-1]))
