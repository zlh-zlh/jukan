import fs from 'node:fs'
import path from 'node:path'
import { logsDir, ensureHome } from './paths.mjs'

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }
const RING_MAX = 400
const ring = []
let minLevel = LEVELS.debug
let currentDay = ''
let file = ''

function dayOf(d) {
  return d.toISOString().slice(0, 10)
}
function fileOf(day) {
  return path.join(logsDir(), `jukan-${day}.log`)
}
function lineOf(entry) {
  return `${entry.t} ${entry.level.toUpperCase()} [${entry.cat}] ${entry.msg}${entry.meta ? ' ' + JSON.stringify(entry.meta) : ''}`
}
function push(level, cat, msg, meta) {
  const entry = { t: new Date().toISOString(), level, cat, msg: String(msg), meta: meta === undefined ? undefined : safeMeta(meta) }
  ring.push(entry)
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX)
  if (LEVELS[level] < minLevel) return
  const line = lineOf(entry) + '\n'
  try {
    const day = dayOf(new Date())
    if (!file || day !== currentDay) {
      ensureHome()
      fs.mkdirSync(logsDir(), { recursive: true })
      currentDay = day
      file = fileOf(day)
    }
    fs.appendFileSync(file, line)
  } catch (_) {}
  if (level === 'error' || level === 'warn') process.stderr.write(line)
}

function safeMeta(meta) {
  if (meta && typeof meta === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(meta)) {
      if (/cookie|token|session|pass|secret/i.test(k)) continue
      out[k] = typeof v === 'string' ? v.slice(0, 300) : v
    }
    return out
  }
  return meta
}

export const logger = {
  debug: (cat, msg, meta) => push('debug', cat, msg, meta),
  info: (cat, msg, meta) => push('info', cat, msg, meta),
  warn: (cat, msg, meta) => push('warn', cat, msg, meta),
  error: (cat, msg, meta) => push('error', cat, msg, meta),
  setLevel(name) {
    if (LEVELS[name]) minLevel = LEVELS[name]
  },
  tail(n = 30) {
    return ring.slice(-Math.max(1, n)).map(lineOf)
  },
  /** 读取当天日志文件尾部（最多 1000 行 / 512KB），供设置面板「运行日志」查看。 */
  tailLines(n = 200) {
    const max = Math.min(1000, Math.max(1, Math.floor(Number(n)) || 200))
    try {
      const f = file || fileOf(dayOf(new Date()))
      const st = fs.statSync(f)
      const size = Math.min(st.size, 512 * 1024)
      if (size <= 0) return []
      const fd = fs.openSync(f, 'r')
      const buf = Buffer.alloc(size)
      try {
        fs.readSync(fd, buf, 0, size, st.size - size)
      } finally {
        fs.closeSync(fd)
      }
      const lines = buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim())
      return lines.slice(-max)
    } catch (_) {
      return ring.slice(-max).map(lineOf)
    }
  },
  file() {
    return file
  },
  filePath() {
    return file || fileOf(dayOf(new Date()))
  },
  dir() {
    return logsDir()
  },
}
