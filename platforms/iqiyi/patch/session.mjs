/**
 * 爱奇艺 · 会话补丁（capabilities.sessionKeep）
 * 迁自 1.8（借鉴 iQIYI Linux 客户端 com.iqiyi.otohime）：
 *  1) 请求修正：CDN 在 IPv6 下返回 https://[addr]:80 → 必握手失败，纠正为 http:80；
 *     iqiyipic 图片被混合内容拦截时把 http 升级为 https。
 *  2) 登录态保活：把带登录语义的会话 cookie 转成 180 天持久 cookie，减少重复登录。
 * 只挂在本平台 persist 分区的 session 上，幂等。
 */
const IMAGE_HOST_RE = /\.iqiyipic\.com$|^iqiyipic\.com$|^static(-s)?\.iqiyi\.com$/i
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)(\?|$)/i
const IQIYI_DOMAIN = /(^|\.)iqiyi\.com$/i
const KEEP = /^(QIR|QC|__dfp|auth|user|vip|passport|psp|uan|uid|email|mobile|token|sid|kc)/i

export default async function install({ session, logger }) {
  if (!session) return
  if (!session.__jukanIqiyiRequestPatch) {
    session.__jukanIqiyiRequestPatch = true
    session.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
      try {
        const u = new URL(details.url)
        if (u.protocol === 'https:' && u.port === '80') {
          return cb({ redirectURL: 'http://' + u.hostname + u.pathname + u.search })
        }
        if (u.protocol === 'http:' && IMAGE_HOST_RE.test(u.hostname) && IMG_EXT_RE.test(u.pathname)) {
          return cb({ redirectURL: 'https://' + u.hostname + u.pathname + u.search })
        }
      } catch (_) {}
      cb({})
    })
  }

  if (!session.__jukanIqiyiCookieKeep) {
    session.__jukanIqiyiCookieKeep = true
    let running = false
    const promote = async () => {
      if (running) return
      running = true
      try {
        const cookies = await session.cookies.get({})
        for (const c of cookies) {
          if (!c || !c.session || !KEEP.test(c.name) || !IQIYI_DOMAIN.test(c.domain || '')) continue
          try {
            await session.cookies.set({
              url: 'https://' + String(c.domain).replace(/^\./, '') + (c.path || '/'),
              name: c.name,
              value: c.value,
              path: c.path || '/',
              domain: c.domain,
              expirationDate: Math.floor(Date.now() / 1000) + 180 * 24 * 3600,
              secure: c.secure,
              httpOnly: c.httpOnly,
              sameSite: c.sameSite,
            })
          } catch (_) {}
        }
      } catch (_) {
      } finally {
        running = false
      }
    }
    let debounce = null
    try {
      session.cookies.on('changed', (_e, c) => {
        if (!c || c.session || !IQIYI_DOMAIN.test(c.domain || '')) return
        if (debounce) return
        debounce = setTimeout(() => {
          debounce = null
          promote()
        }, 1500)
        if (debounce.unref) debounce.unref()
      })
    } catch (_) {}
    const timer = setInterval(promote, 60000)
    if (timer.unref) timer.unref()
    await promote()
  }
  logger?.info('platform', 'iqiyi 会话补丁已安装（请求修正 + 登录 cookie 保活）')
}
