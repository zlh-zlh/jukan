/**
 * 平台能力层（L1 载体）：只提供「注入/挂会话补丁」的机制，具体规则全在各平台包：
 *   platforms/<id>/inject/ad-pause.js  export const SCRIPT —— 隔离世界 DOM 脚本（暂停广告层隐藏）
 *   platforms/<id>/patch/session.mjs   export default function install({session, logger}) —— 主进程会话钩子
 * 核心不出现任何平台 id 字面量；没有声明 capabilities.adPauseBlock / sessionKeep 的包不会被挂载。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { logger } from '../kernel/logger.mjs'

const WORLD_ID = 1001

/** 客户端跳转守卫（通用，不含平台专属规则）：隐藏「打开/下载客户端」入口，拦截私有协议链接点击。 */
const CLIENT_GUARD = `(() => {
  if (window.__jukanClientGuard) return
  window.__jukanClientGuard = true
  const TEXT_RX = /打开客户端|下载客户端|客户端观看|APP\\s*内打开|下载\\s*APP|打开\\s*APP/i
  const SCHEME_RX = /^(?!https?:|javascript:|mailto:|tel:|blob:|data:|about:)[a-z][a-z0-9+.-]*:/i
  const STYLE_ID = 'jukan-client-guard-style'
  function injectCss() {
    try {
      if (document.getElementById(STYLE_ID)) return
      const st = document.createElement('style')
      st.id = STYLE_ID
      st.textContent = '[data-jukan-client-entry]{display:none !important;visibility:hidden !important;}'
      ;(document.head || document.documentElement).appendChild(st)
    } catch (_) {}
  }
  function badHref(el) {
    try {
      const raw = el.getAttribute('href') || el.getAttribute('data-url') || el.getAttribute('data-href') || ''
      return SCHEME_RX.test(String(raw).trim())
    } catch (_) { return false }
  }
  function mark(el) {
    if (el.nodeType !== 1) return
    try {
      if (el.matches && el.matches('a[href],[data-url],[data-href]') && badHref(el)) {
        el.setAttribute('data-jukan-client-entry', '1')
        return
      }
      if (el.matches && el.matches('a,button,span,div') && el.childElementCount === 0) {
        const t = (el.textContent || '').trim()
        if (t && t.length <= 20 && TEXT_RX.test(t)) el.setAttribute('data-jukan-client-entry', '1')
      }
    } catch (_) {}
  }
  function scan(root) {
    if (!root || root.nodeType !== 1) return
    try {
      mark(root)
      for (const el of root.querySelectorAll('a[href],[data-url],[data-href],a,button,span,div')) mark(el)
    } catch (_) {}
  }
  injectCss()
  scan(document.documentElement)
  try {
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href],[data-url],[data-href]') : null
      if (a && (badHref(a) || a.getAttribute('data-jukan-client-entry'))) {
        e.preventDefault()
        e.stopPropagation()
      }
    }, true)
  } catch (_) {}
  try {
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n)
    }).observe(document.documentElement, { childList: true, subtree: true })
  } catch (_) {}
})()`

