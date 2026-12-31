/**
 * 深链解析（纯函数）：动作表 + 入口门禁（对应华为视频 LauncherActivity → BaseJumper）。
 * 支持的动作：
 *   jukan://open?url=<http(s) 地址>[&platform=<id>]
 *   jukan://search?q=<搜索词>[&platform=<id>]
 *   jukan://settings[?section=<分区>]
 *   jukan://resume
 * 通用参数 v=1 为协议版本（缺省按 1）；其它版本返回 { action:'unsupported', version }。
 * 仅平台链接（http/https），不做本地文件关联与拖放即播（2.0 硬边界）。
 */
const SCHEME_RE = /^jukan:\/\//i
const PLATFORM_RE = /^[a-z0-9_-]{1,24}$/
const SECTION_RE = /^[a-z0-9_-]{1,24}$/

export const LINK_VERSION = 1
export const LINK_ACTIONS = Object.freeze(['open', 'search', 'settings', 'resume'])

export function parseDeepLink(raw) {
  const s = String(raw || '').trim()
  if (!SCHEME_RE.test(s)) return null
  let u
  try {
    u = new URL(s.replace(SCHEME_RE, 'https://'))
  } catch (_) {
    return null
  }
  const action = u.hostname.toLowerCase()
  const vRaw = u.searchParams.get('v')
  if (vRaw !== null && vRaw !== '' && vRaw !== String(LINK_VERSION)) {
    return { action: 'unsupported', version: String(vRaw).slice(0, 16) }
  }
  const pidRaw = String(u.searchParams.get('platform') || '').trim().toLowerCase()
  const platform = PLATFORM_RE.test(pidRaw) ? pidRaw : ''
  if (action === 'open') {
    let target
    try {
      const t = new URL(u.searchParams.get('url') || '')
      if (t.protocol !== 'http:' && t.protocol !== 'https:') return null
      target = t.href
    } catch (_) {
      return null
    }
    return { action: 'open', platform, url: target }
  }
  if (action === 'search') {
    const q = String(u.searchParams.get('q') || '').trim()
    if (!q || q.length > 100) return null
    return { action: 'search', platform, query: q }
  }
  if (action === 'settings') {
    const rawSec = String(u.searchParams.get('section') || u.pathname.replace(/^\/+/, '')).trim().toLowerCase()
    if (rawSec && !SECTION_RE.test(rawSec)) return null
    return { action: 'settings', section: rawSec }
  }
  if (action === 'resume') return { action: 'resume' }
  return null
}

/** 从命令行参数里找第一条合法深链（second-instance / 首次启动共用）。 */
export function findDeepLink(argv) {
  for (const a of argv || []) {
    const link = parseDeepLink(a)
    if (link) return link
  }
  return null
}

/** 动作的稳定指纹：用于去抖门禁（同一动作同一目标视作重复链接）。 */
export function linkKey(link) {
  if (!link || typeof link !== 'object') return ''
  return [link.action || '', link.platform || '', link.url || link.query || link.section || link.version || ''].join('|')
}

/** 去抖判断（对应 onNewIntent 去抖）：同一指纹在窗口期内只处理一次。 */
export function isDuplicateLink(last, key, now, ms = 1200) {
  if (!last || !key || last.key !== key) return false
  const span = Number(now) - Number(last.at)
  return span >= 0 && span < ms
}
