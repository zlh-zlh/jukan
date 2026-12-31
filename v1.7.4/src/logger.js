/**
 * 日志收集模块（纯本地，不联网）
 *
 * 目标（用户诉求，2026-12-19）：运行时的各类信息统一落到日志模块里，
 * 并在设置界面里可以调整开关、级别、分类和文件保留策略。
 *
 * 设计要点：
 *  - 零外部依赖，不引用 electron（目录可传入 logRoot，方便单独自测）；
 *  - 一次写入先入内存缓冲，约 350ms 批量落盘（appendFileSync，600 权限），退出时 flush；
 *  - 所有平台的日志统一收进家目录下的隐藏目录 `~/.jukan/`：
 *    日志按天分文件 `~/.jukan/logs/jukan-YYYY-MM-DD.log`，单文件超上限自动滚动 `.1.log`、`.2.log`…；
 *  - 按「最多文件数 / 保留天数」自动清理旧文件，任何文件操作失败都静默降级；
 *  - 自动接管 console.log/info/warn/error/debug：原有调用照常输出到终端，同时按
 *    `[标签]` 归类进日志（不改动既有业务代码）；捕获开关可关；
 *  - 日志级别与分类可过滤（error 级别仍需通过级别门槛与 error 分类）；
 *  - 不记录 cookie、密码等凭据；主进程显式记录 URL 时只记 origin+pathname。
 *
 * 配置保存在 `~/.jukan/logging.json`，日志文件在 `~/.jukan/logs/`（隐藏目录，权限 600）。
 */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 }
const LEVEL_OPTIONS = [
  { id: 'error', label: '仅错误' },
  { id: 'warn', label: '错误与警告' },
  { id: 'info', label: '常规信息（推荐）' },
  { id: 'debug', label: '调试（详细）' },
]

const CATEGORIES = {
  app: { label: '启动与窗口', desc: '启动、窗口、托盘、退出' },
  nav: { label: '平台与页面', desc: '切换平台、页面加载、视频弹窗与链接分流' },
  cache: { label: '素材预缓存', desc: '轮转、采集与界面替换' },
  media: { label: '下载与存图', desc: '另存图片、图集、快照与下载结果' },
  enhance: { label: '平台增强', desc: '优酷保活、抖音存图探测、爱奇艺补丁' },
  error: { label: '异常与崩溃', desc: '未捕获异常、页面加载失败、渲染/子进程退出' },
  ui: { label: '界面与设置', desc: '设置打开与变更、日志维护操作' },
  log: { label: '日志自身', desc: '日志模块的启停与清理记录' },
}

const DEFAULTS = {
  enabled: true,
  level: 'info',
  captureConsole: true,
  maxFileKB: 2048,
  maxFiles: 7,
  retentionDays: 7,
  categories: Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, true])),
}
const LIMITS = {
  maxFileKB: [256, 512, 1024, 2048, 5120, 10240],
  maxFiles: [1, 3, 5, 7, 14, 30, 60],
  retentionDays: [1, 3, 7, 14, 30, 90, 365],
}
const FILE_RE = /^jukan-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.log$/
const FLUSH_MS = 350
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_LINE_CHARS = 4000
const RING_MAX = 400

let cfg = cloneDefaults()
let initialized = false
let dir = ''
let cfgFile = ''
let version = ''
let currentDay = ''
let seq = 0
let curPath = ''
let curSize = 0
let buffer = []
let bufferedBytes = 0
let flushTimer = null
let cleanupTimer = null
let ring = []
let notifyEntry = null
let hooked = false

/* ------------------------------------------------------------ 小工具 */

function cloneDefaults() {
  return { ...DEFAULTS, categories: { ...DEFAULTS.categories } }
}

function pad(n, len = 2) {
  return String(n).padStart(len, '0')
}

/** 本地时间 ISO 串，带时区偏移（日志里一眼看出本地时刻） */
function localISO(d) {
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  )
}

