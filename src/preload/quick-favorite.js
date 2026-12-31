/**
 * 页内自绘收藏按钮（隔离世界 preload 模块，零 Node 依赖）：
 * 视频页打开即浮现；网页全屏（元素全屏）时挂进全屏元素内部，窗口真全屏时固定在视口右上角，
 * 两种全屏都可见；鼠标静止数秒自动淡出隐去，鼠标/触摸/键盘一动又浮现。
 * 点击只派发随机事件名给 preload，由 preload 经 IPC 让主进程按「发送者当前 URL」切换收藏。
 */
;(function () {
  const H = window.__jukanFavHost
  const INIT = window.__jukanFavInit || {}
  if (!H) return

  const IDLE_MS = 3000
  const FLASH_MS = 3600
  let fav = !!INIT.fav
  let can = INIT.can !== false
  let category = INIT.category || ''
  let hideTimer = 0
  let busy = false
  let lastHref = String(location.href || '')
  let lastQuery = 0

  const host = document.createElement('div')
  host.id = 'jukan-fav-float'
  host.setAttribute('data-jukan-fav', '1')
  for (const [k, v] of [
    ['all', 'initial'], ['position', 'fixed'], ['right', '20px'], ['top', '76px'], ['z-index', '2147483647'],
    ['margin', '0'], ['padding', '0'], ['pointer-events', 'none'], ['opacity', '0'],
    ['transition', 'opacity .26s ease'], ['display', 'none'],
  ]) host.style.setProperty(k, v, 'important')

  let root
  try { root = host.attachShadow({ mode: 'closed' }) } catch (_) { root = host }
  const sheet = document.createElement('style')
  sheet.textContent = `.wrap{pointer-events:none;opacity:0;transform:translateY(-5px);transition:opacity .26s ease,transform .26s ease}
.wrap.show{opacity:1;transform:none}
.btn{pointer-events:none;display:flex;align-items:center;gap:7px;height:36px;padding:0 14px 0 11px;border-radius:999px;border:1px solid rgba(140,166,255,.52);background:rgba(14,18,32,.88);color:#eef2ff;font:600 13px/1 "Microsoft YaHei UI","PingFang SC","Segoe UI",system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(10px);box-shadow:0 10px 28px rgba(0,0,0,.45);white-space:nowrap;transition:background .16s ease,border-color .16s ease,color .16s ease,transform .16s ease}
.wrap.show .btn{pointer-events:auto}
.btn:hover{transform:translateY(-1px);border-color:rgba(125,170,255,.92);background:rgba(20,26,46,.95)}
.btn:active{transform:scale(.96)}
.btn:focus-visible{outline:2px solid #8fb0ff;outline-offset:2px}
.btn.on{border-color:rgba(255,196,61,.82);background:rgba(46,35,11,.9);color:#ffe08a}
.btn.err{border-color:rgba(248,113,113,.78);color:#fecaca}
.ic{width:16px;height:16px;display:block;flex:0 0 auto}
.ic svg{width:16px;height:16px;display:block}`
  root.appendChild(sheet)

  const wrap = document.createElement('div')
  wrap.className = 'wrap'
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'btn'
  const ic = document.createElement('span')
  ic.className = 'ic'
  const label = document.createElement('span')
  btn.append(ic, label)
  wrap.appendChild(btn)
  root.appendChild(wrap)

  function star(filled) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    for (const [k, v] of [['viewBox', '0 0 24 24'], ['fill', filled ? 'currentColor' : 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linejoin', 'round'], ['stroke-linecap', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v)
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', 'M12 3.2l2.75 5.57 6.15.9-4.45 4.33 1.05 6.12L12 17.23 6.5 20.12l1.05-6.12L3.1 9.67l6.15-.9z')
    svg.appendChild(p)
    return svg
  }

  function paint(msg, err) {
    while (ic.firstChild) ic.removeChild(ic.firstChild)
    ic.appendChild(star(fav))
    btn.className = 'btn' + (err ? ' err' : fav ? ' on' : '')
    label.textContent = msg || (fav ? (category ? '已收藏 · ' + category : '已收藏') : '收藏')
    btn.setAttribute('aria-label', fav ? '已收藏，点击取消收藏' : '收藏当前视频')
    btn.setAttribute('aria-pressed', fav ? 'true' : 'false')
    btn.title = fav ? '已收藏，点击取消收藏' : '收藏当前视频（分类自动识别）'
    host.setAttribute('data-fav', fav ? '1' : '0')
  }

  function fullEl() {
    const f = document.fullscreenElement || document.webkitFullscreenElement || null
    if (!f) return null
    const tag = String(f.tagName || '').toUpperCase()
    return tag === 'VIDEO' || tag === 'AUDIO' || tag === 'IFRAME' ? null : f
  }

  function place() {
    const full = fullEl()
    const target = full || document.body || document.documentElement
    if (!target) return
    if (host.parentNode !== target) { try { target.appendChild(host) } catch (_) {} }
    host.style.setProperty('top', full ? '20px' : '76px', 'important')
    host.style.setProperty('display', can ? 'block' : 'none', 'important')
    host.setAttribute('data-full', full ? '1' : '0')
  }

  function hide() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0 }
    wrap.classList.remove('show')
    host.style.setProperty('opacity', '0')
    host.setAttribute('data-vis', '0')
  }

  function show(ms) {
    if (!can) return
    place()
    wrap.classList.add('show')
    host.style.setProperty('opacity', '1')
    host.setAttribute('data-vis', '1')
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(hide, ms || IDLE_MS)
  }

  function wake() { if (can) show() }

  function onState() {
    let r = null
    const rootEl = document.documentElement
    try { r = JSON.parse(String((rootEl && rootEl.getAttribute('data-jukan-fav-res')) || '')) } catch (_) {}
    if (!r) return
    if (typeof r.can === 'boolean') {
      can = r.can
      place()
      if (!can) hide()
    }
    if (r.action) busy = false
    if (typeof r.fav === 'boolean' && (r.action || r.ok)) fav = r.fav
    if (r.category) category = r.category
    if (!r.ok) {
      paint(r.message ? '收藏失败：' + String(r.message).slice(0, 18) : '收藏失败', true)
      show(FLASH_MS)
      return
    }
    if (r.action === 'added') { paint(); show(FLASH_MS); return }
    if (r.action === 'removed') { paint('已取消收藏'); show(FLASH_MS); return }
    paint()
    if (can) show(FLASH_MS)
  }

  btn.addEventListener('click', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    if (busy || !can) return
    busy = true
    paint('处理中…')
    try {
      document.documentElement.setAttribute('data-jukan-fav-req', String(Date.now()))
      window.dispatchEvent(new CustomEvent(H.ev))
    } catch (_) {}
  })

  window.addEventListener(H.st, onState)

  function query() { try { window.dispatchEvent(new CustomEvent(H.qs)) } catch (_) {} }

  const onMove = () => wake()
  for (const ev of ['mousemove', 'pointermove', 'pointerdown', 'touchstart', 'keydown', 'wheel']) {
    window.addEventListener(ev, onMove, { passive: true, capture: true })
  }
  const onFullscreen = () => { place(); if (can) show(FLASH_MS) }
  document.addEventListener('fullscreenchange', onFullscreen)
  document.addEventListener('webkitfullscreenchange', onFullscreen)
  document.addEventListener('visibilitychange', () => { if (document.hidden) hide() })
  wrap.addEventListener('pointerenter', () => { if (can) show(FLASH_MS) })
  btn.addEventListener('pointerenter', () => { if (can) show(FLASH_MS) })

  paint()
  if (can) show(4200)
  query()

  setInterval(() => {
    const href = String(location.href || '')
    if (href !== lastHref) {
      lastHref = href
      busy = false
      hide()
      query()
    } else if (!can && Date.now() - lastQuery > 1500) {
      // 文档刚提交时 URL 可能还没就绪：can 未知时低频重查，直到确认可收藏/不可收藏
      lastQuery = Date.now()
      query()
    }
    if (!host.isConnected || (document.body && host.parentNode !== (fullEl() || document.body))) place()
    if (can && (host.style.opacity !== '1')) {
      const f = fullEl()
      if (f && host.parentNode !== f) place()
    }
  }, 700)
})()
