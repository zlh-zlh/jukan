/**
 * 素材预缓存（公共增强，五个平台共用，不改各平台原有页面/播放逻辑）
 *
 * 用户诉求（2026-12-19）：
 *   彻底退出后再启动聚看，页面上的封面/缩略图会先空白一阵。
 *   把「上次打开过的素材（图片）」存在聚看内部，下次启动时先拿本地缓存顶上；
 *   每次关闭软件后清理掉上一轮的预缓存，只留下这一次新采集的素材作为下次的预缓存。
 *
 * 目录轮转（userData/asset-cache/）：
 *   preload/   上一次运行采集的素材，本次启动用它做预缓存（只读）
 *   session/   本次运行正在采集的素材，边加载边落盘（manifest 实时写，强杀也不丢）
 *
 *   启动 rotate()：删掉旧 preload → 把上次的 session 提升为 preload → 新建空 session。
 *   也就是「每次关闭后丢掉前一次的，留下最后一次的」。正常退出/托盘退出/强杀一视同仁。
 *
 * 采集（Electron 24 没有 webRequest.filterResponseData，所以走页面侧收集）：
 *    - 视图/独立窗口挂一个只读 preload（src/asset-collect-preload.js），观察页面里
 *      已成功显示且尺寸 ≥48px 的 <img>（含被预缓存替换后保留下来的 data-jukan-orig），
 *      把新出现的图片 URL 通过 IPC 报给主进程；
 *    - 主进程用该平台自己的 session.fetch（沿用页面 cookie，不额外折腾 Referer/防盗链）
 *      取回图片，写入 session/<平台>/<hash>.<ext> 并更新 manifest。每平台并发 2，
 *      不抢页面首屏带宽；取不到时从 preload/ 里同一张素材复制续档（离线也不断档）。
 *
 * 使用：页面 dom-ready 时注入一段脚本，扫描 <img>（并监听后续动态插入/换 src）：
 *   若地址命中 preload 的 manifest（精确匹配，或去掉签名 query 的 origin+pathname 匹配），
 *   就把 img.src 指向 jukan-precache://<平台>/<文件>；本地读不到时 onerror 还原原始地址，
 *   页面行为回到没有预缓存的水平。自定义协议注册为 bypassCSP，避免被站点 CSP 拦。
 *
 * 限制：单张 ≤ 3MB、≥ 400B（跳过1x1埋点）；每平台最多 180 张 / 40MB，超出按最旧淘汰；
 *   svg 图标不缓存；只在聚看自己的五个 platform partition 内生效。
 */
'use strict'

const { app, protocol } = require('electron')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const SCHEME = 'jukan-precache'
const LIMITS = {
  maxItem: 3 * 1024 * 1024,
  minItem: 400,
  maxItems: 180,
  maxBytes: 40 * 1024 * 1024,
  perPlatformConcurrency: 2,
  maxUrlsPerReport: 80,
}
const MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
}
const EXT_MIME = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  bmp: 'image/bmp',
}

let baseDir = ''
let preloadDir = ''
let sessionDir = ''
let rotated = false
let generation = 0
let paused = false // 用户清空预缓存后暂停采集，等下一次页面加载（dom-ready）再恢复
let userAgent = ''
const manifests = new Map() // platform -> { platform, items:{url:{f,m,n,s,t}}, totalBytes, seq }
const preloadIndex = new Map() // platform -> { exact:{url:localUrl}, norm:{origin+path:{localUrl}} }
const sessions = new Map() // platform -> Electron.Session（attach 时记下）
const queue = [] // { platform, url, referer }
const queued = new Set() // platform + '\n' + url
const activeCount = new Map() // platform -> 正在下载的并发数
// 冷启动节流：旧 preload 不立刻递归删、manifest 合并写、采集队列延迟启动且限速
let lowSpec = false
let concurrency = 2
let gapMs = 80
let holdUntil = 0
let active = true
let pumpTimer = null
let nextStartAt = 0
let trashTimer = null
const trashDirs = []
const flushTimers = new Map() // platform -> 合并写 manifest 的定时器

// 自定义协议必须 app ready 之前声明；bypassCSP 让站点 CSP 不拦本地预缓存图。
try {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        bypassCSP: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ])
} catch (_) {
  /* 重复声明 / 环境不支持时忽略，后面 registerFileProtocol 会失败并降级为无预缓存 */
}

