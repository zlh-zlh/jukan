/**
 * 优酷 · 暂停广告层隐藏（capabilities.adPauseBlock）
 * 证据：2026-12-23 实测，暂停时 #ykPlayer 内插入 #youku-pause-container（400x300 广告图）。
 * 隔离世界执行：该容器出现即隐藏（含内部 video/audio 暂停静音），不影响暂停/继续播放。
 * 失效检测：暂停仍弹广告时核对容器 id 是否改名。
 */
export const SCRIPT = `(() => {
  if (window.__jukanYoukuPauseAd) return
  window.__jukanYoukuPauseAd = true
  const SEL = '#youku-pause-container, [id^="youku-pause-"], .youku-pause-container'
  const STYLE_ID = 'jukan-youku-pause-ad-style'
  const CSS = SEL + '{display:none !important;visibility:hidden !important;pointer-events:none !important;}'

  function injectCss() {
    try {
      if (document.getElementById(STYLE_ID)) return
      const st = document.createElement('style')
      st.id = STYLE_ID
      st.textContent = CSS
      ;(document.head || document.documentElement).appendChild(st)
    } catch (_) {}
  }

  function hide(el) {
    if (!el || el.nodeType !== 1) return
    try { el.style.setProperty('display', 'none', 'important') } catch (_) {}
    try {
      for (const m of el.querySelectorAll('video,audio')) {
        try { m.pause(); m.muted = true } catch (_) {}
      }
    } catch (_) {}
    try { el.setAttribute('data-jukan-blocked', '1') } catch (_) {}
  }

  function kill(root) {
    if (!root || root.nodeType !== 1) return
    try {
      if (root.matches && root.matches(SEL)) hide(root)
      const list = root.querySelectorAll ? root.querySelectorAll(SEL) : []
      for (let i = 0; i < list.length; i++) hide(list[i])
    } catch (_) {}
  }

  injectCss()
  kill(document.documentElement)

  try {
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) kill(n)
    }).observe(document.documentElement, { childList: true, subtree: true })
  } catch (_) {}
})()`
