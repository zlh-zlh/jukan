/**
 * 爱奇艺专属增强 —— 借鉴 iQIYI Linux 客户端（com.iqiyi.otohime 14.10）的成熟实现。
 *
 * 设计约束（重要）：
 *  本模块只对 id === 'iqiyi' 的平台生效。其他四个平台（腾讯/优酷/B站/抖音）
 *  的 session、视图、右键菜单、导航逻辑一律不碰——它们之前借鉴别的开源客户端的那套
 *  保持原样。任何新增的 session 监听、请求拦截、cookie 操作都只在 persist:iqiyi 上做。
 *
 * 提供三个能力：
 *  1) installRequestPatch(ses) —— 请求级修正：CDN 的 https://[IPv6]:80 握手失败、
 *     图片域名跨域/ORB 拦截。借鉴官方 mainwin.js 的 installWebRequest。
 *  2) installCookieKeepAlive(ses) —— 登录 cookie 落盘保活，减少重复登录。
 *  3) snapshotJs() —— 供右键菜单注入的「保存当前播放画面」取帧脚本。
 */

const fs = require('fs')
const path = require('path')

// 爱奇艺客户端里实际用到的上游主机（摘自官方 proxy.js 白名单）。
// 图片类：改走直连放行，避开 Electron 对跨域图片 + data 流的 ORB/CORS 拦截。
const IMAGE_HOST_RE = /\.iqiyipic\.com$|^iqiyipic\.com$|^static(-s)?\.iqiyi\.com$/i
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)(\?|$)/i

/**
 * 给「爱奇艺」自己的 session 装请求修正。
 * 借鉴官方的实现要点：同一 session 的 onBeforeRequest 只能注册一次，所有规则必须合并
 * 在同一个监听器里（重复注册会被 Electron 忽略或抛错）。所以这里用一个标志位幂等安装。
 *
 * @param {Electron.Session} ses 只应传 persist:iqiyi 的 session
 */
function installRequestPatch(ses) {
  if (!ses || ses.__jukanIqiyiPatch) return false
  ses.__jukanIqiyiPatch = true

  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
    try {
      const u = new URL(details.url)

      // 修正 1：CDN 调度在 IPv6 下会返回 https://[2409:xxxx::xx]:80/...。
      // 用 TLS 去连 80 端口必然握手失败（ERR_SSL_PROTOCOL_ERROR），
      // 表现为取流失败、连播卡在「加载失败」。纠正回 http + 80。
      if (u.protocol === 'https:' && u.port === '80') {
        return cb({ redirectURL: 'http://' + u.hostname + u.pathname + u.search })
      }

      // 修正 2：图片 CDN 的跨域/ORB 拦截。爱奇艺图片走的是 iqiyipic.com 与
      // static(-s).iqiyi.com；只对图片路径放行，避免把埋点像素也改掉引发副作用。
      // 这里不做反代（聚看没有本地服务），只把被 Electron 判为混合内容的 http 图片
      // 升级到 https，减少 Mixed-Content 拦截；其余保持原样交给官方页面逻辑。
      if (u.protocol === 'http:' && IMAGE_HOST_RE.test(u.hostname) && IMG_EXT_RE.test(u.pathname)) {
        return cb({ redirectURL: 'https://' + u.hostname + u.pathname + u.search })
      }
    } catch (_) {
      /* 非法 URL 不干预 */
    }
    cb({})
  })

  return true
}

/**
 * 爱奇艺登录态保活。
 * Electron 的 persist: 分区本身已经会落盘 cookie；这里额外做的是官方客户端
 * cookies.js 的关键点：把会话级（session cookie）里带登录语义的项转成持久 cookie，
 * 这样关掉聚看、甚至系统重启后登录态还在，不用反复扫码。
 * 只处理 iqiyi 域；对其他域的 cookie 一概不动。
 */
function installCookieKeepAlive(ses) {
  if (!ses || ses.__jukanIqiyiCookie) return false
  ses.__jukanIqiyiCookie = true

  const IQIYI_DOMAIN = /(^|\.)iqiyi\.com$/i
  const KEEP = /^(QIR|QC|__dfp|auth|user|vip|passport|psp|uan|uid|email|mobile|token|sid|kc)/i

  // 会话 cookie → 持久 cookie：登录态相关的转成带长过期时间的持久项。
  // 在 dom-ready 之后扫描，避免页面还没写入时扫不到。
  const promote = async () => {
    try {
      const cookies = await ses.cookies.get({})
      for (const c of cookies) {
        if (!IQYIY_DOMAIN_SAFE(c.domain)) continue
        if (c.session && KEEP.test(c.name)) {
          const copy = {
            url: 'https://' + c.domain.replace(/^\./, '') + (c.path || '/'),
            name: c.name,
            value: c.value,
            path: c.path || '/',
            domain: c.domain,
            expirationDate: Math.floor(Date.now() / 1000) + 180 * 24 * 3600, // 180 天
            secure: c.secure,
            httpOnly: c.httpOnly,
            sameSite: c.sameSite,
          }
          try {
            await ses.cookies.set(copy)
          } catch (_) {
            /* 个别 cookie 站点锁死属性，跳过即可 */
          }
        }
      }
    } catch (_) {
      /* cookie 读取失败不影响页面 */
    }
  }

  function IQYIY_DOMAIN_SAFE(domain) {
    return typeof domain === 'string' && IQIYI_DOMAIN.test(domain)
  }

  return promote
}

/**
 * 右键「保存当前播放画面」用的取帧脚本。
 * 借鉴官方 player.js 的 save-snapshot-image：从当前页面里找到正在播放的 <video>，
 * 用 canvas drawImage 抓一帧 → dataURL。播放器常在跨域 iframe 里，取不到就返回空串，
 * 由主进程回退到 webContents.capturePage()（见 main.js 的 snapshot 分支）。
 */
function snapshotScript() {
  return `(() => {
    const one = (doc) => {
      try {
        for (const v of doc.querySelectorAll('video')) {
          if (!v || v.videoWidth < 16 || v.videoHeight < 16) continue
          try {
            const c = document.createElement('canvas')
            c.width = v.videoWidth
            c.height = v.videoHeight
            c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
            return c.toDataURL('image/png')
          } catch (_) { /* 跨域视频帧不可读，交给上层 capturePage 兜底 */ }
        }
      } catch (_) {}
      return ''
    }
    let out = one(document)
    if (out) return out
    try {
      for (const f of document.querySelectorAll('iframe')) {
        try {
          out = one(f.contentDocument)
          if (out) return out
        } catch (_) {}
      }
    } catch (_) {}
    return ''
  })()`
}

module.exports = {
  installRequestPatch,
  installCookieKeepAlive,
  snapshotScript,
}
