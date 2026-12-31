/**
 * 用户脚本（类油猴）管理器：安装 / 启停 / 删除 / 检查与自动更新 + GM_* 桥接。
 * 存储：~/.jukan/userscripts.json（源码、元数据与 GM 键值）；写入走 tmp+rename。
 * 注入：平台视图/视频窗的 media-agent preload 在 document-start 同步调用 ipcMain 'userscript:match'，
 *       主进程返回匹配脚本的包装代码（含随机 token），preload 在独立隔离世界执行；
 *       GM_* 经 DOM CustomEvent + IPC 回到主进程，页面主世界拿不到 Node / hub。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { ipcMain, dialog, session } from 'electron'
import { dataFile } from '../kernel/paths.mjs'
import { buildWrapper } from './runtime.mjs'
import { logger } from '../kernel/logger.mjs'
import { settings } from '../kernel/settings.mjs'
import { bus } from '../kernel/bus.mjs'
import { TOPICS } from '../../shared/topics.mjs'
import { parseUserScript, matchUserScript, compareVersions, hostOf } from '../../shared/userscript-meta.mjs'

const SCHEMA = 1
const MAX_CODE = 1200 * 1024
const MAX_VALUE = 64 * 1024
const AUTO_FIRST_MS = 20 * 1000
const AUTO_EVERY_MS = 6 * 3600 * 1000
const fail = (msg, code = 'EINVAL') => Object.assign(new Error(msg), { code })

/* ------------------------------------------------------------------ *
 * 持久化与工具
 * ------------------------------------------------------------------ */
const strings = (arr) => (Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x) : [])

function normScript(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.code !== 'string') return null
  const meta = parseUserScript(raw.code)
  if (!meta) return null
  return {
    id: raw.id.slice(0, 40),
    name: meta.name,
    namespace: meta.namespace,
    version: meta.version || '0',
    description: meta.description,
    match: meta.match,
    include: meta.include,
    exclude: meta.exclude,
    runAt: meta.runAt,
    grant: meta.grant,
    code: raw.code,
    installUrl: typeof raw.installUrl === 'string' ? raw.installUrl.slice(0, 2048) : '',
    updateUrl: typeof raw.updateUrl === 'string' && /^https?:\/\//i.test(raw.updateUrl) ? raw.updateUrl.slice(0, 2048) : '',
    enabled: raw.enabled !== false,
    installedAt: Number(raw.installedAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    lastCheckedAt: Number(raw.lastCheckedAt) || 0,
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 200) : '',
  }
}

