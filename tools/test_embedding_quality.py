#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""embedding 质量与速度实测（2026-12-02）"""
import sys, time
sys.path.insert(0, 'D:/Brain/publish/dsh-behavior-guard/tools')
from context_embed import embed_one, embed_batch
import numpy as np

print('=== 1. 中文语义相似度（同义 vs 无关）===')
pairs = [
    ('如何修复文件路径错误', '路径找不到文件怎么解决', True),
    ('重复读取同一个文件', '同一个文件被读了好几遍', True),
    ('KV缓存命中很快', '这个词和那句话完全无关', False),
    ('Python读取JSON配置', '怎么在Python里解析json文件', True),
    ('今天天气很好', '数据库连接池配置', False),
]
ok = 0
for a, b, expect_similar in pairs:
    va, vb = embed_one(a, is_query=True), embed_one(b, is_query=True)
    sim = float(va @ vb)
    hit = (sim > 0.5) if expect_similar else (sim < 0.5)
    ok += hit
    print(' %.3f %s | %s / %s' % (sim, 'OK' if hit else 'FAIL', a, b))
print('语义判定 %d/%d' % (ok, len(pairs)))

print('\n=== 2. 中文query检索代码/路径文档（top-1命中）===')
docs = [
    'smart_read 用 basename 锚定路径，解决 FS_NOT_FOUND',
    'KV cache 前缀命中时 prefill 从 23275ms 降到 175ms',
    'pytest 运行 5 passed 是验证通过的硬证据',
    'context_error_fold 折叠重复错误，首次完整保留',
    'D:/Brain/workspace/bench/_trace.jsonl 记录所有守卫事件',
    'llama-server --pooling last 用于 Qwen3-Embedding',
]
queries = [
    ('路径找不到怎么处理', 0),
    ('缓存命中速度提升多少', 1),
    ('测试通过了吗', 2),
    ('重复错误怎么治理', 3),
    ('trace日志文件在哪', 4),
    ('embedding用什么pooling', 5),
]
dv = embed_batch(docs)
hit = 0
for q, expect in queries:
    qv = embed_one(q, is_query=True)
    sims = np.array([float(v @ qv) for v in dv])
    top = int(np.argmax(sims))
    good = top == expect
    hit += good
    print(' %.3f top%d %s | %s -> %s' % (sims[top], top, 'OK' if good else 'MISS', q, docs[top][:40]))
print('检索命中 %d/%d' % (hit, len(queries)))

print('\n=== 3. 速度（批量16条）===')
t0 = time.time()
embed_batch(docs * 3)
dt = time.time() - t0
print('16 docs: %.2fs -> %.0fms/doc' % (dt, dt / 18 * 1000))
