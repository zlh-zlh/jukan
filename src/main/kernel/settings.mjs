import fs from 'node:fs'
import { SETTINGS_SCHEMA, SCHEMA_BY_KEY, SETTINGS_GROUPS } from '../../shared/settings-schema.mjs'
import { dataFile, ensureHome } from './paths.mjs'
import { bus } from './bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { logger } from './logger.mjs'

const FILE_VERSION = 2
let file = ''
let values = {}
let platformIds = []
let loaded = false

function defaults() {
  const out = {}
  for (const item of SETTINGS_SCHEMA) out[item.key] = item.default
  return out
}

function validValue(item, v) {
  switch (item.type) {
    case 'bool':
      return typeof v === 'boolean' ? { ok: true, value: v } : { ok: false }
    case 'enum':
      return item.values.includes(v) ? { ok: true, value: v } : { ok: false }
    case 'path':
      return typeof v === 'string' && v.length <= 1024 ? { ok: true, value: v } : { ok: false }
    case 'startPlatform':
      return v === 'last' || platformIds.includes(v) ? { ok: true, value: v } : { ok: false }
    case 'platform':
      return v === '' || platformIds.includes(v) ? { ok: true, value: v } : { ok: false }
    default:
      return { ok: false }
  }
}

export function sanitize(raw, ids = platformIds) {
  const out = defaults()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const item of SETTINGS_SCHEMA) {
    if (!(item.key in raw)) continue
    const prev = platformIds
    platformIds = ids
    const r = validValue(item, raw[item.key])
    platformIds = prev
    if (r.ok) out[item.key] = r.value
  }
  return out
}

function writeFile() {
  ensureHome()
  const payload = { schemaVersion: FILE_VERSION, values }
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
}

export const settings = {
  init({ platformIds: ids = [] } = {}) {
    platformIds = ids
    file = dataFile('settings.json')
    let raw = null
    let legacy = false
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (_) {
      raw = null
    }
    if (raw && typeof raw === 'object') {
      if (raw.schemaVersion === FILE_VERSION && raw.values && typeof raw.values === 'object') {
        values = sanitize(raw.values)
      } else {
        legacy = true
        values = sanitize(raw)
        try {
          const bak = `${file}.bak-1.8`
          if (!fs.existsSync(bak)) fs.copyFileSync(file, bak)
        } catch (_) {}
        writeFile()
        logger.info('settings', '已从 1.8 扁平 settings.json 迁移为 v2 结构')
      }
    } else {
      values = defaults()
    }
    loaded = true
    return { legacy }
  },
  schema() {
    return { items: SETTINGS_SCHEMA, groups: SETTINGS_GROUPS }
  },
  all() {
    return { ...values }
  },
  get(key) {
    return values[key]
  },
  update(patch) {
    if (!loaded) throw new Error('settings 未初始化')
    if (!patch || typeof patch !== 'object') {
      const e = new Error('patch 必须是对象')
      e.code = 'EINVAL'
      throw e
    }
    const changed = []
    const needsRestart = []
    const next = { ...values }
    for (const [key, v] of Object.entries(patch)) {
      const item = SCHEMA_BY_KEY[key]
      if (!item) {
        const e = new Error(`未知设置项: ${key}`)
        e.code = 'EINVAL'
        throw e
      }
      const r = validValue(item, v)
      if (!r.ok) {
        const e = new Error(`设置项 ${key} 的值不合法`)
        e.code = 'EINVAL'
        throw e
      }
      if (next[key] === r.value) continue
      next[key] = r.value
      changed.push(key)
      if (item.restart) needsRestart.push(key)
    }
    if (changed.length) {
      values = next
      writeFile()
      bus.emit(TOPICS.SETTINGS_CHANGED, { changed, needsRestart })
    }
    return { changed, needsRestart }
  },
  setInternal(key, value) {
    if (!(key in SCHEMA_BY_KEY)) return
    if (values[key] === value) return
    values[key] = value
    writeFile()
  },
  reset() {
    const prev = values
    values = defaults()
    const changed = Object.keys(values).filter((k) => prev[k] !== values[k])
    const needsRestart = changed.filter((k) => SCHEMA_BY_KEY[k] && SCHEMA_BY_KEY[k].restart)
    writeFile()
    bus.emit(TOPICS.SETTINGS_CHANGED, { changed, needsRestart })
    return { changed, needsRestart }
  },
}
