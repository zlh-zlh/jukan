/**
 * 优酷专属 —— 验证状态保活（sessionKeep）
 *
 * 背景（实测，2026-12-19）：
 *   优酷的人机验证是阿里系风控（x5sec / _____tmd_____/punish）。
 *   首页 www.youku.com 通常能直接过，但一点视频进 v.youku.com，如果没带
 *   有效的 x5sec，就会被跳到「请验证后继续」的滑块页。
 *   验证通过后服务器下发 x5sec：host-only（只给当前子域）、浏览器侧只留 30 分钟。
 *   聚看每次切平台都会重新加载页面，加上彻底杀后台再开，验证状态经常丢掉。
 *
 * 这个模块只服务优酷（其他四个平台的 session / cookie 一概不碰）：
 *   1) 把优酷域下所有 cookie（含会话 cookie）快照到 userData/youku-session.json，
 *      启动时在首次加载优酷之前恢复，避免杀进程丢 cookie。
 *   2) 一旦出现 x5sec（用户在 www 或 v 任一子域通过验证），立刻：
 *        - 复制成 .youku.com 域 cookie，让 www / v / tv 等所有子域共用；
 *        - 把浏览器侧有效期从 30 分钟延长到 180 天（实测优酷服务端只认签发后约
 *          30 分钟；超过后仍会重新出验证，通过后新 token 覆盖旧的）。
 *   3) 监听 cookie 变化 + 15 秒心跳，新验证一通过就落盘；退出时同步兜底。
 *
 * 说明：验证能否真正复用由优酷服务端决定，本模块只负责把服务端给过的凭证
 * 完整、跨子域、长期地带在后续请求里；不伪造、不绕过验证本身。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const KEEP_DAYS = 180
const KEEP_SEC = KEEP_DAYS * 24 * 3600
const HEARTBEAT_MS = 15000
const DEBOUNCE_MS = 250
const YOUKU_DOMAIN_RE = /(^|\.)youku\.com$/i
const X5_NAME = 'x5sec'

function isYoukuDomain(domain) {
  return typeof domain === 'string' && YOUKU_DOMAIN_RE.test(domain)
}

function cookieUrl(c) {
  const host = String(c.domain || '').replace(/^\./, '')
  const p = c.path || '/'
  return 'https://' + host + (p.startsWith('/') ? p : '/' + p)
}

function normalizeSameSite(v) {
  const s = String(v || '').toLowerCase()
  if (s === 'no_restriction' || s === 'none') return 'no_restriction'
  if (s === 'lax') return 'lax'
  if (s === 'strict') return 'strict'
  return 'unspecified'
}

/**
 * 选出当前应采用的 x5sec：
 *  - 只要存在 host-only 副本（服务端刚下发的新 token），优先用其中过期最晚的；
 *    不能直接按 expirationDate 全局排序——我们给 .youku.com 副本续过 180 天，
 *    旧副本的过期时间反而比新下发的 30 分钟 token 更晚，会把新 token 盖掉。
 *  - 没有 host-only 副本时才用 .youku.com 上的。
 */
function pickNewestX5(list) {
  const x5s = (list || []).filter((c) => c && c.name === X5_NAME && c.value)
  if (!x5s.length) return null
  const hostOnly = x5s.filter((c) => c.domain !== '.youku.com')
  const pool = hostOnly.length ? hostOnly : x5s
  return pool.slice().sort((a, b) => (Number(b.expirationDate) || 0) - (Number(a.expirationDate) || 0))[0]
}

/**
 * 启动：
 * @param {object} opts
 * @param {Electron.Session} opts.ses  persist:youku 的 session
 * @param {string} opts.userData      app.getPath('userData')
 * @param {() => boolean} [opts.isEnabled] 读取 platforms/youku/config.json 的开关
 * @param {(msg:string)=>void} [opts.log]
 * @returns {Promise<{restored:number, promoted:boolean}>}
 */