export function createUserscripts({ getMainWindow } = {}) {
  const file = dataFile('userscripts.json')
  let scripts = []
  let values = {}
  let loaded = false
  let saveTimer = null
  let checking = null
  let autoTimer = null
  const tokens = new Map()
  const xhrControllers = new Map()

  function load() {
    loaded = true
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      if (e && e.code !== 'ENOENT') {
        try {
          fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`)
        } catch (_) {}
      }
      return
    }
    if (!raw || typeof raw !== 'object') return
    if (Array.isArray(raw.scripts)) scripts = raw.scripts.map(normScript).filter(Boolean)
    if (raw.values && typeof raw.values === 'object' && !Array.isArray(raw.values)) {
      const ids = new Set(scripts.map((s) => s.id))
      for (const [id, bag] of Object.entries(raw.values)) if (ids.has(id) && bag && typeof bag === 'object') values[id] = bag
    }
    if (scripts.length) logger.info('userscript', `已加载 ${scripts.length} 个用户脚本（启用 ${scripts.filter((s) => s.enabled).length} 个）`)
  }

  function save() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (!loaded) return
    try {
      const tmp = `${file}.tmp-${process.pid}`
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: SCHEMA, scripts, values }), 'utf8')
      fs.renameSync(tmp, file)
    } catch (e) {
      logger.warn('userscript', `保存用户脚本失败: ${(e && e.message) || e}`)
    }
  }
  function saveValuesSoon() {
    if (saveTimer) return
    saveTimer = setTimeout(save, 250)
    if (saveTimer.unref) saveTimer.unref()
  }

  const find = (id) => scripts.find((s) => s.id === id)
  const publicOf = (s) => ({
    id: s.id,
    name: s.name,
    version: s.version,
    description: s.description,
    enabled: s.enabled,
    site: hostOf(s.installUrl) || hostOf(s.updateUrl),
    matches: s.match.length + s.include.length,
    canUpdate: !!s.updateUrl,
    installedAt: s.installedAt,
    updatedAt: s.updatedAt,
    lastCheckedAt: s.lastCheckedAt,
    lastError: s.lastError,
  })

  function resolveUpdateUrl(meta, installUrl) {
    const cand = meta.updateUrl || meta.downloadUrl || installUrl || ''
    return /^https?:\/\//i.test(cand) ? cand.slice(0, 2048) : ''
  }
  function recordOf(id, meta, code, base) {
    const now = Date.now()
    return {
      id,
      name: meta.name,
      namespace: meta.namespace,
      version: meta.version || '0',
      description: meta.description,
      match: meta.match,
      include: meta.include,
      exclude: meta.exclude,
      runAt: meta.runAt,
      grant: meta.grant,
      code,
      installUrl: base.installUrl || '',
      updateUrl: resolveUpdateUrl(meta, base.installUrl),
      enabled: base.enabled !== false,
      installedAt: base.installedAt || now,
      updatedAt: now,
      lastCheckedAt: base.lastCheckedAt || 0,
      lastError: '',
    }
  }
  const scriptIdOf = (meta) => crypto.createHash('sha1').update(`${meta.namespace}\n${meta.name}`).digest('hex').slice(0, 10)

  async function fetchText(url, ses) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 2048) throw fail('只支持 http(s) 脚本地址')
    const res = await (ses || session.defaultSession).fetch(url, {
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
      redirect: 'follow',
    })
    if (!res.ok) throw fail(`下载脚本失败：HTTP ${res.status}`)
    const text = await res.text()
    if (text.length > MAX_CODE) throw fail('脚本文件过大（上限约 1.2MB）')
    return text
  }

  function validateSource(code) {
    if (typeof code !== 'string' || !code.trim()) throw fail('脚本内容为空')
    if (code.length > MAX_CODE) throw fail('脚本文件过大（上限约 1.2MB）')
    const meta = parseUserScript(code)
    if (!meta) throw fail('不是有效的用户脚本：缺少 ==UserScript== 元数据头与 @name')
    if (!meta.match.length && !meta.include.length) throw fail('脚本缺少 @match 或 @include，不会在任何页面运行')
    try {
      new Function(code)
    } catch (e) {
      throw fail(`脚本语法错误: ${(e && e.message) || e}`)
    }
    return meta
  }

  async function install({ url, source } = {}) {
    const code = (typeof source === 'string' && source.trim() ? source : await fetchText(url)).replace(/^\uFEFF/, '')
    const meta = validateSource(code)
    const id = scriptIdOf(meta)
    const idx = scripts.findIndex((s) => s.id === id)
    const old = idx >= 0 ? scripts[idx] : null
    const rec = recordOf(id, meta, code, {
      installUrl: (typeof url === 'string' && url) || (old && old.installUrl) || '',
      enabled: old ? old.enabled : true,
      installedAt: old ? old.installedAt : 0,
      lastCheckedAt: old ? old.lastCheckedAt : 0,
    })
    if (idx >= 0) scripts[idx] = rec
    else scripts.push(rec)
    save()
    logger.info('userscript', `${old ? '更新' : '安装'}用户脚本: ${rec.name} v${rec.version}（${rec.match.length + rec.include.length} 条匹配规则）`)
    return { ...publicOf(rec), updated: !!old }
  }

  function remove(id) {
    const idx = scripts.findIndex((s) => s.id === id)
    if (idx < 0) throw fail('脚本不存在', 'ENOTARGET')
    const [rec] = scripts.splice(idx, 1)
    delete values[id]
    save()
    logger.info('userscript', `已删除用户脚本: ${rec.name}`)
    return { id, removed: true }
  }

  function toggle(id, enabled) {
    const rec = find(id)
    if (!rec) throw fail('脚本不存在', 'ENOTARGET')
    rec.enabled = !!enabled
    save()
    logger.info('userscript', `${rec.enabled ? '启用' : '停用'}用户脚本: ${rec.name}`)
    return publicOf(rec)
  }

  function list() {
    return {
      enabled: !!settings.get('userscripts'),
      autoUpdate: !!settings.get('userscriptAutoUpdate'),
      scripts: scripts.map(publicOf),
    }
  }

  async function importFile() {
    const opts = {
      title: '选择用户脚本（.user.js）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '用户脚本', extensions: ['js'] }],
    }
    const win = getMainWindow && getMainWindow()
    const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const added = []
    const errors = []
    if (!r || r.canceled || !Array.isArray(r.filePaths)) return { canceled: true, added, errors }
    for (const fp of r.filePaths.slice(0, 20)) {
      try {
        const code = fs.readFileSync(fp, 'utf8')
        const meta = validateSource(code.replace(/^\uFEFF/, ''))
        const out = await install({ source: code })
        added.push({ name: out.name, version: out.version, updated: out.updated })
      } catch (e) {
        errors.push({ file: fp.split(/[\\/]/).pop(), error: String((e && e.message) || e) })
      }
    }
    return { canceled: false, added, errors }
  }

  function checkUpdates({ auto = false } = {}) {
    if (checking) return checking
    checking = (async () => {
      const targets = scripts.filter((s) => s.updateUrl).map((s) => s.id)
      const updated = []
      const failed = []
      for (const id of targets) {
        const cur = find(id)
        if (!cur) continue
        try {
          const text = (await fetchText(cur.updateUrl)).replace(/^\uFEFF/, '')
          const meta = validateSource(text)
          const at = find(id)
          if (!at) continue
          at.lastCheckedAt = Date.now()
          at.lastError = ''
          if (compareVersions(meta.version || '0', at.version || '0') > 0) {
            const rec = recordOf(at.id, meta, text, {
              installUrl: at.installUrl,
              enabled: at.enabled,
              installedAt: at.installedAt,
              lastCheckedAt: Date.now(),
            })
            scripts[scripts.findIndex((x) => x.id === at.id)] = rec
            updated.push({ id: rec.id, name: rec.name, version: rec.version, from: at.version })
            logger.info('userscript', `脚本已更新: ${rec.name} ${at.version} → ${rec.version}`)
          }
        } catch (e) {
          const at = find(id)
          const msg = String((e && e.message) || e).slice(0, 200)
          if (at) {
            at.lastCheckedAt = Date.now()
            at.lastError = msg
            failed.push({ id: at.id, name: at.name, error: msg })
          }
        }
      }
      save()
      if (updated.length) {
        bus.emit(TOPICS.TOAST, { text: `已更新 ${updated.length} 个用户脚本：${updated.map((u) => u.name).join('、')}`, kind: 'ok' })
      }
      logger.info('userscript', `检查更新：检查 ${targets.length} 个，更新 ${updated.length} 个${failed.length ? `，失败 ${failed.length} 个` : ''}${auto ? '（自动）' : ''}`)
      return { checked: targets.length, updated, failed }
    })().finally(() => {
      checking = null
    })
    return checking
  }

  function startAutoCheck() {
    if (autoTimer || process.env.JUKAN_USERSCRIPTS_AUTOCHECK === '0') return
    const run = () => {
      if (!settings.get('userscripts') || !settings.get('userscriptAutoUpdate')) return
      if (!scripts.some((s) => s.updateUrl)) return
      checkUpdates({ auto: true }).catch((e) => logger.warn('userscript', `自动检查更新失败: ${(e && e.message) || e}`))
    }
    autoTimer = setTimeout(() => {
      run()
      autoTimer = setInterval(run, AUTO_EVERY_MS)
      if (autoTimer.unref) autoTimer.unref()
    }, AUTO_FIRST_MS)
    if (autoTimer.unref) autoTimer.unref()
  }

  /* ---------------- 注入与 GM 桥接 ---------------- */
  function tokenOf(wc) {
    let t = tokens.get(wc.id)
    if (!t) {
      t = crypto.randomBytes(12).toString('hex')
      tokens.set(wc.id, t)
      try {
        wc.once('destroyed', () => tokens.delete(wc.id))
      } catch (_) {}
    }
    return t
  }

  function payloadFor(wc, href) {
    if (!settings.get('userscripts')) return { token: '', scripts: [] }
    if (typeof href !== 'string' || !/^https?:\/\//i.test(href)) return { token: '', scripts: [] }
    const hits = scripts.filter((s) => s.enabled && matchUserScript(s, href))
    if (!hits.length) return { token: '', scripts: [] }
    const token = tokenOf(wc)
    logger.info('userscript', `注入 ${hits.length} 个脚本 → ${href.slice(0, 140)}: ${hits.map((s) => s.name).join('、')}`)
    return { token, scripts: hits.map((s) => ({ code: buildWrapper(s, token, values[s.id] || {}) })) }
  }

  function reply(wc, payload) {
    try {
      if (!wc.isDestroyed()) wc.send('userscript:gm-res', payload)
    } catch (_) {}
  }

  function handleXhr(wc, msg) {
    const reqId = String(msg.reqId || '').slice(0, 80)
    const req = msg.req && typeof msg.req === 'object' ? msg.req : {}
    const url = String(req.url || '')
    if (!/^https?:\/\//i.test(url) || url.length > 4096) return reply(wc, { reqId, ok: false, error: '仅允许 http(s) 请求' })
    const method = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'].includes(String(req.method || 'GET').toUpperCase())
      ? String(req.method || 'GET').toUpperCase()
      : 'GET'
    const headers = {}
    if (req.headers && typeof req.headers === 'object') {
      for (const [k, v] of Object.entries(req.headers)) {
        if (!/^[\w-]{1,64}$/.test(k) || /^(cookie|host|content-length|origin|referer)$/i.test(k)) continue
        if (typeof v === 'string' || typeof v === 'number') headers[k] = String(v).slice(0, 500)
        if (Object.keys(headers).length >= 30) break
      }
    }
    const body = req.data === null || req.data === undefined ? undefined : String(req.data).slice(0, 1024 * 1024)
    const timeout = Math.min(Math.max(Number(req.timeout) || 30000, 1000), 60000)
    const ctrl = new AbortController()
    const key = `${wc.id}:${reqId}`
    xhrControllers.set(key, ctrl)
    const timer = setTimeout(() => {
      try {
        ctrl.abort()
      } catch (_) {}
    }, timeout)
    Promise.resolve()
      .then(() =>
        (wc.session || session.defaultSession).fetch(url, {
          method,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          redirect: 'follow',
          signal: ctrl.signal,
        })
      )
      .then(async (res) => {
        const text = method === 'HEAD' ? '' : await res.text()
        if (text.length > 3 * 1024 * 1024) return reply(wc, { reqId, ok: false, error: '响应过大（>3MB）' })
        const hs = []
        res.headers.forEach((v, k) => hs.push(`${k}: ${v}`))
        reply(wc, { reqId, ok: true, status: res.status, statusText: res.statusText, responseText: text, responseHeaders: hs.join('\r\n'), finalUrl: res.url })
      })
      .catch((e) => reply(wc, { reqId, ok: false, error: String((e && e.message) || e).slice(0, 200) }))
      .finally(() => {
        clearTimeout(timer)
        xhrControllers.delete(key)
      })
  }

  function handleGm(wc, msg) {
    if (!msg || typeof msg !== 'object') return
    const token = tokens.get(wc.id)
    if (!token || msg.token !== token) return // 页面主世界伪造的 DOM 事件：没有 token 一律忽略
    const rec = find(msg.scriptId)
    if (!rec) return
    if (msg.op === 'set') {
      const key = String(msg.key || '').slice(0, 200)
      if (!key) return
      let json
      try {
        json = JSON.stringify(msg.value === undefined ? null : msg.value)
      } catch (_) {
        return
      }
      if (!json || json.length > MAX_VALUE) return
      const bag = values[rec.id] || (values[rec.id] = {})
      bag[key] = JSON.parse(json)
      saveValuesSoon()
    } else if (msg.op === 'delete') {
      const bag = values[rec.id]
      if (bag) {
        delete bag[String(msg.key || '').slice(0, 200)]
        saveValuesSoon()
      }
    } else if (msg.op === 'log') {
      const line = String(msg.msg || '').slice(0, 500)
      if (msg.level === 'error') logger.warn('userscript', `${rec.name}: ${line}`)
      else logger.debug('userscript', `${rec.name}: ${line}`)
    } else if (msg.op === 'xhr') handleXhr(wc, msg)
    else if (msg.op === 'xhr-abort') {
      const c = xhrControllers.get(`${wc.id}:${String(msg.reqId || '').slice(0, 80)}`)
      if (c) {
        try {
          c.abort()
        } catch (_) {}
        xhrControllers.delete(`${wc.id}:${String(msg.reqId || '').slice(0, 80)}`)
      }
    }
  }

  function registerRoutes(router) {
    router.register('userscripts:list', () => list())
    router.register('userscripts:install', ({ payload }) => install(payload))
    router.register('userscripts:remove', ({ payload }) => remove(payload.id))
    router.register('userscripts:toggle', ({ payload }) => toggle(payload.id, payload.enabled))
    router.register('userscripts:checkUpdates', () => checkUpdates())
    router.register('userscripts:importFile', () => importFile())
  }

  ipcMain.on('userscript:match', (event, href) => {
    let out
    try {
      out = payloadFor(event.sender, href)
    } catch (e) {
      logger.warn('userscript', `匹配脚本失败: ${(e && e.message) || e}`)
      out = { token: '', scripts: [] }
    }
    event.returnValue = out
  })
  ipcMain.on('userscript:gm', (event, msg) => {
    try {
      handleGm(event.sender, msg)
    } catch (e) {
      logger.warn('userscript', `GM 桥接失败: ${(e && e.message) || e}`)
    }
  })

  load()
  startAutoCheck()
  return { list, install, remove, toggle, checkUpdates, importFile, registerRoutes, payloadFor, save }
}
