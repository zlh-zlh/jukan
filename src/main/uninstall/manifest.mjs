/**
 * 安装清单（纯 Node，不依赖 Electron）：安装/运行时把安装目录、缓存目录、用户数据目录与注册表项
 * 登记到数据目录下的 install-manifest.json，卸载时按类别回放：
 *   cache   —— 缓存与日志，卸载时总是清理；
 *   user    —— 设置、观看记录、登录状态等用户数据，只有「同时删除用户数据」才清理；
 *   program —— 安装目录，由 NSIS 卸载器负责删除（清理程序不删自己正在运行的 exe）。
 * 安全边界：文件只允许删白名单根目录（聚看数据目录 / Electron userData）内的路径，
 * 注册表只认聚看自己的协议键与自启键；清单被改坏也不会误删系统目录。
 */
import fs from 'node:fs'
import path from 'node:path'

export const MANIFEST_NAME = 'install-manifest.json'
export const MANIFEST_SCHEMA = 1
const CACHE_SUBDIRS = ['Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'GrShaderCache', 'Crashpad', 'blob_storage']
const PROTOCOL_KEY = 'Software\\Classes\\jukan'
const RUN_KEY = 'software\\microsoft\\windows\\currentversion\\run'

export function manifestPath(homeDir) {
  return path.join(homeDir, MANIFEST_NAME)
}

export function cacheSubdirs(userDataDir) {
  return CACHE_SUBDIRS.map((n) => path.join(userDataDir, n))
}

export function isAllowedRegistryEntry(e) {
  if (!e || typeof e !== 'object') return false
  if (!/^(HKCU|HKLM)$/i.test(String(e.hive || ''))) return false
  const key = String(e.key || '')
  if (typeof e.name === 'string' && e.name && key.toLowerCase() === RUN_KEY) return true
  return /^software\\classes\\jukan(\\|$)/i.test(key)
}

function cleanEntries(list) {
  const out = []
  const seen = new Set()
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object') continue
    const kind = ['program', 'cache', 'user'].includes(e.kind) ? e.kind : ''
    const p = typeof e.path === 'string' ? e.path.trim() : ''
    if (!kind || !p) continue
    const k = kind + '|' + p.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ kind, path: p })
  }
  return out
}

function cleanRegistry(list) {
  const out = []
  const seen = new Set()
  for (const e of Array.isArray(list) ? list : []) {
    if (!isAllowedRegistryEntry(e)) continue
    const hive = String(e.hive).toUpperCase()
    const key = String(e.key)
    const name = typeof e.name === 'string' ? e.name.slice(0, 120) : ''
    const k = hive + '|' + key.toLowerCase() + '|' + name.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ hive, key, name })
  }
  return out
}

export function loadManifest(homeDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath(homeDir), 'utf8'))
    if (!raw || typeof raw !== 'object' || raw.schema !== MANIFEST_SCHEMA || !Array.isArray(raw.entries)) return null
    return {
      schema: MANIFEST_SCHEMA,
      app: 'jukan',
      version: String(raw.version || ''),
      createdAt: String(raw.createdAt || ''),
      updatedAt: String(raw.updatedAt || ''),
      install: raw.install && typeof raw.install === 'object'
        ? { dir: String(raw.install.dir || ''), exe: String(raw.install.exe || ''), packaged: !!raw.install.packaged }
        : { dir: '', exe: '', packaged: false },
      entries: cleanEntries(raw.entries),
      registry: cleanRegistry(raw.registry),
    }
  } catch (_) {
    return null
  }
}

function addEntry(man, kind, p) {
  if (!p) return
  const path_ = String(p)
  if (man.entries.some((e) => e.kind === kind && e.path.toLowerCase() === path_.toLowerCase())) return
  man.entries.push({ kind, path: path_ })
}

function addRegistry(man, entry) {
  if (!isAllowedRegistryEntry(entry)) return
  const hive = String(entry.hive).toUpperCase()
  const key = String(entry.key)
  const name = typeof entry.name === 'string' ? entry.name : ''
  if (man.registry.some((e) => e.hive === hive && e.key.toLowerCase() === key.toLowerCase() && e.name === name)) return
  man.registry.push({ hive, key, name })
}

