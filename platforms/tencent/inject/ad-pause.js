/**
 * 腾讯视频 · 暂停广告层隐藏（capabilities.adPauseBlock）
 * 证据：2026-12-23 实测，点暂停时播放器插入 [data-role^="creative-player-pause-"] 全套广告层。
 * 隔离世界执行：只隐藏该组 data-role，不碰控制条；广告内 video/audio 暂停静音。
 * 失效检测：页面改版后若暂停仍出现广告层，检查该 data-role 前缀是否改名。
 */
export const SCRIPT = `(() => {
  if (window.__jukanTencentPauseAd) return
  window.__jukanTencentPauseAd = true
  const SEL = '[data-role^="creative-player-pause-"]'
  const STYLE_ID = 'jukan-tencent-pause-ad-style'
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