export function createCapabilities({ registry, log = logger } = {}) {
  const sessionsPatched = new Set()
  const scripts = new Map()
  const logged = new WeakSet()
  const galleryCache = new Map()
  const extraCache = new Map()

  /**
   * 图文原图采集脚本（inject/gallery.js → export HOOK / PROBE / EXTRACT）：
   * HOOK 在 document-start 注入页面主世界做被动捕获；PROBE 供 preload 悬浮框高频探测；
   * EXTRACT 在点击下载时由主进程读取截获结果。preload 只在平台宿主视图里拿到 hook+probe。
   */
  async function loadGallery(platformId) {
    if (galleryCache.has(platformId)) return galleryCache.get(platformId)
    const p = registry.get(platformId)
    let out = { hook: '', extract: '', probe: '' }
    if (p && p.capabilities && p.capabilities.gallery && p.dir) {
      const full = path.join(p.dir, 'inject', 'gallery.js')
      if (fs.existsSync(full)) {
        try {
          const mod = await import(pathToFileURL(full).href)
          out = {
            hook: typeof mod.HOOK === 'string' ? mod.HOOK : '',
            extract: typeof mod.EXTRACT === 'string' ? mod.EXTRACT : '',
            probe: typeof mod.PROBE === 'string' ? mod.PROBE : '',
          }
          if (!out.hook || !out.extract) log.warn('platform', `${platformId} 图文采集脚本缺少 HOOK/EXTRACT`)
          if (!out.probe) log.warn('platform', `${platformId} 图文采集脚本缺少 PROBE（悬浮框不可用）`)
        } catch (e) {
          log.warn('platform', `${platformId} 图文采集脚本加载失败: ${(e && e.message) || e}`)
        }
      }
    }
    galleryCache.set(platformId, out)
    return out
  }

  /** 主世界前置脚本（如解除复制限制）：capabilities.copyUnlock → inject/copy-unlock.js export SCRIPT。 */
  async function loadMainWorldExtra(platformId) {
    if (extraCache.has(platformId)) return extraCache.get(platformId)
    const p = registry.get(platformId)
    let list = []
    if (p && p.capabilities && p.capabilities.copyUnlock && p.dir) {
      const full = path.join(p.dir, 'inject', 'copy-unlock.js')
      if (fs.existsSync(full)) {
        try {
          const mod = await import(pathToFileURL(full).href)
          if (typeof mod.SCRIPT === 'string' && mod.SCRIPT) list = [mod.SCRIPT]
        } catch (e) {
          log.warn('platform', `${platformId} 主世界前置脚本加载失败: ${(e && e.message) || e}`)
        }
      }
    }
    extraCache.set(platformId, list)
    return list
  }

  /** 启动时预加载所有声明 gallery / copyUnlock 的平台脚本，供 preload 同步取用。 */
  async function primeGallery() {
    for (const p of registry.list()) {
      const caps = p.capabilities || {}
      if (caps.gallery) {
        const g = await loadGallery(p.id)
        if (g.hook && g.extract) log.info('platform', `${p.id} 图文原图采集脚本已加载`)
      }
      if (caps.copyUnlock) {
        const extra = await loadMainWorldExtra(p.id)
        if (extra.length) log.info('platform', `${p.id} 主世界前置脚本已加载（解除复制限制）`)
      }
    }
  }

  async function scriptOf(platformId, file) {
    const key = `${platformId}:${file}`
    if (scripts.has(key)) return scripts.get(key)
    let code = ''
    const p = registry.get(platformId)
    const full = p && p.dir ? path.join(p.dir, file) : ''
    if (full && fs.existsSync(full)) {
      try {
        const mod = await import(pathToFileURL(full).href)
        if (typeof mod.SCRIPT === 'string') code = mod.SCRIPT
      } catch (e) {
        log.warn('platform', `${platformId} 注入脚本加载失败 ${file}: ${(e && e.message) || e}`)
      }
    }
    scripts.set(key, code)
    return code
  }

  /** 安装平台包自带的会话补丁（patch/session.mjs），每个平台只装一次。 */
  async function attachSession(platformId, ses) {
    const p = registry.get(platformId)
    if (!p || !ses || sessionsPatched.has(platformId)) return false
    sessionsPatched.add(platformId)
    const full = p.dir ? path.join(p.dir, 'patch', 'session.mjs') : ''
    if (!full || !fs.existsSync(full)) return false
    try {
      const mod = await import(pathToFileURL(full).href)
      const install = mod.default || mod.install
      if (typeof install !== 'function') return false
      await install({ session: ses, logger: log })
      log.info('platform', `${platformId} 会话补丁已安装`)
      return true
    } catch (e) {
      log.warn('platform', `${platformId} 会话补丁安装失败: ${(e && e.message) || e}`)
      return false
    }
  }

  /** 页面 dom-ready：按平台包 capabilities 注入隔离世界 DOM 脚本（暂停广告隐藏 / 客户端入口守卫）。 */
  async function injectPage(platformId, wc) {
    const p = registry.get(platformId)
    if (!p || !wc || wc.isDestroyed()) return false
    const caps = p.capabilities || {}
    const list = []
    if (caps.adPauseBlock) {
      const code = await scriptOf(platformId, 'inject/ad-pause.js')
      if (code) list.push({ code })
    }
    if (caps.clientJump) list.push({ code: CLIENT_GUARD })
    if (!list.length || wc.isDestroyed()) return false
    try {
      await wc.executeJavaScriptInIsolatedWorld(WORLD_ID, list)
      if (!logged.has(wc)) {
        logged.add(wc)
        const tags = []
        if (caps.adPauseBlock) tags.push('暂停广告隐藏')
        if (caps.clientJump) tags.push('客户端跳转守卫')
        log.info('platform', `${platformId} 页面补丁已注入: ${tags.join(' + ')}`)
      }
      return true
    } catch (e) {
      log.warn('platform', `${platformId} 页面补丁注入失败: ${(e && e.message) || e}`)
      return false
    }
  }

  return {
    attachSession,
    injectPage,
    clientGuardScript: CLIENT_GUARD,
    primeGallery,
    galleryOf: loadGallery,
    galleryBundleSync: (platformId) => {
      const g = galleryCache.get(platformId) || {}
      const extra = extraCache.get(platformId) || []
      if (g.hook && g.probe) return { hook: g.hook, probe: g.probe, extra }
      return extra.length ? { hook: '', probe: '', extra } : null
    },
  }
}