function debugLog(...args) {
  if (process.env.HUB_PRECACHE_DEBUG === '1') console.log('[precache]', ...args)
}

/** 去掉 query/hash，只留 origin+pathname。抖音等 CDN 的签名 query 每次会变，靠它兜底命中。 */
function normKey(url) {
  try {
    const u = new URL(url)
    return u.origin + u.pathname
  } catch (_) {
    return ''
  }
}

function walkFiles(dir, out = []) {
  let ents = []
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true })
  } catch (_) {
    return out
  }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, out)
    else out.push(p)
  }
  return out
}

/** 清掉上次异常退出留下的半截 .part / .tmp 文件 */
function cleanPartials(dir) {
  for (const f of walkFiles(dir)) {
    if (/\.(part|tmp)$/i.test(f)) {
      try {
        fs.unlinkSync(f)
      } catch (_) {}
    }
  }
}

function readManifestFile(dir, platform) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, platform, 'manifest.json'), 'utf8'))
    if (raw && raw.items && typeof raw.items === 'object') return raw.items
  } catch (_) {}
  return null
}

/** 上次 session/ 里是否真的留下了可用素材（manifest 有合法条目即可，不逐文件 stat）。 */
function sessionHasAssets(dir) {
  let plats = []
  try {
    plats = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch (_) {
    return false
  }
  for (const p of plats) {
    const items = readManifestFile(dir, p)
    if (!items) continue
    for (const it of Object.values(items)) {
      if (it && it.f && /^[a-f0-9]{12,40}\.[a-z0-9]+$/i.test(it.f)) return true
    }
  }
  return false
}

/** 旧缓存目录延迟到首屏之后在后台慢慢删，不在启动路径上同步递归删几百个文件。 */
function scheduleTrashCleanup(dir) {
  if (!dir) return
  trashDirs.push(dir)
  if (trashTimer) return
  const delay = lowSpec ? 25000 : 12000
  trashTimer = setTimeout(async () => {
    trashTimer = null
    const list = trashDirs.splice(0)
    for (const d of list) {
      try {
        await fs.promises.rm(d, { recursive: true, force: true, maxRetries: 2 })
      } catch (_) {}
    }
  }, delay)
  if (trashTimer.unref) trashTimer.unref()
}

/** 上次异常退出可能留下 .trash-* 或半截文件：只排队后台处理，不挡启动。 */
function collectOldTrash(base) {
  try {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (e.isDirectory() && /^\.trash-/.test(e.name)) scheduleTrashCleanup(path.join(base, e.name))
    }
  } catch (_) {}
}

