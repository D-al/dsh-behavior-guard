// test_context_services.mjs — 上下文服务生命周期管理单测（2026-12-03）
// 只测纯逻辑（配置解析 / 端口探测），不真 spawn 服务。
import { resolveServiceConfig, probePort } from './context_services.mjs'
let pass = 0, fail = 0
const check = (label, ok) => { if (ok) pass++; else { fail++; console.error('FAIL:', label) } }

// 1) 默认值可移植：不传 config 也能解析出结构（不崩）
const d = resolveServiceConfig({})
check('默认embed端口8092', d.embedPort === 8092)
check('默认recall端口8093', d.recallPort === 8093)
check('默认模型名', d.embedModelName === 'Qwen3-Embedding-0.6B-Q8_0')
check('默认autoIndex开', d.autoIndex === true)
check('有db路径', typeof d.db === 'string' && d.db.length > 0)
check('有脚本路径', d.recallScript.endsWith('context_recall_server.py'))

// 2) config 覆盖（换机器的核心路径）
const c = resolveServiceConfig({
  pythonPath: 'C:/Custom/python.exe',
  contextServices: {
    embedPort: 9092,
    recallPort: 9093,
    db: 'E:/custom/memory.sqlite3',
    embedThreads: 4,
    enabled: false,
    autoIndex: false,
  },
})
check('config覆盖embed端口', c.embedPort === 9092)
check('config覆盖recall端口', c.recallPort === 9093)
check('config覆盖db', c.db === 'E:/custom/memory.sqlite3')
check('config覆盖线程', c.embedThreads === 4)
check('config可禁用', c.enabled === false)
check('config可关autoIndex', c.autoIndex === false)
check('pythonPath透传', c.python === 'C:/Custom/python.exe')

// 3) 环境变量 > config（优先级）
process.env.CTX_EMB_PORT = '9992'
process.env.CTX_ARCHIVE_DB = 'D:/env/db.sqlite3'
const e = resolveServiceConfig({ contextServices: { embedPort: 9092, db: 'E:/config/db.sqlite3' } })
check('env覆盖embed端口', e.embedPort === 9992)
check('env覆盖db', e.db === 'D:/env/db.sqlite3')
delete process.env.CTX_EMB_PORT
delete process.env.CTX_ARCHIVE_DB

// 4) 端口探测：已知占用端口(用本机一个临时监听) vs 未占用端口
const net = await import('node:net')
const srv = net.createServer()
await new Promise(r => srv.listen(0, '127.0.0.1', r))
const livePort = srv.address().port
check('探测存活端口=true', await probePort(livePort) === true)
await new Promise(r => srv.close(r))
// 找一个大概率没占用的端口（用刚释放的）
check('探测关闭端口=false', await probePort(livePort, '127.0.0.1', 300) === false)

console.log(`test_context_services: ${pass} pass, ${fail} fail`)
if (fail > 0) process.exit(1)