function createKeeper(opts = {}) {
  const { ses, userData, isEnabled, log } = opts
  if (!ses || !userData) throw new Error('session-keep: ses/userData required')
  const file = path.join(userData, 'youku-session.json')
  const enabled = typeof isEnabled === 'function' ? isEnabled : () => true
  const dbg = typeof log === 'function' ? log : () => {}

  let started = false
  let timer = null
  let debounce = null
  let lastJson = ''
  let busy = false
  let lastStats = { restored: 0, promoted: false }
  let ready = Promise.resolve(lastStats)

  function snapshotOf(cookies) {
    return {
      v: 1,
      savedAt: Date.now(),
      cookies: cookies
        .filter((c) => isYoukuDomain(c.domain) && typeof c.value === 'string')
        .map((c) => ({
          domain: c.domain,
          name: c.name,
          value: c.value,
          path: c.path || '/',
          secure: !!c.secure,
          httpOnly: !!c.httpOnly,
          sameSite: normalizeSameSite(c.sameSite),
          session: !!c.session,
          expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : null,
        })),
    }
  }

  async function writeSnapshot(cookies) {
    const snap = snapshotOf(cookies)
    const json = JSON.stringify(snap)
    if (json === lastJson) return false
    lastJson = json
    try {
      const tmp = file + '.tmp'
      fs.writeFileSync(tmp, json, { mode: 0o600 })
      fs.renameSync(tmp, file)
      return true
    } catch (e) {
      dbg('save failed: ' + (e && e.message))
      return false
    }
  }

  async function readDiskSnapshot() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!raw || !Array.isArray(raw.cookies)) return []
      return raw.cookies.filter(
        (c) =>
          c &&
          typeof c.name === 'string' &&
          typeof c.value === 'string' &&
          isYoukuDomain(c.domain)
      )
    } catch (_) {
      return []
    }
  }

  async function restore() {
    const list = await readDiskSnapshot()
    if (!list.length) return 0
    const now = Math.floor(Date.now() / 1000)
    let n = 0
    for (const c of list) {
      const saved = typeof c.expirationDate === 'number' ? c.expirationDate : null
      const isX5 = c.name === X5_NAME
      // 普通 cookie 已过期就不恢复；x5sec 是验证凭证，保留到服务端自己判过期
      if (!isX5 && saved && saved < now) continue
      const domain = isX5 ? '.youku.com' : c.domain
      const exp = isX5
        ? now + KEEP_SEC
        : saved && saved > now
          ? saved
          : now + KEEP_SEC
      try {
        await ses.cookies.set({
          url: domain === '.youku.com' ? 'https://www.youku.com' + (c.path || '/') : cookieUrl(c),
          domain,
          name: c.name,
          value: c.value,
          path: c.path || '/',
          secure: !!c.secure,
          httpOnly: !!c.httpOnly,
          sameSite: normalizeSameSite(c.sameSite),
          expirationDate: exp,
        })
        n++
      } catch (e) {
        dbg('restore skip ' + c.domain + ' ' + c.name + ': ' + (e && e.message))
      }
    }
    return n
  }

  /**
   * 统一 x5sec：不管它落在哪个优酷子域，都复制到 .youku.com 并延长有效期；
   * 成功后删掉原来的 host-only 副本，避免同名 cookie 重复发送。
   */
  // 注意：不要用 cookies.get({ domain: 'youku.com' }) 过滤——Electron 对
  // 「.v.youku.com」这类带点前缀的子域 cookie 会漏掉；统一取全量再按域名后缀筛。
  async function youkuCookies() {
    const all = await ses.cookies.get({})
    return all.filter((c) => isYoukuDomain(c.domain))
  }

  async function normalizeX5() {
    if (!enabled()) return false
    const all = await youkuCookies()
    const x5s = all.filter((c) => c.name === X5_NAME && c.value)
    if (!x5s.length) return false
    const now = Math.floor(Date.now() / 1000)
    const fresh = pickNewestX5(x5s)
    const parent = x5s.find((c) => c.domain === '.youku.com')
    const longEnough = parent && parent.expirationDate && parent.expirationDate > now + 30 * 24 * 3600
    if (
      x5s.length === 1 &&
      parent &&
      parent.value === fresh.value &&
      longEnough
    ) {
      return false // 已经归一化且未临近过期，不重复写，避免 changed 事件自激
    }
    // 先把旧副本全部删掉，再写 .youku.com。
    // 顺序不能反：实测 Electron 的 cookies.remove(url, 'x5sec') 会把同名、不同域的
    // x5sec 一起删掉（父域副本也会被带走），先删后写才留得住。
    for (const c of x5s) {
      try {
        await ses.cookies.remove(cookieUrl(c), X5_NAME)
      } catch (_) {}
    }
    try {
      await ses.cookies.set({
        url: 'https://www.youku.com/',
        domain: '.youku.com',
        name: X5_NAME,
        value: fresh.value,
        path: fresh.path || '/',
        secure: !!fresh.secure,
        httpOnly: !!fresh.httpOnly,
        sameSite: normalizeSameSite(fresh.sameSite),
        expirationDate: now + KEEP_SEC,
      })
    } catch (e) {
      dbg('promote x5sec failed: ' + (e && e.message))
      return false
    }
    dbg('x5sec promoted to .youku.com (from ' + fresh.domain + ')')
    return true
  }

  async function syncNow() {
    if (!enabled()) return false
    if (busy) return false
    busy = true
    try {
      const promoted = await normalizeX5()
      const all = await youkuCookies()
      const saved = await writeSnapshot(all)
      return promoted || saved
    } catch (e) {
      dbg('sync failed: ' + (e && e.message))
      return false
    } finally {
      busy = false
    }
  }

  function schedule(delay) {
    if (debounce) return
    debounce = setTimeout(() => {
      debounce = null
      syncNow()
    }, typeof delay === 'number' ? delay : DEBOUNCE_MS)
    if (debounce.unref) debounce.unref()
  }

  function onChanged(_evt, cookie) {
    if (!cookie || !isYoukuDomain(cookie.domain)) return
    if (!enabled()) return
    schedule()
  }

  function start() {
    if (started) return ready
    started = true
    ready = (async () => {
      if (!enabled()) {
        dbg('disabled by config')
        return lastStats
      }
      const restored = await restore()
      const promoted = await normalizeX5()
      try {
        await writeSnapshot(await youkuCookies())
      } catch (_) {}
      ses.cookies.on('changed', onChanged)
      timer = setInterval(() => schedule(0), HEARTBEAT_MS)
      if (timer.unref) timer.unref()
      lastStats = { restored, promoted }
      dbg('started restored=' + restored + ' promoted=' + promoted)
      return lastStats
    })()
    return ready
  }

  /** will-quit 同步兜底：把最近一次快照落盘，并请求 Chromium 刷 cookie 库 */
  function flushSync() {
    if (!started || !enabled()) return
    try {
      if (lastJson) {
        const tmp = file + '.tmp'
        fs.writeFileSync(tmp, lastJson, { mode: 0o600 })
        fs.renameSync(tmp, file)
      }
    } catch (_) {}
    try {
      const p = ses.cookies.flushStore()
      if (p && p.catch) p.catch(() => {})
    } catch (_) {}
  }

  function stop() {
    if (timer) clearInterval(timer)
    if (debounce) clearTimeout(debounce)
    timer = null
    debounce = null
    try {
      ses.cookies.removeListener('changed', onChanged)
    } catch (_) {}
    started = false
  }

  /** 退出登录时调用：丢掉内存快照并删除落盘文件，避免下次启动又把旧登录态恢复回来 */
  function forget() {
    lastJson = ''
    try {
      fs.rmSync(file, { force: true })
    } catch (_) {}
  }

  return {
    file,
    start,
    stop,
    flushSync,
    forget,
    syncNow: () => (busy ? Promise.resolve(false) : syncNow()),
    snapshot: () => youkuCookies().then(snapshotOf),
  }
}

module.exports = {
  createKeeper,
  isYoukuDomain,
  pickNewestX5,
  KEEP_DAYS,
  X5_NAME,
}
