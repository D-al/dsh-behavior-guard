/**
 * context_services.mjs — 外部上下文服务生命周期管理（2026-12-03）
 *
 * 把 embedding(8092) + recall(8093) 两个长驻服务收进 harness 插件，
 * 用 ctx.effect 管理：插件就绪时拉起，插件卸载/dsh 退出时精确清理。
 * 照抄 dsh-classifier-autostart / dsh-searxng-autostart 的已验证模式。
 *
 * 可移植：所有路径走 config > 环境变量 > 候选自动探测三层回退，
 * 不硬编码机器专属路径。换机器只需在 cordis.patch.yml 的 config 覆盖。
 *
 * 关键 Windows 坑（本机实测）：
 *  - detached + stdio:'ignore' 的子进程无控制台，child.kill() 只等于 TerminateProcess；
 *  - 可靠清理用 taskkill /PID /T /F（插件 :722 同款）。
 */
import { spawn, execFile } from 'node:child_process'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 环境变量 > 显式值 > 默认值 */
const pick = (envKey, explicit, fallback) =>
  (process.env[envKey] != null && process.env[envKey] !== '')
    ? process.env[envKey] : (explicit != null && explicit !== '' ? explicit : fallback)

/** 候选路径自动探测：返回第一个存在的，都没有返回 null */
function findFirst(candidates) {
  for (const c of candidates) { if (c && fs.existsSync(c)) return c }
  return null
}

/** TCP 端口探测（判断是否已在运行） */
export function probePort(port, host = '127.0.0.1', timeoutMs = 1200) {
  return new Promise((resolve) => {
    const sock = net.connect(Number(port), host)
    let done = false
    const finish = (v) => { if (!done) { done = true; try { sock.destroy() } catch {} resolve(v) } }
    sock.setTimeout(timeoutMs)
    sock.on('connect', () => finish(true))
    sock.on('error', () => finish(false))
    sock.on('timeout', () => finish(false))
  })
}

/** 解析服务配置（可移植核心） */
export function resolveServiceConfig(config = {}) {
  const cfg = config.contextServices && typeof config.contextServices === 'object'
    ? config.contextServices : {}

  // Python 可执行文件：显式 > env > 候选探测
  const python = pick('CTX_PYTHON', cfg.python || config.pythonPath, null)
    || findFirst([
      'D:/Python/python.exe',
      'C:/Python312/python.exe',
      'C:/Python311/python.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Programs/Python/Python312/python.exe'),
      'python', // 最后兜底：PATH
    ])

  // llama-server exe
  const llamaExe = pick('CTX_LLAMA_EXE', cfg.llamaExe, null)
    || findFirst([
      'D:/llama.cpp/build/bin/llama-server.exe',
      'C:/llama.cpp/build/bin/llama-server.exe',
      path.join(process.env.USERPROFILE || '', 'llama.cpp/build/bin/llama-server.exe'),
    ])

  // embedding 模型（GGUF）
  const model = pick('CTX_EMB_MODEL_PATH', cfg.model, null)
    || findFirst([
      'E:/models/Qwen3-Embedding-0.6B-Q8_0.gguf',
      'D:/models/Qwen3-Embedding-0.6B-Q8_0.gguf',
      path.join(process.env.USERPROFILE || '', 'models/Qwen3-Embedding-0.6B-Q8_0.gguf'),
    ])

  // 归档数据库 / 会话目录 / live JSONL（传给 Python 服务与后续索引）
  const db = pick('CTX_ARCHIVE_DB', cfg.db, 'D:/Brain/dsh-data/context_archive.sqlite3')
  const sessionGlob = pick('CTX_SESSION_GLOB', cfg.sessionGlob, 'D:/Brain/dsh-data/sessions/**/session.v4.jsonl.zstd')
  const liveJsonl = pick('CTX_LIVE_JSONL', cfg.liveJsonl, 'D:/Brain/dsh-data/context_live.jsonl')

  return {
    enabled: cfg.enabled !== false,
    python,
    llamaExe,
    model,
    embedPort: Number(pick('CTX_EMB_PORT', cfg.embedPort, '8092')),
    recallPort: Number(pick('CTX_RECALL_PORT', cfg.recallPort, '8093')),
    embedModelName: pick('CTX_EMB_MODEL', cfg.embedModelName, 'Qwen3-Embedding-0.6B-Q8_0'),
    embedThreads: Number(pick('CTX_EMB_THREADS', cfg.embedThreads, '8')),
    db,
    sessionGlob,
    liveJsonl,
    recallScript: cfg.recallScript || path.join(__dirname, 'context_recall_server.py'),
    archiveScript: cfg.archiveScript || path.join(__dirname, 'context_archive.py'),
    embedScript: cfg.embedScript || path.join(__dirname, 'context_embed.py'),
    logDir: cfg.logDir || path.join(__dirname, '..', 'logs'),
    watchdogScript: cfg.watchdogScript || path.join(__dirname, 'service_watchdog.py'),
    autoIndex: cfg.autoIndex !== false,       // 启动后增量索引 live JSONL + 补向量
    indexIntervalMs: Number(cfg.indexIntervalMs || 60000),
    healthTimeoutMs: Number(cfg.healthTimeoutMs || 15000),
  }
}

