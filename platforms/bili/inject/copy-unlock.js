/**
 * 哔哩哔哩复制限制解除（平台包自带，由主进程在 document-start 注入页面主世界）。
 * 1) 在 window 捕获阶段截停 contextmenu / selectstart / copy / cut / dragstart，页面自己挂的
 *    「禁止右键 / 禁止划选 / 改写剪贴板」监听收不到事件，浏览器默认行为（选中、复制、右键菜单）照常；
 * 2) 覆盖 user-select，让正文、标题、评论里的文字都能划选（shadow DOM 内的评论一起处理）。
 */
export const SCRIPT = `(() => {
  if (window.__jukanCopyUnlock) return
  window.__jukanCopyUnlock = true
  const stop = (e) => { try { e.stopImmediatePropagation() } catch (_) {} }
  for (const ev of ['contextmenu', 'selectstart', 'copy', 'cut', 'dragstart']) {
    try { window.addEventListener(ev, stop, true) } catch (_) {}
  }
  const CSS = '*{-webkit-user-select:text!important;user-select:text!important}'
  const inject = (root) => {
    try {
      if (!root || root.__jukanUnlockCss) return
      const doc = root.ownerDocument || (root.nodeType === 9 || root.nodeType === 11 ? null : document)
      const owner = root.nodeType === 9 ? root : (root.nodeType === 11 ? document : doc)
      try {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(CSS)
        root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet]
        root.__jukanUnlockCss = true
        return
      } catch (_) {}
      const host = root.nodeType === 9 ? (root.head || root.documentElement) : root
      if (!host || !owner) return
      const st = owner.createElement('style')
      st.setAttribute('data-jukan-unlock', '1')
      st.textContent = CSS
      host.appendChild(st)
      root.__jukanUnlockCss = true
    } catch (_) {}
  }
  const scan = (root) => {
    try {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          inject(el.shadowRoot)
          scan(el.shadowRoot)
        }
      }
    } catch (_) {}
  }
  inject(document)
  try {
    new MutationObserver(() => {
      inject(document)
      scan(document)
    }).observe(document.documentElement || document, { childList: true, subtree: true })
  } catch (_) {}
})()`
