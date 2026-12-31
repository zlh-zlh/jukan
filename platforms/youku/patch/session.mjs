/**
 * 优酷 · 会话补丁（capabilities.sessionKeep）：验证状态保活（x5sec）
 * 迁自 1.8：优酷人机验证由阿里系风控（x5sec / _____tmd_____/punish）下发 host-only、30 分钟有效期的
 * x5sec cookie，丢了就要重新过滑块。这里只做「把服务端给过的凭证带全、带久」：
 *  1) 快照优酷域全部 cookie 到分区存储目录，下次启动加载前恢复；
 *  2) x5sec 落到任一子域后，复制到 .youku.com 并延长到 180 天，让 www/v/tv 共用；
 *  3) cookie 变化 + 15 秒心跳落盘。不伪造、不绕过验证本身。
 */
import fs from 'node:fs'
import path from 'node:path'

const KEEP_SEC = 180 * 24 * 3600
const HEARTBEAT_MS = 15000
const X5_NAME = 'x5sec'
const DOMAIN_RE = /(^|\.)youku\.com$/i

const isDomain = (d) => typeof d === 'string' && DOMAIN_RE.test(d)

function cookieUrl(c) {
  const host = String(c.domain || '').replace(/^\./, '')
  const p = c.path || '/'
  return 'https://' + host + (p.startsWith('/') ? p : '/' + p)
}

function sameSite(v) {
  const s = String(v || '').toLowerCase()
  if (s === 'no_restriction' || s === 'none') return 'no_restriction'
  if (s === 'lax') return 'lax'
  if (s === 'strict') return 'strict'
  return 'unspecified'
}

/** 优先取 host-only 的新 token（.youku.com 副本被我们续过 180 天，过期时间反而更晚）。 */
function pickNewestX5(list) {
  const x5 = (list || []).filter((c) => c && c.name === X5_NAME && c.value)
  if (!x5.length) return null
  const hostOnly = x5.filter((c) => c.domain !== '.youku.com')
  const pool = hostOnly.length ? hostOnly : x5
  return pool.slice().sort((a, b) => (Number(b.expirationDate) || 0) - (Number(a.expirationDate) || 0))[0]
}

export default async function install({ session, logger }) {
  if (!session || session.__jukanYoukuKeep) return
  session.__jukanYoukuKeep = true
  const log = (m) => logger?.debug('platform', 'youku-keep: ' + m)
  const dir = session.storagePath || ''
  const file = dir ? path.join(dir, 'jukan-youku-session.json') : ''
  let lastJson = ''
  let busy = false

  const mine = async () => {
    const all = await session.cookies.get({})
    return all.filter((c) => c && isDomain(c.domain))
  }
  const snapshotOf = (list) =>
    JSON.stringify({
      v: 1,
      savedAt: Date.now(),
      cookies: list
        .filter((c) => typeof c.value === 'string')
        .map((c) => ({
          domain: c.domain,
          name: c.name,
          value: c.value,
          path: c.path || '/',
          secure: !!c.secure,
          httpOnly: !!c.httpOnly,
          sameSite: sameSite(c.sameSite),
          session: !!c.session,
          expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : null,
        })),
    })

  async function restore() {
    if (!file) return 0
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (_) {
      return 0
    }
    if (!raw || !Array.isArray(raw.cookies)) return 0
    const now = Math.floor(Date.now() / 1000)
    let n = 0
    for (const c of raw.cookies) {
      if (!c || typeof c.name !== 'string' || typeof c.value !== 'string' || !isDomain(c.domain)) continue
      const isX5 = c.name === X5_NAME
      const saved = typeof c.expirationDate === 'number' ? c.expirationDate : null
      if (!isX5 && saved && saved < now) continue
      const domain = isX5 ? '.youku.com' : c.domain
      const exp = isX5 ? now + KEEP_SEC : saved && saved > now ? saved : now + KEEP_SEC
      try {
        await session.cookies.set({
          url: domain === '.youku.com' ? 'https://www.youku.com' + (c.path || '/') : cookieUrl(c),
          domain,
          name: c.name,
          value: c.value,
          path: c.path || '/',
          secure: !!c.secure,
          httpOnly: !!c.httpOnly,
          sameSite: sameSite(c.sameSite),
          expirationDate: exp,
        })
        n++
      } catch (e) {
        log('restore skip ' + c.name + ': ' + ((e && e.message) || e))
      }
    }
    return n
  }

  async function normalizeX5() {
    const list = await mine()
    const x5 = list.filter((c) => c.name === X5_NAME && c.value)
    if (!x5.length) return false
    const now = Math.floor(Date.now() / 1000)
    const fresh = pickNewestX5(x5)
    const parent = x5.find((c) => c.domain === '.youku.com')
    if (x5.length === 1 && parent && parent.value === fresh.value && parent.expirationDate > now + 30 * 24 * 3600) return false
    for (const c of x5) {
      try {
        await session.cookies.remove(cookieUrl(c), X5_NAME)
      } catch (_) {}
    }
    try {
      await session.cookies.set({
        url: 'https://www.youku.com/',
        domain: '.youku.com',
        name: X5_NAME,
        value: fresh.value,
        path: fresh.path || '/',
        secure: !!fresh.secure,
        httpOnly: !!fresh.httpOnly,
        sameSite: sameSite(fresh.sameSite),
        expirationDate: now + KEEP_SEC,
      })
      log('x5sec 已归一到 .youku.com（来自 ' + fresh.domain + '）')
      return true
    } catch (e) {
      log('promote x5sec failed: ' + ((e && e.message) || e))
      return false
    }
  }

  async function syncNow() {
    if (busy) return false
    busy = true
    try {
      await normalizeX5()
      const list = await mine()
      const json = snapshotOf(list)
      if (file && json !== lastJson) {
        lastJson = json
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true })
          const tmp = file + '.tmp'
          fs.writeFileSync(tmp, json, { mode: 0o600 })
          fs.renameSync(tmp, file)
        } catch (e) {
          log('save failed: ' + ((e && e.message) || e))
        }
      }
      return true
    } catch (e) {
      log('sync failed: ' + ((e && e.message) || e))
      return false
    } finally {
      busy = false
    }
  }

  let debounce = null
  const schedule = () => {
    if (debounce) return
    debounce = setTimeout(() => {
      debounce = null
      syncNow()
    }, 250)
    if (debounce.unref) debounce.unref()
  }

  await restore()
  await syncNow()
  try {
    session.cookies.on('changed', (_e, c) => {
      if (c && isDomain(c.domain)) schedule()
    })
  } catch (_) {}
  const timer = setInterval(syncNow, HEARTBEAT_MS)
  if (timer.unref) timer.unref()
  logger?.info('platform', 'youku 会话补丁已安装（x5sec 保活）')
}