/** 可靠清理进程（taskkill /T /F 杀进程树） */
function killTree(pid) {
  if (!pid) return
  try {
    execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  } catch {}
}

/**
 * 注册服务生命周期到 ctx.effect。
 * 插件就绪 → 探测端口 → 未运行则 spawn；增量索引定时器；
 * 插件卸载 → 清理定时器 + taskkill 本次拉起的所有服务。
 * @returns {{config:object, status:()=>object}} 状态供诊断
 */
export function registerContextServices(ctx, config = {}) {
  const cfg = resolveServiceConfig(config)
  const dbg = (m) => { try { ctx.logger?.info?.('[context-services] ' + m) } catch {} }
  const warn = (m) => { try { ctx.logger?.warn?.('[context-services] ' + m) } catch {} }
  const children = []
  let indexTimer = null
  let ready = false

  if (!cfg.enabled) { dbg('disabled by config'); return { config: cfg, status: () => ({ enabled: false }) } }

  // 校验关键依赖，缺失只告警不拖垮插件（fail-open）
  if (!cfg.python || cfg.python === 'python') warn('python not found (will rely on PATH)')
  if (!cfg.llamaExe) warn('llama-server.exe not found — embedding service will be skipped')
  if (!cfg.model) warn('embedding model GGUF not found — embedding service will be skipped')
  if (!fs.existsSync(cfg.recallScript)) warn('recall server script not found: ' + cfg.recallScript)

  ctx.effect(() => {
    let disposed = false

    const boot = async () => {
      try {
        // 1) embedding 服务（8092）
        if (cfg.llamaExe && cfg.model && fs.existsSync(cfg.llamaExe) && fs.existsSync(cfg.model)) {
          if (!await probePort(cfg.embedPort)) {
            const env = {
              CUDA_VISIBLE_DEVICES: '',
              CTX_ARCHIVE_DB: cfg.db,
              CTX_SESSION_GLOB: cfg.sessionGlob,
              CTX_LIVE_JSONL: cfg.liveJsonl,
            }
            const args = [
              '-m', cfg.model, '--host', '127.0.0.1', '--port', String(cfg.embedPort),
              '--embedding', '--pooling', 'last', '--embd-normalize', '2',
              '-c', '8192', '-b', '4096', '-ub', '4096', '-np', '1',
              '-t', String(cfg.embedThreads), '-ngl', '0', '--no-webui',
            ]
            // spawnService 内部继承 process.env；这里通过临时合并注入服务专属 env
            const child = spawnServiceWithEnv(cfg.llamaExe, args, path.dirname(cfg.llamaExe),
              path.join(cfg.logDir, 'embedding.log'), env)
            children.push({ child, tag: 'embedding', port: cfg.embedPort })
            dbg('embedding spawned pid=' + child.pid + ' port=' + cfg.embedPort)
            child.on('error', (e) => warn('embedding spawn error: ' + (e && e.message)))
            child.unref()
            // 父死看门狗：dsh 被强杀时 disposer 来不及跑，watchdog 检测父死 → taskkill 8092
            if (cfg.python && fs.existsSync(cfg.watchdogScript)) {
              const wd = spawnServiceWithEnv(cfg.python,
                ['-B', cfg.watchdogScript, '--parent-pid', String(process.pid),
                 '--kill-port', String(cfg.embedPort)],
                path.dirname(cfg.watchdogScript), path.join(cfg.logDir, 'embed-watchdog.log'))
              children.push({ child: wd, tag: 'embed-watchdog' })
              wd.unref()
              dbg('embed watchdog spawned pid=' + wd.pid)
            }
          } else {
            dbg('embedding port ' + cfg.embedPort + ' already up, skip')
          }
        }

        // 2) recall 服务（8093）
        if (cfg.python && fs.existsSync(cfg.recallScript)) {
          if (!await probePort(cfg.recallPort)) {
            const child = spawnServiceWithEnv(cfg.python,
              ['-B', cfg.recallScript, '--port', String(cfg.recallPort), '--db', cfg.db,
               '--parent-pid', String(process.pid)],  // 父死看门狗：防强杀 dsh 时变孤儿
              path.dirname(cfg.recallScript), path.join(cfg.logDir, 'recall.log'),
              { CTX_ARCHIVE_DB: cfg.db, CTX_SESSION_GLOB: cfg.sessionGlob, CTX_LIVE_JSONL: cfg.liveJsonl })
            children.push({ child, tag: 'recall', port: cfg.recallPort })
            dbg('recall spawned pid=' + child.pid + ' port=' + cfg.recallPort)
            child.on('error', (e) => warn('recall spawn error: ' + (e && e.message)))
            child.unref()
          } else {
            dbg('recall port ' + cfg.recallPort + ' already up, skip')
          }
        }

        // 3) 增量索引定时器：把 live JSONL 增量入库 + 补向量（真正的实时闭环）
        if (cfg.autoIndex && cfg.python && fs.existsSync(cfg.archiveScript)) {
          const runIndex = () => {
            if (disposed) return
            try {
              execFile(cfg.python, ['-B', cfg.archiveScript, 'index', cfg.sessionGlob, '--db', cfg.db],
                { windowsHide: true, timeout: cfg.healthTimeoutMs }, () => {})
              execFile(cfg.python, ['-B', cfg.embedScript, '--db', cfg.db, 'vectorize', '--refresh'],
                { windowsHide: true, timeout: cfg.healthTimeoutMs }, () => {})
            } catch {}
          }
          setTimeout(runIndex, 5000) // 启动后 5s 先跑一次
          indexTimer = setInterval(runIndex, cfg.indexIntervalMs)
          if (indexTimer.unref) indexTimer.unref()
        }
        ready = true
        dbg('services boot done, children=' + children.length)
      } catch (e) { warn('boot exception: ' + (e && e.message)) }
    }
    boot()

    return () => {
      disposed = true
      ready = false
      if (indexTimer) { try { clearInterval(indexTimer) } catch {} }
      dbg('disposer called, stopping ' + children.length + ' services')
      for (const c of children) {
        killTree(c.child?.pid)
        dbg('taskkill /T /F ' + c.tag + ' pid=' + c.child?.pid)
      }
      children.length = 0
    }
  })

  return {
    config: cfg,
    status: () => ({
      enabled: cfg.enabled,
      ready,
      embedPort: cfg.embedPort,
      recallPort: cfg.recallPort,
      children: children.map(c => ({ tag: c.tag, pid: c.child?.pid, port: c.port })),
      db: cfg.db,
    }),
  }
}

/** 带自定义 env 的 spawn（spawnService 的变体） */
function spawnServiceWithEnv(exe, args, cwd, logPath, extraEnv = {}) {
  try { fs.mkdirSync(path.dirname(logPath), { recursive: true }) } catch {}
  const logFd = fs.openSync(logPath, 'a')
  const opts = {
    cwd,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    creationFlags: 0x08000000,
    env: { ...process.env, ...extraEnv }, // CUDA_VISIBLE_DEVICES='' 确保 embedding 不吃显存
  }
  const child = spawn(exe, args, opts)
  try { fs.closeSync(logFd) } catch {}
  return child
}
