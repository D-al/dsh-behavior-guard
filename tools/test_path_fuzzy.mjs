// 单测：路径 fuzzy 候选生成器（2026-11-30）
import { similarity, suggestPaths, hasClearWinner } from './path_fuzzy.mjs'
let pass = 0, fail = 0
const ok = (c, n) => c ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n))

console.log('=== similarity ===')
ok(similarity('/a/b/test.txt', '/a/b/test.txt') === 1, '完全相同 = 1')
ok(similarity('/a/b/test.txt', '/x/y/test.txt') === 0.95, '跨目录同名 = 0.95')
ok(similarity('/a/b/test.txt', '/a/b/TEST.TXT') === 1, '大小写不敏感')
ok(similarity('/a/b/test.txt', '/a/b/test.md') > 0.7, '扩展名不同仍相似（0.775）')
ok(similarity('/a/b/test.txt', '/z/q/completely_other.xyz') < 0.4, '无关路径低分')
ok(similarity('', '/a') === 0, '空串 = 0')

console.log('=== suggestPaths（只建议不替换）===')
const files = [
  'D:/Brain/workspace/bench/critbank.json',
  'D:/Brain/workspace/bench/critbank_old.json',
  'D:/Brain/workspace/bench/other.json',
  'D:/Brain/publish/README.md',
]
const r1 = suggestPaths('D:/Brain/workspace/bench/critbnak.json', files)
ok(r1.length > 0, 'typo 路径 → 有候选')
ok(r1[0].path.includes('critbank'), 'top1 是 critbank（basename 加权）')
ok(r1.every(x => typeof x.score === 'number'), '每个候选带 score')

const r2 = suggestPaths('D:/nothing/missing.xyz', files, { threshold: 0.6 })
ok(r2.length === 0, '完全无关路径 → 无候选（不硬凑）')

const r3 = suggestPaths('critbank.json', files, { parentHint: 'D:/Brain/workspace/bench' })
ok(r3.length > 0 && r3[0].path.includes('bench'), '同目录加分生效')

console.log('=== hasClearWinner ===')
ok(hasClearWinner([{ path: 'a', score: 0.95 }]) === true, '单一高分 = 明确')
ok(hasClearWinner([{ path: 'a', score: 0.9 }, { path: 'b', score: 0.5 }]) === true, '明显领先 = 明确')
ok(hasClearWinner([{ path: 'a', score: 0.9 }, { path: 'b', score: 0.85 }]) === false, '接近 = 不明确')
ok(hasClearWinner([]) === false, '空列表 = 不明确')

console.log(`\n结果 ${pass} PASS / ${fail} FAIL`)
process.exit(fail ? 1 : 0)