function summarize(dir) {
  const out = {}
  let plats = []
  try {
    plats = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch (_) {
    return out
  }
  for (const p of plats) {
    const items = readManifestFile(dir, p) || {}
    out[p] = Object.keys(items).length
  }
  return out
}

/**
 * 启动时轮转缓存目录（app ready 后、创建任何视图前调用一次）。
 *   删除旧 preload（前一次的）→ 上次 session 提升为 preload（这一次留下的）→ 新建空 session。
 */
function rotate(opts = {}) {
  if (rotated) return { ok: true, already: true }
  try {
    baseDir = process.env.HUB_PRECACHE_DIR || (opts && opts.baseDir) || path.join(app.getPath('userData'), 'asset-cache')
    preloadDir = path.join(baseDir, 'preload')
    sessionDir = path.join(baseDir, 'session')
    fs.mkdirSync(baseDir, { recursive: true })

    // 冷启动只做同盘改名（毫秒级）：旧 preload / 空的旧 session 挪进 .trash-*，
    // 真正删文件（几百个、可能上百 MB，还会触发杀软扫描）延后 12~25 秒在后台异步做。
    let trashed = ''
    const moveAside = (dir, tag) => {
      const dst = path.join(baseDir, '.trash-' + Date.now() + '-' + tag)
      try {
        fs.renameSync(dir, dst)
        return dst
      } catch (_) {
        return ''
      }
    }
    try {
      if (fs.existsSync(preloadDir)) {
        trashed = moveAside(preloadDir, 'p')
        if (!trashed) {
          // 改名失败（极少见，文件被占用）才退回直接删，避免旧目录挡路
          try { fs.rmSync(preloadDir, { recursive: true, force: true }) } catch (_) {}
        }
      }
    } catch (_) {}

    let promoted = false
    try {
      if (fs.existsSync(sessionDir)) {
        if (sessionHasAssets(sessionDir)) {
          fs.renameSync(sessionDir, preloadDir)
          promoted = true
        } else {
          const t2 = moveAside(sessionDir, 's')
          if (t2) {
            if (!trashed) trashed = t2
            else trashDirs.push(t2)
          } else {
            try { fs.rmSync(sessionDir, { recursive: true, force: true }) } catch (_) {}
          }
        }
      }
    } catch (e) {
      console.warn('[precache] 轮转失败（已忽略）:', e && e.message)
    }
    fs.mkdirSync(sessionDir, { recursive: true })
    rotated = true
    if (trashed) scheduleTrashCleanup(trashed)
    collectOldTrash(baseDir)
    console.log('[precache] rotated', JSON.stringify({ promoted, preload: summarize(preloadDir) }))
    return { ok: true, promoted, preload: summarize(preloadDir) }
  } catch (e) {
    console.warn('[precache] 初始化失败（降级为无预缓存）:', e && e.message)
    return { ok: false, error: e && e.message }
  }
}

/* ------------------------------------------------------------- 采集队列 */

function ensureManifestLoaded(platform) {
  if (manifests.has(platform)) return manifests.get(platform)
  const m = { platform, items: {}, totalBytes: 0, seq: 0 }
  const items = readManifestFile(sessionDir, platform)
  if (items) {
    // 信任 manifest：不再启动时逐个文件 stat（缺文件时由协议层/页面 onerror 兜底）
    for (const [url, it] of Object.entries(items)) {
      if (!it || !it.f || !/^[a-f0-9]{12,40}\.[a-z0-9]+$/i.test(it.f)) continue
      m.items[url] = it
      m.totalBytes += Number(it.s) || 0
    }
  }
  manifests.set(platform, m)
  return m
}

function flushPlatform(platform) {
  const m = manifests.get(platform)
  if (!m || !rotated) return
  try {
    const dir = path.join(sessionDir, platform)
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'manifest.json')
    const tmp = target + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, platform, items: m.items }))
    fs.renameSync(tmp, target)
  } catch (_) {}
}

/** manifest 合并写：采集过程中每张图都写盘会刷爆磁盘/杀软扫描，改成 1.8~4 秒合并一次 */
function scheduleFlush(platform) {
  if (!rotated || flushTimers.has(platform)) return
  const delay = lowSpec ? 4000 : 1800
  const t = setTimeout(() => {
    flushTimers.delete(platform)
    flushPlatform(platform)
  }, delay)
  if (t.unref) t.unref()
  flushTimers.set(platform, t)
}

function flushAll() {
  if (!rotated) return
  for (const t of flushTimers.values()) clearTimeout(t)
  flushTimers.clear()
  for (const platform of manifests.keys()) flushPlatform(platform)
}

function evict(m) {
  const entries = Object.entries(m.items).sort((a, b) => (Number(a[1].t) || 0) - (Number(b[1].t) || 0))
  let n = entries.length
  let bytes = m.totalBytes
  for (const [url, it] of entries) {
    if (n <= LIMITS.maxItems && bytes <= LIMITS.maxBytes) break
    delete m.items[url]
    n--
    bytes -= Number(it.s) || 0
    try {
      fs.promises.unlink(path.join(sessionDir, m.platform, it.f)).catch(() => {})
    } catch (_) {}
  }
  m.totalBytes = Math.max(0, bytes)
}

function addItem(platform, url, file, mime, size) {
  const m = ensureManifestLoaded(platform)
  if (m.items[url]) return
  const t = Date.now() + m.seq++ / 1000
  m.items[url] = { f: file, m: mime, n: normKey(url), s: size, t }
  m.totalBytes += size
  evict(m)
  scheduleFlush(platform)
  debugLog('saved', platform, size, url.slice(0, 120))
}

function setUserAgent(ua) {
  userAgent = ua || ''
}

function validImageUrl(u) {
  return typeof u === 'string' && u.length <= 4096 && /^https?:\/\//i.test(u)
}