/** 启动时调用：登记当前版本实际使用的路径与注册表项（保留 createdAt 与已有条目）。 */
export function ensureManifest({
  homeDir,
  version,
  now = new Date(),
  packaged = false,
  installDir = '',
  exePath = '',
  userDataDir = '',
  dataDir = '',
  logsDir = '',
  cacheDir = '',
  recordProtocol = false,
} = {}) {
  const at = now.toISOString()
  const prev = loadManifest(homeDir)
  const man = prev || { schema: MANIFEST_SCHEMA, app: 'jukan', version: '', createdAt: at, updatedAt: at, install: { dir: '', exe: '', packaged: false }, entries: [], registry: [] }
  man.version = String(version || '')
  man.updatedAt = at
  if (packaged) {
    man.install = { dir: String(installDir || ''), exe: String(exePath || ''), packaged: true }
    addEntry(man, 'program', installDir)
  }
  if (dataDir) addEntry(man, 'user', dataDir)
  if (logsDir) addEntry(man, 'cache', logsDir)
  if (cacheDir) addEntry(man, 'cache', cacheDir)
  if (userDataDir) {
    addEntry(man, 'user', userDataDir)
    for (const p of cacheSubdirs(userDataDir)) addEntry(man, 'cache', p)
  }
  if (recordProtocol) addRegistry(man, { hive: 'HKCU', key: PROTOCOL_KEY, name: '' })
  man.entries = cleanEntries(man.entries)
  man.registry = cleanRegistry(man.registry)
  fs.mkdirSync(homeDir, { recursive: true })
  const file = manifestPath(homeDir)
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(man, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
  return man
}

/** 清单缺失时的兜底条目（与 ensureManifest 登记的分类一致，只是不含安装目录）。 */
export function fallbackEntries({ dataDir, logsDir = '', cacheDir = '', userDataDir = '' } = {}) {
  const list = []
  if (logsDir) list.push({ kind: 'cache', path: logsDir })
  if (cacheDir) list.push({ kind: 'cache', path: cacheDir })
  if (userDataDir) for (const p of cacheSubdirs(userDataDir)) list.push({ kind: 'cache', path: p })
  if (dataDir) list.push({ kind: 'user', path: dataDir })
  if (userDataDir) list.push({ kind: 'user', path: userDataDir })
  return list
}

/**
 * 生成清理计划：cache 总是删；user 仅 purgeUser 时删；program 一律跳过（交给 NSIS 卸载器）；
 * 白名单根目录之外的一律跳过；深层路径排在浅层前面（先删子目录再删父目录）。
 */
export function planCleanup(manifest, { purgeUser = false, roots = [] } = {}) {
  const norm = (x) => {
    const a = path.resolve(String(x || ''))
    return process.platform === 'win32' ? a.toLowerCase() : a
  }
  const allow = roots.map(norm).filter((r) => r && path.parse(r).root !== r)
  const inRoots = (p) => {
    const a = norm(p)
    if (!a || path.parse(a).root === a) return false
    return allow.some((r) => a === r || a.startsWith(r + path.sep))
  }
  const remove = []
  const skipped = []
  for (const e of cleanEntries(manifest && manifest.entries)) {
    if (e.kind === 'program') {
      skipped.push({ ...e, reason: 'program' })
      continue
    }
    if (e.kind === 'user' && !purgeUser) {
      skipped.push({ ...e, reason: 'user-kept' })
      continue
    }
    if (!inRoots(e.path)) {
      skipped.push({ ...e, reason: 'outside-roots' })
      continue
    }
    remove.push(e)
  }
  remove.sort((a, b) => norm(b.path).length - norm(a.path).length)
  const registry = cleanRegistry(manifest && manifest.registry)
  return { remove, skipped, registry }
}

/** 按计划逐项删除文件/目录：不存在的跳过，失败记录不抛出（卸载要能继续）。 */
export function applyFileCleanup(plan, { rm = fs.rmSync } = {}) {
  const removed = []
  const failed = []
  for (const e of (plan && plan.remove) || []) {
    try {
      if (!fs.existsSync(e.path)) continue
      rm(e.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      removed.push(e.path)
    } catch (err) {
      failed.push({ path: e.path, error: String((err && err.message) || err).slice(0, 160) })
    }
  }
  return { removed, failed }
}
