/**
 * 爱奇艺 · 暂停广告层隐藏（capabilities.adPauseBlock）
 * 证据：2026-12-23 实测，暂停后插入 .maxPauseAd-container 等暂停广告层与右侧会员购买面板。
 * 隔离世界执行：广告层出现即隐藏（广告视频暂停静音）；右侧面板仅在暂停广告存在时隐藏，
 * 点画面空白处可恢复播放。失效检测：暂停仍弹广告时核对选择器是否改名。
 */
export const SCRIPT = `(() => {
  if (window.__jukanIqiyiPauseAd) return
  window.__jukanIqiyiPauseAd = true
  const SEL = '.flash-max1, .maxPauseAd-container, .pause-max-video-mask, .pause-max-close-area, .main-img.ad-clickable, .main-video.ad-clickable, .pause-background.ad-clickable'
  const PANEL_SEL = '[class*="commodity_adaptivePagingBlock"]'
  const STYLE_ID = 'jukan-iqiyi-pause-ad-style'
  const CSS = SEL + '{display:none !important;visibility:hidden !important;pointer-events:none !important;}'
  const hiddenPanels = new Set()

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

  function restorePanels() {
    for (const el of [...hiddenPanels]) {
      try {
        if (!el.isConnected) { hiddenPanels.delete(el); continue }
        el.style.removeProperty('display')
        el.removeAttribute('data-jukan-blocked')
      } catch (_) {}
      hiddenPanels.delete(el)
    }
  }

  function kill(root) {
    if (!root || root.nodeType !== 1) return
    try {
      if (root.matches && root.matches(SEL)) hide(root)
      const list = root.querySelectorAll ? root.querySelectorAll(SEL) : []
      for (let i = 0; i < list.length; i++) hide(list[i])
      for (const box of document.querySelectorAll('.adUIBox')) {
        if (box.querySelector('.maxPauseAd-container')) hide(box)
      }
    } catch (_) {}
  }

  function syncPanels() {
    try {
      const ad = document.querySelector('.maxPauseAd-container')
      if (!ad) { restorePanels(); return }
      for (const p of document.querySelectorAll(PANEL_SEL)) {
        if (p.hasAttribute('data-jukan-blocked')) continue
        hide(p)
        hiddenPanels.add(p)
      }
    } catch (_) {}
  }

  function resumeIfPausedAd(e) {
    try {
      if (!e || !e.isTrusted) return
      try {
        if (e.target && e.target.closest && e.target.closest('button,a,input,[role="button"],[class*="playerButtons"],[class*="control"]')) return
      } catch (_) {}
      if (!document.querySelector('.maxPauseAd-container')) return
      const v = document.querySelector('video.inner-video')
      if (!v || !v.paused) return
      e.stopPropagation()
      e.preventDefault()
      const p = v.play()
      if (p && p.catch) p.catch(() => {})
    } catch (_) {}
  }

  injectCss()
  kill(document.documentElement)
  syncPanels()
  try { document.addEventListener('click', resumeIfPausedAd, true) } catch (_) {}

  try {
    new MutationObserver((ms) => {
      let added = false
      let removed = false
      for (const m of ms) {
        for (const n of m.addedNodes) if (n.nodeType === 1) { added = true; kill(n) }
        for (const n of m.removedNodes) if (n.nodeType === 1) removed = true
      }
      if (added || removed) syncPanels()
    }).observe(document.documentElement, { childList: true, subtree: true })
  } catch (_) {}
})()`