/** 读取响应体（带上限），超限/异常返回 null */
async function readLimited(res, maxBytes) {
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      const chunks = []
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const b = Buffer.from(value)
        total += b.length
        if (total > maxBytes) {
          try {
            await reader.cancel()
          } catch (_) {}
          return null
        }
        chunks.push(b)
      }
      return Buffer.concat(chunks, total)
    }
    const ab = await res.arrayBuffer()
    if (ab.byteLength > maxBytes) return null
    return Buffer.from(ab)
  } catch (_) {
    return null
  }
}

/** 下载失败/不可用时，从上次预缓存里按精确/归一 key 复制一份到本次 session（连档不断）。 */
function copyFromPreload(platform, url) {
  try {
    const idx = loadPreloadIndex(platform)
    const local = idx.exact[url] || idx.norm[normKey(url)] || ''
    if (!local) return false
    const name = path.basename(decodeURIComponent(local.split('/').pop() || ''))
    if (!/^[a-f0-9]{12,40}\.[a-z0-9]+$/i.test(name)) return false
    const src = path.join(preloadDir, platform, name)
    const st = fs.statSync(src)
    if (!st.size) return false
    const ext = (name.split('.').pop() || '').toLowerCase()
    const mime = EXT_MIME[ext] || 'image/jpeg'
    const dir = path.join(sessionDir, platform)
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(src, path.join(dir, name))
    addItem(platform, url, name, mime, st.size)
    debugLog('carry', platform, st.size, url.slice(0, 120))
    return true
  } catch (_) {
    return false
  }
}

async function downloadOne(item) {
  const { platform, url } = item
  const gen = generation
  const ses = sessions.get(platform)
  if (!ses || !rotated) return
  const m = ensureManifestLoaded(platform)
  if (m.items[url]) return

  let buf = null
  let mime = ''
  let ext = ''
  const ctrl = new AbortController()
  const timer = setTimeout(() => {
    try {
      ctrl.abort()
    } catch (_) {}
  }, 12000)
  try {
    // 只带最基本的图片 Accept 和 UA，走平台自己的 session（cookie 跟着走）；
    // 不手动设 Referer——Chromium 会拒掉主进程请求的跨站 Referer，也没必要为它折腾。
    const headers = { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }
    if (userAgent) headers['User-Agent'] = userAgent
    const res = await ses.fetch(url, {
      method: 'GET',
      headers,
      credentials: 'include',
      redirect: 'follow',
      signal: ctrl.signal,
    })
    if (res && res.ok) {
      const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      const clen = Number(res.headers.get('content-length')) || 0
      const foundExt = MIME_EXT[ct]
      if (foundExt && (!clen || clen <= LIMITS.maxItem)) {
        const body = await readLimited(res, LIMITS.maxItem)
        if (body && body.length >= LIMITS.minItem && body.length <= LIMITS.maxItem) {
          buf = body
          mime = ct === 'image/jpg' || ct === 'image/pjpeg' ? 'image/jpeg' : ct
          ext = foundExt
        }
      } else {
        try {
          if (res.body && typeof res.body.cancel === 'function') await res.body.cancel()
        } catch (_) {}
      }
    }
  } catch (e) {
    debugLog('fetch fail', platform, (e && e.message) || e, url.slice(0, 100))
  } finally {
    clearTimeout(timer)
  }

  // 下载期间用户清空了缓存：丢弃这次结果，不再写回
  if (gen !== generation) return
  try {
    if (buf && ext) {
      const mNow = ensureManifestLoaded(platform)
      if (!mNow.items[url]) {
        const dir = path.join(sessionDir, platform)
        fs.mkdirSync(dir, { recursive: true })
        const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 20)
        const file = `${hash}.${ext}`
        const tmp = path.join(dir, file + '.part')
        await fs.promises.writeFile(tmp, buf)
        await fs.promises.rename(tmp, path.join(dir, file))
        addItem(platform, url, file, mime, buf.length)
      }
    } else {
      // 拿不到新字节：用上次预缓存里同一张素材续上，避免下一轮预缓存断档
      copyFromPreload(platform, url)
    }
  } catch (e) {
    debugLog('save fail', platform, (e && e.message) || e)
    try {
      const mNow = ensureManifestLoaded(platform)
      if (!mNow.items[url]) copyFromPreload(platform, url)
    } catch (_) {}
  }
}

