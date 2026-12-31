/**
 * 深链动作分发（M1）：对应华为视频 LauncherActivity 门禁 + BaseJumper 分发。
 * 门禁顺序：协议版本 → 动作存在 → 去抖 → 对应 handler。
 * 每个 handler 只管自己动作的前置条件（切平台 / 视频弹窗 / 打开壳层面板），失败返回 { ok:false, code }。
 */
import { bus } from './kernel/bus.mjs'
import { TOPICS } from '../shared/topics.mjs'
import { isDuplicateLink, linkKey } from '../shared/deeplink.mjs'
import { resolveDeepLink } from './platform/deeplink.mjs'
import { isVideoUrl } from './platform/navigation.mjs'

export function createLinkRouter({ hosts, windows, media, registry, openVideo, settings, toast, log, debounceMs = 1200 }) {
  let last = { key: '', at: 0 }

  function openItem(platform, url) {
    if (isVideoUrl(platform, url) && settings.get('videoPopup')) openVideo(platform, url)
    else {
      hosts.activate(platform)
      hosts.openUrl(url)
    }
    settings.setInternal('lastPlatform', platform)
  }

  const handlers = {
    open(link) {
      const t = resolveDeepLink(link)
      if (!t) {
        log.warn('app', '深链无法匹配平台，已忽略')
        return { ok: false, code: 'ENOTSUP' }
      }
      openItem(t.platform, t.url)
      log.info('app', `深链打开: ${t.platform} ${t.url.slice(0, 120)}`)
      return { ok: true, action: 'open', platform: t.platform, url: t.url }
    },

    search(link) {
      const p = link.platform ? registry.get(link.platform) : null
      if (p) {
        hosts.activate(p.id)
        settings.setInternal('lastPlatform', p.id)
      }
      const active = hosts.state().activeId || ''
      if (!active) return { ok: false, code: 'ENOTARGET' }
      hosts.search(link.query)
      log.info('app', `深链搜索: ${active} ← ${link.query.slice(0, 40)}`)
      return { ok: true, action: 'search', platform: active, query: link.query }
    },

    settings(link) {
      bus.emit(TOPICS.UI_PANEL, { name: 'settings', section: link.section || '' })
      log.info('app', `深链打开设置面板: ${link.section || '默认'}`)
      return { ok: true, action: 'settings', section: link.section || '' }
    },

    resume() {
      const item = media.list()[0]
      if (!item) {
        toast('还没有观看记录', 'info')
        return { ok: false, code: 'ENOTARGET' }
      }
      openItem(item.platform, item.url)
      log.info('app', `深链续播: ${item.platform} ${String(item.title || item.url).slice(0, 80)}`)
      return { ok: true, action: 'resume', platform: item.platform, url: item.url }
    },
  }

  function handle(link) {
    if (!link) return { ok: false, code: 'EINVAL' }
    if (link.action === 'unsupported') {
      log.warn('app', `深链协议版本不支持: v=${link.version || '?'}`)
      return { ok: false, code: 'EVERSION' }
    }
    const handler = handlers[link.action]
    if (!handler) return { ok: false, code: 'ENOTSUP' }
    const key = linkKey(link)
    const now = Date.now()
    if (isDuplicateLink(last, key, now, debounceMs)) {
      log.info('app', '深链重复，已忽略')
      return { ok: false, code: 'EDUP' }
    }
    last = { key, at: now }
    try {
      return handler(link)
    } catch (e) {
      log.warn('app', `深链处理失败: ${(e && e.message) || e}`)
      return { ok: false, code: 'EFAIL' }
    }
  }

  return { handle }
}
