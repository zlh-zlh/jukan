/**
 * 深链 → 平台归属解析（L1）。shares 侧 parseDeepLink/findDeepLink 只做语法；
 * 这里把 http(s) 地址归到注册表里的某个平台包（不写死任何平台 id）。
 */
import { registry } from './registry.mjs'
import { parseDeepLink, findDeepLink } from '../../shared/deeplink.mjs'

export { parseDeepLink, findDeepLink }

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch (_) {
    return ''
  }
}

/** 取「站点根域」：去掉 www. 后取最后两段（v.qq.com → qq.com），用于判断显式 platform 与 URL 是否同站。 */
function siteOf(host) {
  const parts = String(host || '').toLowerCase().replace(/^www\./, '').split('.')
  return parts.length > 2 ? parts.slice(-2).join('.') : parts.join('.')
}

export function resolveDeepLink(link) {
  if (!link || !link.url) return null
  let p = link.platform ? registry.get(link.platform) : null
  if (p) {
    // 显式 platform 只在该 URL 确实属于该平台（同站或符合其视频 URL 规则）时采信；
    // 否则视为伪造/过期链接，丢弃 platform 参数后改走域名归属，避免任意网址被塞进某平台视图。
    const h = hostOf(link.url)
    const ph = hostOf(p.home)
    const sameSite = !!ph && !!h && (h === ph || h.endsWith('.' + ph) || siteOf(h) === siteOf(ph))
    let looks = false
    try {
      looks = !!p.url.looksLikeVideo(new URL(link.url))
    } catch (_) {}
    if (!sameSite && !looks) p = null
  }
  if (!p) {
    const h = hostOf(link.url)
    if (h) {
      p =
        registry.list().find((x) => {
          const ph = hostOf(x.home)
          return ph && (ph === h || h.endsWith('.' + ph))
        }) || null
    }
  }
  if (!p) {
    p =
      registry.list().find((x) => {
        try {
          return !!x.url.looksLikeVideo(new URL(link.url))
        } catch (_) {
          return false
        }
      }) || null
  }
  if (!p) return null
  return { platform: p.id, url: link.url }
}