function schedulePump(ms) {
  if (pumpTimer) return
  pumpTimer = setTimeout(() => {
    pumpTimer = null
    pump()
  }, Math.max(10, ms))
  if (pumpTimer.unref) pumpTimer.unref()
}

function pump() {
  if (!rotated || paused || !active || !queue.length) return
  const now = Date.now()
  if (now < holdUntil) {
    schedulePump(holdUntil - now)
    return
  }
  if (now < nextStartAt) {
    schedulePump(nextStartAt - now)
    return
  }
  let started = 0
  for (let i = 0; i < queue.length; ) {
    const item = queue[i]
    const cur = activeCount.get(item.platform) || 0
    if (cur >= concurrency) {
      i++
      continue
    }
    queue.splice(i, 1)
    queued.delete(item.platform + '\n' + item.url)
    activeCount.set(item.platform, cur + 1)
    started++
    const done = () => {
      const n = (activeCount.get(item.platform) || 1) - 1
      if (n <= 0) activeCount.delete(item.platform)
      else activeCount.set(item.platform, n)
      schedulePump(gapMs)
    }
    downloadOne(item).catch(() => {}).then(done, done)
    nextStartAt = Date.now() + gapMs
    // 有间隔时每拍只起一个，避免冷启动瞬间并发拉一堆图
    if (gapMs > 0) break
  }
  if (started) {
    debugLog('pump', JSON.stringify({ queue: queue.length, active: Object.fromEntries(activeCount) }))
    if (queue.length) schedulePump(Math.max(30, gapMs))
  }
}

/**
 * 页面侧 preload 上报看到的图片 URL。
 * 由主进程在 ipcMain.on('precache:seen') 里调用。
 */
function report(platform, urls, opts = {}) {
  if (!rotated || !platform || paused) return
  if (opts.ses) sessions.set(platform, opts.ses)
  if (!sessions.has(platform)) return
  if (!Array.isArray(urls)) return
  const m = ensureManifestLoaded(platform)
  let added = 0
  for (const raw of urls.slice(0, LIMITS.maxUrlsPerReport)) {
    const url = typeof raw === 'string' ? raw.trim() : ''
    if (!validImageUrl(url)) continue
    if (m.items[url]) continue
    const key = platform + '\n' + url
    if (queued.has(key)) continue
    queued.add(key)
    queue.push({ platform, url })
    added++
  }
  if (added) {
    debugLog('report', platform, added)
    pump()
  }
}

/* --------------------------------------------------- 本地协议 + 注入使用 */

function ensureProtocol(ses, platform) {
  if (!ses || ses.__jukanAssetProtocol) return
  ses.__jukanAssetProtocol = true
  try {
    ses.protocol.registerFileProtocol(SCHEME, (request, callback) => {
      try {
        const u = new URL(request.url)
        const p = String(u.hostname || '').toLowerCase()
        if (p !== platform) return callback({ error: -10 }) // ACCESS_DENIED
        const name = path.basename(decodeURIComponent(u.pathname || ''))
        if (!/^[a-f0-9]{12,40}\.(jpg|jpeg|png|webp|avif|gif|bmp)$/i.test(name)) {
          return callback({ error: -6 }) // FILE_NOT_FOUND
        }
        const file = path.join(preloadDir, platform, name)
        if (!fs.existsSync(file)) return callback({ error: -6 })
        callback({ path: file })
      } catch (_) {
        callback({ error: -2 }) // FAILED
      }
    })
  } catch (e) {
    debugLog('registerFileProtocol failed', e && e.message)
  }
}

/**
 * 给平台 partition 挂本地协议（幂等）。
 * 预缓存读取只在该平台自己的 session 上生效，互不串台。
 */
function attach(ses, platform) {
  if (!ses || !platform) return false
  sessions.set(platform, ses)
  ensureProtocol(ses, platform)
  ensureManifestLoaded(platform)
  return true
}

function loadPreloadIndex(platform) {
  if (preloadIndex.has(platform)) return preloadIndex.get(platform)
  const idx = { exact: {}, norm: {} }
  try {
    const items = readManifestFile(preloadDir, platform)
    if (items) {
      const dir = path.join(preloadDir, platform)
      const list = Object.entries(items)
        .filter(([, it]) => it && it.f && /^[a-f0-9]{12,40}\.[a-z0-9]+$/i.test(it.f))
        .sort((a, b) => (Number(b[1].t) || 0) - (Number(a[1].t) || 0))
      for (const [url, it] of list) {
        const local = `${SCHEME}://${platform}/${encodeURIComponent(it.f)}`
        idx.exact[url] = local
        const n = normKey(url)
        if (n && !idx.norm[n]) idx.norm[n] = local
      }
    }
  } catch (_) {}
  preloadIndex.set(platform, idx)
  return idx
}

