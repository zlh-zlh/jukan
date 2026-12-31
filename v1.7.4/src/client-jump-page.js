/**
 * 注入到平台页面里的「客户端跳转」守卫（在页面上下文执行，不是 Node 模块）。
 * 1. 把「打开客户端 / 下载客户端 / APP 内打开」这类入口藏起来；
 * 2. 点击这类入口或任何 私有协议 链接时拦下来，交给主进程翻译回网页地址在聚看里打开。
 *
 * 性能（老机器/冷启动优化）：
 *  - 不再每 500ms 全页扫描 + 逐元素 innerText（innerText 会强制同步布局，大页面上非常吃 CPU）；
 *  - 改为 MutationObserver 只检查新增子树，配合低频兜底扫描；文案读取用 textContent；
 *  - 页面隐藏（切到别的平台/收进托盘）时暂停扫描，回到前台再补一次。
 */
;(() => {
  if (window.__jukanClientGuardInstalled) return
  window.__jukanClientGuardInstalled = true

  const SCHEME_RE = /^(tencentvideo|qqlive|iqiyi|qiyi|youku|bilibili|douyin|snssdk1128|aweme):/i
  // 只认明显的「拉客户端」短文案，避免误伤正常按钮和视频标题
  const TEXT_RE =
    /(打开|下载|安装|前往|跳转|使用|启动)[^\n]{0,8}(客户端|APP|App|app)|(客户端|APP|App|app)[^\n]{0,6}(打开|观看|播放|体验|下载)/
  const CONTENT_RE = /\/(x\/cover|x\/page|v_show|video\/|bangumi\/|v_[0-9a-z]+\.html|note\/|watch)/i
  const SELECTOR = 'a[href],a[data-href],button,[role="button"]'

  const hidden = new WeakSet()
  function hideEl(el) {
    if (!el || hidden.has(el)) return
    hidden.add(el)
    try {
      el.style.setProperty('display', 'none', 'important')
    } catch (_) {}
    try {
      el.setAttribute('data-jukan-hidden', '1')
    } catch (_) {}
  }

  function hrefOf(el) {
    if (!el || !el.getAttribute) return ''
    return String(el.getAttribute('href') || el.getAttribute('data-href') || '').trim()
  }

  function textOf(el) {
    let t = ''
    try {
      t = el.textContent || ''
    } catch (_) {
      return ''
    }
    t = t.replace(/\s+/g, ' ').trim()
    return t.length <= 40 ? t : ''
  }

  function checkEl(el) {
    if (!el || el.nodeType !== 1 || hidden.has(el)) return
    const href = hrefOf(el)
    if (href) {
      if (SCHEME_RE.test(href)) {
        hideEl(el)
        return
      }
      if (CONTENT_RE.test(href)) return
    }
    const txt = textOf(el)
    if (txt && TEXT_RE.test(txt)) hideEl(el)
  }

  function scanRoot(root) {
    if (!root) return
    try {
      if (root.nodeType === 1 && root.matches && root.matches(SELECTOR)) checkEl(root)
      if (!root.querySelectorAll) return
      const list = root.querySelectorAll(SELECTOR)
      for (let i = 0; i < list.length; i++) checkEl(list[i])
    } catch (_) {}
  }

  function fullScan() {
    if (document.hidden) return
    scanRoot(document.documentElement)
  }

  // MutationObserver 只处理新增节点：不再因为页面轮播/弹幕/广告动一下就整页重扫
  let pending = []
  let flushTimer = 0
  function flushAdded() {
    flushTimer = 0
    const nodes = pending
    pending = []
    if (document.hidden || !nodes.length) return
    for (let i = 0; i < nodes.length; i++) scanRoot(nodes[i])
  }

  let timer = 0
  function schedule(ms) {
    if (timer) return
    timer = setTimeout(() => {
      timer = 0
      fullScan()
    }, ms || 800)
  }

  let toastEl = null
  let toastTimer = 0
  function toast(msg) {
    try {
      if (!toastEl) {
        toastEl = document.createElement('div')
        toastEl.setAttribute('data-jukan-toast', '1')
        toastEl.style.cssText =
          'position:fixed;left:50%;top:76px;transform:translateX(-50%);z-index:2147483647;' +
          'padding:7px 14px;border-radius:6px;background:rgba(24,25,28,.94);color:#e7e9eb;' +
          'font:13px/18px system-ui,"Microsoft YaHei",sans-serif;pointer-events:none;' +
          'box-shadow:0 6px 20px rgba(0,0,0,.35);'
        document.documentElement.appendChild(toastEl)
      }
      toastEl.textContent = msg
      toastEl.style.display = 'block'
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => {
        if (toastEl) toastEl.style.display = 'none'
      }, 1800)
    } catch (_) {}
  }

  function clickableOf(t) {
    let el = t
    for (let i = 0; i < 6 && el && el.nodeType === 1; i++, el = el.parentElement) {
      const tag = el.tagName
      if (tag === 'A' || tag === 'BUTTON' || el.getAttribute('role') === 'button') return el
      try {
        if (getComputedStyle(el).cursor === 'pointer') return el
      } catch (_) {}
    }
    return null
  }

  document.addEventListener(
    'click',
    (e) => {
      const el = clickableOf(e.target)
      if (!el) return
      const href = hrefOf(el)
      const txt = textOf(el)

      if (SCHEME_RE.test(href)) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        try {
          window.open('https://jukan.invalid/client-jump?u=' + encodeURIComponent(href), '_blank')
        } catch (_) {}
        return
      }
      if (/^https?:\/\//i.test(href) && CONTENT_RE.test(href)) return
      if (txt && TEXT_RE.test(txt)) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        toast('已经在聚看里了，不用跳客户端')
      }
    },
    true,
  )

  // 注入时页面 DOM 已就绪（dom-ready）：立刻扫一遍，晚加载出来的再补几次
  fullScan()
  schedule(1200)
  setTimeout(() => schedule(0), 3500)
  setTimeout(() => schedule(0), 8000)
  // 低频兜底：有些单页应用会原地改按钮文案（不换节点、也不触发 childList）
  setInterval(fullScan, 20000)

  document.addEventListener('visibilitychange', () => {
    // 切回前台时补扫一次，把隐藏期间漏掉的新增内容补上
    if (!document.hidden) schedule(400)
  })

  try {
    new MutationObserver((muts) => {
      if (document.hidden) return
      let added = 0
      for (let i = 0; i < muts.length; i++) {
        const addedNodes = muts[i].addedNodes
        for (let j = 0; j < addedNodes.length; j++) {
          const n = addedNodes[j]
          if (!n || n.nodeType !== 1) continue
          // 自己的提示条不算
          if (n.getAttribute && n.getAttribute('data-jukan-toast')) continue
          if (pending.length < 80) pending.push(n)
          added++
        }
      }
      if (added && !flushTimer) flushTimer = setTimeout(flushAdded, 350)
    }).observe(document.documentElement, { childList: true, subtree: true })
  } catch (_) {}
})()
