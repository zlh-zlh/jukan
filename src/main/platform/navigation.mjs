import { registry } from './registry.mjs'

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'spm', 'from', 'share_source', 'share_medium', 'share_plat', 'share_tag',
  'share_session_id', 'share_token', 'vd_source', 'is_story_h5', 'timestamp',
  'app_platform', 'app_version', 'tt_from', 'refer', 'referer', 'wxshare_count',
])

export function parseUrl(raw) {
  try {
    const u = new URL(String(raw || ''))
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null
  } catch (_) {
    return null
  }
}

/** 1.8 兼容兜底：同协议 + 同域名 + 路径 + 去跟踪参数后的查询串。 */
export function fallbackKey(platform, u) {
  const kept = []
  for (const [k, v] of u.searchParams.entries()) {
    if (TRACKING_PARAMS.has(k.toLowerCase())) continue
    kept.push([k, v])
  }
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const qs = kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
  return `${platform}:${u.host.toLowerCase()}${u.pathname}${qs ? '?' + qs : ''}`
}

export function canonicalKey(platform, rawUrl) {
  const p = registry.get(platform)
  const u = parseUrl(rawUrl)
  if (!p || !u) return ''
  try {
    const k = p.key && p.key.canonical ? p.key.canonical(u) : ''
    if (k) return k
  } catch (_) {}
  return fallbackKey(platform, u)
}

export function looksLikeVideo(platform, rawUrl) {
  const p = registry.get(platform)
  const u = parseUrl(rawUrl)
  if (!p || !u) return false
  try {
    return !!p.url.looksLikeVideo(u)
  } catch (_) {
    return false
  }
}

export function isVideoUrl(platform, rawUrl) {
  const p = registry.get(platform)
  if (!p) return false
  const s = String(rawUrl || '')
  return p.url.videoWindow.some((re) => re.test(s))
}

/** 导航分类：video = 弹独立视频窗；external = 交系统浏览器；blocked = 非 http(s)。 */
export function classify(platform, rawUrl, { videoPopup = true } = {}) {
  const p = registry.get(platform)
  if (!p) return { kind: 'external' }
  const u = parseUrl(rawUrl)
  if (!u) return { kind: 'blocked' }
  if (videoPopup && isVideoUrl(platform, rawUrl)) return { kind: 'video' }
  return { kind: 'external' }
}