/**
 * 生成注入页面的脚本。没有预缓存时返回空串（不注入、零开销）。
 */
function buildScript(platform) {
  const idx = loadPreloadIndex(platform)
  const exact = idx.exact
  const norm = idx.norm
  if (!Object.keys(exact).length && !Object.keys(norm).length) return ''
  return `(() => {
  if (window.__jukanPrecache) return
  window.__jukanPrecache = true
  var EXACT = ${JSON.stringify(exact)}
  var NORM = ${JSON.stringify(norm)}
  var SCHEME = '${SCHEME}:'
  function norm(u) {
    try { var x = new URL(u, location.href); return x.origin + x.pathname } catch (_) { return '' }
  }
  function find(u) {
    if (!u || typeof u !== 'string') return ''
    if (u.indexOf(SCHEME) === 0) return ''
    return EXACT[u] || NORM[norm(u)] || ''
  }
  function isImg(el) { return !!el && el.tagName === 'IMG' }
  function swap(img, fromAttr) {
    if (!isImg(img)) return
    var cur = img.getAttribute('src') || img.src || ''
    if (!/^https?:/i.test(cur)) return
    if (img.__jukanPreMiss === cur) return
    var marker = img.getAttribute('data-jukan-pre')
    if (marker && marker !== cur) {
      img.removeAttribute('data-jukan-pre')
      img.removeAttribute('data-jukan-orig')
      var oldSet = img.getAttribute('data-jukan-srcset')
      if (oldSet != null) {
        try { img.setAttribute('srcset', oldSet) } catch (_) {}
        img.removeAttribute('data-jukan-srcset')
      }
      marker = null
    } else if (marker) {
      return
    }
    if (!fromAttr && img.complete && img.naturalWidth > 0) return
    var loc = find(cur)
    if (!loc) return
    var srcset = img.getAttribute('srcset')
    if (srcset && img.getAttribute('data-jukan-srcset') == null) {
      img.setAttribute('data-jukan-srcset', srcset)
    }
    if (srcset) img.removeAttribute('srcset')
    img.setAttribute('data-jukan-orig', cur)
    img.setAttribute('data-jukan-pre', loc)
    if (!img.__jukanPreErr) {
      img.__jukanPreErr = function () {
        var orig = img.getAttribute('data-jukan-orig')
        var set = img.getAttribute('data-jukan-srcset')
        img.removeAttribute('data-jukan-pre')
        img.removeAttribute('data-jukan-orig')
        img.removeAttribute('data-jukan-srcset')
        if (orig) img.__jukanPreMiss = orig
        if (set != null) {
          try { img.setAttribute('srcset', set) } catch (_) {}
        }
        if (orig && img.getAttribute('src') !== orig) {
          img.__jukanPreMiss = orig
          img.__jukanBypass = true
          try { img.src = orig } catch (_) {}
          img.__jukanBypass = false
        }
      }
      img.addEventListener('error', img.__jukanPreErr)
    }
    try { img.src = loc } catch (_) {
      img.removeAttribute('data-jukan-pre')
      img.removeAttribute('data-jukan-orig')
    }
  }
  function scan(root) {
    if (!root) return
    if (root.nodeType === 1 && isImg(root)) { swap(root, false); return }
    if (!root.querySelectorAll) return
    var imgs = root.querySelectorAll('img')
    for (var i = 0; i < imgs.length; i++) swap(imgs[i], false)
  }
  function start() {
    scan(document.documentElement)
    try {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i]
          if (m.type === 'attributes') {
            var t = m.target
            if (isImg(t) && !t.__jukanBypass) swap(t, true)
            continue
          }
          for (var j = 0; j < m.addedNodes.length; j++) {
            var n = m.addedNodes[j]
            if (n && n.nodeType === 1) scan(n)
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] })
    } catch (_) {}
  }
  if (document.documentElement) start()
  else document.addEventListener('DOMContentLoaded', start, { once: true })
})()`
}