function dayStr(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function fmtBytes(n) {
  const v = Number(n) || 0
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`
  return `${(v / 1024 / 1024).toFixed(2)} MB`
}

function truncate(s, max) {
  const str = String(s == null ? '' : s)
  return str.length > max ? str.slice(0, max) + '…' : str
}

function fmtArg(a) {
  if (typeof a === 'string') return a
  if (a instanceof Error) return a.stack || a.message || String(a)
  if (a === undefined) return 'undefined'
  if (a === null) return 'null'
  if (typeof a === 'number' || typeof a === 'boolean' || typeof a === 'bigint') return String(a)
  try {
    return JSON.stringify(a)
  } catch (_) {
    return String(a)
  }
}

function safePublicCfg() {
  return {
    enabled: cfg.enabled,
    level: cfg.level,
    captureConsole: cfg.captureConsole,
    maxFileKB: cfg.maxFileKB,
    maxFiles: cfg.maxFiles,
    retentionDays: cfg.retentionDays,
    categories: { ...cfg.categories },
  }
}

/* ------------------------------------------------------------ 配置 */

function sanitizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const pickNum = (v, list, def) => {
    const n = Number(v)
    return list.includes(n) ? n : def
  }
  const categories = {}
  for (const k of Object.keys(CATEGORIES)) {
    categories[k] = !src.categories || src.categories[k] !== false
  }
  return {
    enabled: src.enabled !== false,
    level: Object.prototype.hasOwnProperty.call(LEVELS, src.level) ? src.level : DEFAULTS.level,
    captureConsole: src.captureConsole !== false,
    maxFileKB: pickNum(src.maxFileKB, LIMITS.maxFileKB, DEFAULTS.maxFileKB),
    maxFiles: pickNum(src.maxFiles, LIMITS.maxFiles, DEFAULTS.maxFiles),
    retentionDays: pickNum(src.retentionDays, LIMITS.retentionDays, DEFAULTS.retentionDays),
    categories,
  }
}

function loadConfig() {
  let raw = null
  try {
    raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
  } catch (_) {
    raw = null
  }
  cfg = sanitizeConfig(raw || {})
  // 首次运行写一份默认配置，方便用户直接看到文件位置
  if (!raw) saveConfig()
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(cfgFile, JSON.stringify(safePublicCfg(), null, 2) + '\n', { mode: 0o600 })
    return true
  } catch (_) {
    return false
  }
}

/**
 * 更新配置（局部 patch）。返回最新 getState()。
 * 修改立即生效：级别/分类立即影响过滤；文件上限/数量/天数立即触发清理检查。
 */
function updateConfig(patch) {
  const prev = cfg
  const p = patch && typeof patch === 'object' ? patch : {}
  const merged = { ...prev, ...p }
  merged.categories = {
    ...prev.categories,
    ...(p.categories && typeof p.categories === 'object' ? p.categories : {}),
  }
  cfg = sanitizeConfig(merged)
  saveConfig()
  const changed = []
  for (const k of ['enabled', 'level', 'captureConsole', 'maxFileKB', 'maxFiles', 'retentionDays']) {
    if (prev[k] !== cfg[k]) changed.push(k)
  }
  for (const k of Object.keys(CATEGORIES)) {
    if (prev.categories[k] !== cfg.categories[k]) changed.push(`categories.${k}`)
  }
  if (initialized) {
    if (cfg.maxFiles !== prev.maxFiles || cfg.retentionDays !== prev.retentionDays) cleanupOld()
    if (changed.length) log('info', 'log', '日志设置已更新', { changed, config: safePublicCfg() })
  }
  return getState()
}

/* ------------------------------------------------------------ 文件 */

function parseLogName(name) {
  const m = FILE_RE.exec(name)
  if (!m) return null
  return { day: m[1], seq: m[2] ? Number(m[2]) : 0 }
}

/** 列出日志文件（新的在前） */
function listFiles() {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch (_) {
    return []
  }
  const out = []
  for (const name of names) {
    const meta = parseLogName(name)
    if (!meta) continue
    try {
      const st = fs.statSync(path.join(dir, name))
      if (!st.isFile()) continue
      out.push({ name, size: st.size, mtime: st.mtimeMs, day: meta.day, seq: meta.seq })
    } catch (_) {}
  }
  out.sort((a, b) => b.day.localeCompare(a.day) || b.seq - a.seq)
  return out
}

/** 定位当天当前应写入的文件（已存在则接着写，序号取当天最大） */
function resolveCurrentFile() {
  let maxSeq = 0
  let found = false
  try {
    for (const name of fs.readdirSync(dir)) {
      const m = new RegExp(`^jukan-${currentDay}(?:\\.(\\d+))?\\.log$`).exec(name)
      if (!m) continue
      found = true
      const n = m[1] ? Number(m[1]) : 0
      if (n > maxSeq) maxSeq = n
    }
  } catch (_) {}
  seq = found ? maxSeq : 0
  curPath = path.join(dir, fileNameFor(currentDay, seq))
  try {
    curSize = fs.statSync(curPath).size
  } catch (_) {
    curSize = 0
  }
}

function fileNameFor(day, n) {
  return n === 0 ? `jukan-${day}.log` : `jukan-${day}.${n}.log`
}

/** 按保留天数与最多文件数清理旧日志（绝不动当前正在写的文件） */
function cleanupOld() {
  if (!initialized || !dir) return
  try {
    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const cutoff = todayStart - (cfg.retentionDays - 1) * DAY_MS
    const dayStartOf = (day) => {
      const [y, m, d] = day.split('-').map(Number)
      return new Date(y, m - 1, d).getTime()
    }
    const files = listFiles().filter((f) => {
      if (dayStartOf(f.day) < cutoff && path.join(dir, f.name) !== curPath) {
        try {
          fs.unlinkSync(path.join(dir, f.name))
        } catch (_) {}
        return false
      }
      return true
    })
    let kept = 0
    for (const f of files) {
      if (kept < cfg.maxFiles) {
        kept++
        continue
      }
      const full = path.join(dir, f.name)
      if (full === curPath) continue
      try {
        fs.unlinkSync(full)
      } catch (_) {}
    }
  } catch (_) {}
}

function flush() {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!initialized || !buffer.length) return
  const text = buffer.join('\n') + '\n'
  buffer = []
  bufferedBytes = 0
  const bytes = Buffer.byteLength(text)
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (curSize > 0 && curSize + bytes > cfg.maxFileKB * 1024) {
      seq += 1
      curPath = path.join(dir, fileNameFor(currentDay, seq))
      curSize = 0
      cleanupOld()
    }
    fs.appendFileSync(curPath, text, { mode: 0o600 })
    curSize += bytes
  } catch (_) {
    /* 写盘失败不拖垮应用 */
  }
}

function appendLine(line, now) {
  const day = dayStr(now)
  if (day !== currentDay) {
    flush()
    currentDay = day
    resolveCurrentFile()
    cleanupOld()
  }
  buffer.push(line)
  bufferedBytes += Buffer.byteLength(line) + 1
  if (bufferedBytes >= 48 * 1024) {
    flush()
    return
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null
      flush()
    }, FLUSH_MS)
    if (flushTimer.unref) flushTimer.unref()
  }
}

/* ------------------------------------------------------------ 写入 */

function log(level, category, msg, meta) {
  if (!initialized || !cfg.enabled) return
  const lv = Object.prototype.hasOwnProperty.call(LEVELS, level) ? level : 'info'
  if (LEVELS[lv] > LEVELS[cfg.level]) return
  const cat = Object.prototype.hasOwnProperty.call(CATEGORIES, category) ? category : 'app'
  if (cfg.categories[cat] === false) return
  try {
    const now = new Date()
    let text = truncate(String(msg == null ? '' : msg).replace(/\r?\n/g, ' ⏎ '), MAX_LINE_CHARS)
    if (meta !== undefined) {
      let extra = ''
      try {
        extra = ' ' + JSON.stringify(meta, (_k, v) => (v instanceof Error ? v.stack || v.message : v))
      } catch (_) {
        extra = ' [meta]'
      }
      text = truncate(text + extra, MAX_LINE_CHARS)
    }
    const line = `${localISO(now)} [${lv.toUpperCase().padEnd(5)}] [${cat}] ${text}`
    const entry = { t: now.getTime(), time: localISO(now), level: lv, category: cat, line }
    ring.push(entry)
    if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX)
    if (notifyEntry) {
      try {
        notifyEntry({ t: entry.t, level: entry.level, category: entry.category, line: entry.line })
      } catch (_) {}
    }
    appendLine(line, now)
  } catch (_) {
    /* 日志模块自身任何异常都不能影响主流程 */
  }
}

/* ------------------------------------------------------------ console 接管 */

const TAG_RULES = [
  [/^(uncaught|unhandledRejection|child-gone|render-gone|win-render-gone|win-unresponsive|.*-err)$/i, 'error'],
  [/^precache/i, 'cache'],
  [/^(download|notify|album|snapshot)/i, 'media'],
  [/^(douyin-boost|youku-keep|iqiyi)/i, 'enhance'],
  [/^(platforms|nav|view|window|switch)/i, 'nav'],
  [/^(settings|ui|log)/i, 'ui'],
  [/^(app|win-|tray|before-quit|will-quit)/i, 'app'],
]

function categoryForTag(tag, level) {
  const t = String(tag || '')
  for (const [re, cat] of TAG_RULES) {
    if (re.test(t)) return cat
  }
  if (level === 'error') return 'error'
  return 'app'
}

function captureConsole(level, args) {
  try {
    if (!initialized || !cfg.enabled || !cfg.captureConsole) return
    if (!args || !args.length) return
    const first = typeof args[0] === 'string' ? args[0] : ''
    const m = /^\[([^\]]+)\]/.exec(first)
    const tag = m ? m[1] : ''
    const cat = categoryForTag(tag, level)
    const msg = args.map(fmtArg).join(' ')
    log(level, cat, msg)
  } catch (_) {}
}

function installConsoleHook() {
  if (hooked) return
  hooked = true
  const map = { log: 'info', info: 'info', warn: 'warn', error: 'error', debug: 'debug' }
  for (const name of Object.keys(map)) {
    const orig = typeof console[name] === 'function' ? console[name].bind(console) : null
    console[name] = (...args) => {
      if (orig) {
        try {
          orig(...args)
        } catch (_) {}
      }
      captureConsole(map[name], args)
    }
  }
}

/* ------------------------------------------------------------ 生命周期 */

function init(opts = {}) {
  try {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (cleanupTimer) {
      clearInterval(cleanupTimer)
      cleanupTimer = null
    }
    buffer = []
    bufferedBytes = 0
    ring = []
    // 家目录下隐藏目录，所有平台日志统一收在这里；测试可用 logRoot 指向临时目录
    const base = opts.logRoot || path.join(os.homedir(), '.jukan')
    dir = path.join(base, 'logs')
    cfgFile = path.join(base, 'logging.json')
    version = opts.version || ''
    notifyEntry = typeof opts.onEntry === 'function' ? opts.onEntry : null
    loadConfig()
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    currentDay = dayStr(new Date())
    resolveCurrentFile()
    initialized = true
    installConsoleHook()
    cleanupOld()
    cleanupTimer = setInterval(() => {
      const now = new Date()
      if (dayStr(now) !== currentDay) {
        flush()
        currentDay = dayStr(now)
        resolveCurrentFile()
      }
      cleanupOld()
    }, 60 * 1000)
    if (cleanupTimer.unref) cleanupTimer.unref()
  } catch (_) {
    initialized = false
  }
  return initialized
}

/** 退出前调用：把缓冲全部落盘 */
function flushAll() {
  try {
    flush()
  } catch (_) {}
}

function isReady() {
  return initialized
}

/* ------------------------------------------------------------ 对外查询 / 维护 */

function getConfig() {
  return safePublicCfg()
}

function getState() {
  flush()
  const files = listFiles()
  return {
    config: safePublicCfg(),
    dir,
    files: files.map((f) => ({ name: f.name, size: f.size, mtime: f.mtime })),
    totalBytes: files.reduce((s, f) => s + f.size, 0),
    levels: LEVEL_OPTIONS,
    limits: LIMITS,
    categories: Object.entries(CATEGORIES).map(([id, v]) => ({ id, label: v.label, desc: v.desc })),
    version,
  }
}

/** 取最近的 N 行（优先从文件尾部读，保留启动以来的历史） */
function tail(n) {
  const lim = Math.max(1, Math.min(1000, Number(n) || 200))
  let target = curPath
  try {
    if (!target || !fs.existsSync(target)) {
      const files = listFiles()
      if (!files.length) return ring.slice(-lim).map((e) => e.line)
      target = path.join(dir, files[0].name)
    }
    const fd = fs.openSync(target, 'r')
    const st = fs.fstatSync(fd)
    const bytes = Math.min(st.size, 128 * 1024)
    const buf = Buffer.alloc(bytes)
    fs.readSync(fd, buf, 0, bytes, st.size - bytes)
    fs.closeSync(fd)
    let text = buf.toString('utf8')
    if (bytes < st.size) {
      const cut = text.indexOf('\n')
      if (cut >= 0) text = text.slice(cut + 1)
    }
    return text.split(/\r?\n/).filter(Boolean).slice(-lim)
  } catch (_) {
    return ring.slice(-lim).map((e) => e.line)
  }
}

/** 清空全部日志文件并重新开始 */
function clear() {
  try {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    buffer = []
    bufferedBytes = 0
    ring = []
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch (_) {}
    for (const name of names) {
      if (!FILE_RE.test(name)) continue
      try {
        fs.unlinkSync(path.join(dir, name))
      } catch (_) {}
    }
    currentDay = dayStr(new Date())
    seq = 0
    curPath = path.join(dir, fileNameFor(currentDay, 0))
    curSize = 0
    log('info', 'log', '日志已被清空')
    flush()
  } catch (_) {}
  return getState()
}

/** 合并导出全部日志到一个文本文件 */
function exportTo(dest) {
  flush()
  const files = listFiles().slice().reverse() // 旧 → 新
  const header =
    `# 聚看日志导出\n` +
    `# 时间：${localISO(new Date())}\n` +
    `# 版本：聚看 ${version || '-'}\n` +
    `# 目录：${dir}\n\n`
  fs.writeFileSync(dest, header)
  for (const f of files) {
    fs.appendFileSync(dest, `===== ${f.name} (${f.size} B) =====\n`)
    let content = ''
    try {
      content = fs.readFileSync(path.join(dir, f.name), 'utf8')
    } catch (_) {}
    fs.appendFileSync(dest, content.endsWith('\n') || !content ? content : content + '\n')
    fs.appendFileSync(dest, '\n')
  }
  let bytes = 0
  try {
    bytes = fs.statSync(dest).size
  } catch (_) {}
  return { files: files.length, bytes }
}

/** 诊断摘要（复制到剪贴板 / 反馈问题用） */
function diagnostics(extra) {
  flush()
  const files = listFiles()
  const total = files.reduce((s, f) => s + f.size, 0)
  const lines = [
    '聚看诊断信息',
    `时间：${localISO(new Date())}`,
    `版本：聚看 ${version || '-'}`,
    `运行时：Electron ${process.versions.electron || '-'} / Chromium ${process.versions.chrome || '-'} / Node ${process.versions.node}`,
    `系统：${process.platform} ${process.arch}`,
    `日志目录：${dir}`,
    `日志配置：${JSON.stringify(safePublicCfg())}`,
    `日志文件：${files.length} 个，共 ${fmtBytes(total)}`,
  ]
  if (extra !== undefined) {
    try {
      lines.push(`运行状态：${JSON.stringify(extra)}`)
    } catch (_) {}
  }
  lines.push('', '--- 最近日志 ---', ...tail(60))
  return lines.join('\n')
}

module.exports = {
  init,
  log,
  info: (category, msg, meta) => log('info', category, msg, meta),
  warn: (category, msg, meta) => log('warn', category, msg, meta),
  error: (category, msg, meta) => log('error', category, msg, meta),
  debug: (category, msg, meta) => log('debug', category, msg, meta),
  isReady,
  flushAll,
  updateConfig,
  getConfig,
  getState,
  tail,
  clear,
  exportTo,
  diagnostics,
  dirPath: () => dir,
  configPath: () => cfgFile,
  LEVELS,
  CATEGORIES,
  LIMITS,
  DEFAULTS,
}
