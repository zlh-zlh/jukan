import fs from 'node:fs'
import path from 'node:path'

/**
 * JSON 原子仓储：{ schemaVersion: 2, ...data }；写入走 tmp+rename；
 * 读到旧版（schemaVersion !== 2）时先备份 *.bak-1.8 再按 migrate 升级写回。
 */
export function createStore(file, { create, migrate, schemaVersion = 2 } = {}) {
  let cache = null

  function backupLegacy() {
    const bak = `${file}.bak-1.8`
    try {
      if (fs.existsSync(file) && !fs.existsSync(bak)) fs.copyFileSync(file, bak)
    } catch (_) {}
  }

  function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  }

  function read() {
    if (cache) return cache
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      if (e && e.code !== 'ENOENT') {
        try {
          fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`)
        } catch (_) {}
      }
      cache = create()
      return cache
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      cache = create()
      return cache
    }
    if (raw.schemaVersion !== schemaVersion) {
      backupLegacy()
      let next
      try {
        next = migrate ? migrate(raw) : { ...create(), ...raw, schemaVersion }
      } catch (_) {
        next = create()
      }
      next.schemaVersion = schemaVersion
      cache = next
      try {
        write(next)
      } catch (_) {}
      return cache
    }
    cache = raw
    return cache
  }

  function save() {
    if (!cache) return
    cache.schemaVersion = schemaVersion
    write(cache)
  }

  return {
    file,
    read,
    save,
    replace(next) {
      cache = { ...next, schemaVersion }
      save()
    },
    update(mutator) {
      const data = read()
      const out = mutator(data)
      save()
      return out
    },
  }
}