/** 页面重新加载后恢复采集（清空预缓存时暂停，避免刚清完又被当前页面立刻填满） */
function resume() {
  paused = false
  pump()
}

/** 低资源模式：并发降到 1、每张图之间错开 450ms，进一步压住后台磁盘/网络占用 */
function setLowSpec(v) {
  lowSpec = !!v
  concurrency = lowSpec ? 1 : 2
  gapMs = lowSpec ? 450 : 80
}

/** 冷启动缓冲：从现在起 ms 毫秒内不启动新的预取下载（队列照收，稍后补） */
function hold(ms) {
  const t = Date.now() + Math.max(0, Number(ms) || 0)
  if (t > holdUntil) holdUntil = t
}

/** 主窗口隐藏到托盘时暂停后台预取，恢复显示再继续，避免后台占磁盘 */
function setActive(v) {
  active = !!v
  if (active) pump()
}

/** 暂停采集（设置里关闭素材预缓存时调用；不删除已有缓存） */
function pause() {
  paused = true
}

/** 当前预缓存根目录 */
function dir() {
  return baseDir
}

/** 预缓存目录占用（字节/文件数） */
function dirInfo() {
  let bytes = 0
  let files = 0
  if (baseDir) {
    for (const f of walkFiles(baseDir)) {
      try {
        bytes += fs.statSync(f).size
        files++
      } catch (_) {}
    }
  }
  return { dir: baseDir, bytes, files }
}

/** 清空素材预缓存（上次 + 本次），保留空目录结构，后续继续正常采集 */
function clear() {
  generation++
  paused = true
  queue.length = 0
  queued.clear()
  manifests.clear()
  preloadIndex.clear()
  for (const t of flushTimers.values()) clearTimeout(t)
  flushTimers.clear()
  if (pumpTimer) {
    clearTimeout(pumpTimer)
    pumpTimer = null
  }
  try {
    fs.rmSync(preloadDir, { recursive: true, force: true })
    fs.rmSync(sessionDir, { recursive: true, force: true })
  } catch (_) {}
  try {
    if (baseDir) {
      fs.mkdirSync(preloadDir, { recursive: true })
      fs.mkdirSync(sessionDir, { recursive: true })
    }
  } catch (_) {}
  return stats()
}

/**
 * 迁移素材预缓存目录（设置里「更改缓存目录」调用）。
 * 把现有 preload/session 复制到新目录后切换；旧目录复制成功后删除。
 */
function relocate(newDir) {
  if (!rotated) return { ok: false, error: '预缓存尚未初始化' }
  const target = path.resolve(String(newDir || ''))
  if (!target) return { ok: false, error: '目录为空' }
  if (target === baseDir) return { ok: true, dir: baseDir, moved: false }
  try {
    flushAll()
    fs.mkdirSync(target, { recursive: true })
    for (const [sub, src] of [
      ['preload', preloadDir],
      ['session', sessionDir],
    ]) {
      const dst = path.join(target, sub)
      if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false })
    }
    const oldBase = baseDir
    baseDir = target
    preloadDir = path.join(baseDir, 'preload')
    sessionDir = path.join(baseDir, 'session')
    manifests.clear()
    preloadIndex.clear()
    if (oldBase && oldBase !== baseDir) {
      try {
        fs.rmSync(oldBase, { recursive: true, force: true })
      } catch (_) {}
    }
    return { ok: true, dir: baseDir, moved: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

/** 测试/排查用：当前状态 */
function stats() {
  return {
    rotated,
    baseDir,
    preload: summarize(preloadDir),
    session: Object.fromEntries([...manifests].map(([p, m]) => [p, Object.keys(m.items).length])),
    queue: queue.length,
  }
}

module.exports = {
  SCHEME,
  LIMITS,
  rotate,
  attach,
  report,
  setUserAgent,
  buildScript,
  flushAll,
  stats,
  dir,
  dirInfo,
  clear,
  resume,
  pause,
  relocate,
  setLowSpec,
  hold,
  setActive,
  // 纯函数导出给自测用
  normKey,
  _internal: {
    ensureManifestLoaded,
    flushPlatform,
    loadPreloadIndex,
    summarize,
    copyFromPreload,
    preloadDir: () => preloadDir,
    sessionDir: () => sessionDir,
  },
}
