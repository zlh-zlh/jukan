/** media-agent（隔离世界 preload）：发现/上报可见主 <video> 状态、执行语义命令、页内自绘收藏按钮桥接。 */
const { ipcRenderer, webFrame } = require('electron')
let playCfg = {}; try { playCfg = ipcRenderer.sendSync('play:config-sync') || {}; if (playCfg.claritySource) webFrame.executeJavaScriptInIsolatedWorld(1004, [{ code: `window.__jukanPlayCfg=${JSON.stringify({ clarityBoost: playCfg.clarityBoost, defaultMute: playCfg.defaultMute })};\n${playCfg.claritySource}` }]).catch(() => {}) } catch (_) {}
let defaultMute = !!playCfg.defaultMute, explicitMute = false
ipcRenderer.on('agent:play-config', (_e, c) => { if (c) { defaultMute = !!c.defaultMute; explicitMute = false; try { webFrame.executeJavaScriptInIsolatedWorld(1004, [{ code: `window.dispatchEvent(new CustomEvent("__jukan_play_cfg",{detail:${JSON.stringify(c)}}))` }]) } catch (_) {} } })
const FAV_TAG = 'jukan_fav_' + Math.random().toString(36).slice(2, 10), favEmit = (c) => { try { webFrame.executeJavaScriptInIsolatedWorld(1004, [{ code: c }]).catch(() => {}) } catch (_) {} }
const favSync = () => { let s = { ok: false, fav: false, can: false, category: '' }; try { s = ipcRenderer.sendSync('agent:favorite-state') || s } catch (_) {} return s }
const favPush = (obj) => { favEmit(`document.documentElement&&document.documentElement.setAttribute("data-jukan-fav-res",${JSON.stringify(JSON.stringify(obj))});window.dispatchEvent(new CustomEvent("${FAV_TAG}_st"))`) }
window.addEventListener(FAV_TAG + '_qs', () => favPush(favSync()))
window.addEventListener(FAV_TAG + '_toggle', async () => {
  let r; try { r = await ipcRenderer.invoke('agent:favorite-toggle') } catch (e) { r = { ok: false, error: { message: String((e && e.message) || e) } } }
  const d = r && r.ok ? r.data || {} : {}
  favPush({ ok: !!(r && r.ok), fav: !!d.fav, can: d.can !== false, category: d.category || '', action: d.action || '', message: r && r.error ? String(r.error.message || '') : '' })
}); if (playCfg.favoriteSource) favEmit(`window.__jukanFavInit=${JSON.stringify(favSync())};window.__jukanFavHost=${JSON.stringify({ ev: FAV_TAG + '_toggle', qs: FAV_TAG + '_qs', st: FAV_TAG + '_st' })};\n${playCfg.favoriteSource}`)

/* ---------- 用户脚本宿主（类油猴）：document-start 注入匹配脚本，GM_* 经 IPC 桥接 ----------
 * ipcMain 'userscript:match' 同步返回当前 URL 命中的脚本包装代码（含一次性 token）；
 * 包装代码在独立隔离世界（1002）执行，拿不到 Node / preload 变量；GM_* 通过字符串
 * CustomEvent 与 preload 通信，主进程校验 token 后才落盘/转发。 */
;(function initUserscriptHost() {
  let payload = null
  try {
    payload = ipcRenderer.sendSync('userscript:match', String(location.href))
  } catch (_) {
    payload = null
  }
  if (!payload || !Array.isArray(payload.scripts) || !payload.scripts.length) return
  window.addEventListener('__jukan_gm', (ev) => {
    try {
      const msg = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : null
      if (msg && typeof msg === 'object' && typeof msg.op === 'string') ipcRenderer.send('userscript:gm', msg)
    } catch (_) {}
  })
  ipcRenderer.on('userscript:gm-res', (_e, msg) => {
    try {
      window.dispatchEvent(new CustomEvent('__jukan_gm_res', { detail: JSON.stringify(msg) }))
    } catch (_) {}
  })
  try {
    Promise.resolve(
      webFrame.executeJavaScriptInIsolatedWorld(
        1002,
        payload.scripts.map((s) => ({ code: s.code }))
      )
    ).catch(() => {})
  } catch (_) {}
})()

/* ---------- 图文原图下载 + 主世界前置脚本（平台包能力）：closed shadow 悬浮框/选图/下载 IPC ---------- */
;(function initGallery() {
  let bundle = null
  try { bundle = ipcRenderer.sendSync('agent:gallery-hook', '') } catch (_) { bundle = null }
  if (!bundle || typeof bundle !== 'object') return
  try {
    for (const code of Array.isArray(bundle.extra) ? bundle.extra : []) {
      if (typeof code === 'string' && code) Promise.resolve(webFrame.executeJavaScript(code)).catch(() => {})
    }
    if (bundle.hook) Promise.resolve(webFrame.executeJavaScript(bundle.hook)).catch(() => {})
  } catch (_) {}
  if (!bundle.hook || !bundle.probe) return

  const HOST_ID = 'jukan-gallery-float'
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const CSS = `
.dock{pointer-events:none;display:flex;flex-direction:column;align-items:flex-end;gap:10px}
.wrap{pointer-events:auto;display:flex;align-items:center;gap:10px;margin:0;padding:9px 15px 9px 10px;border:1px solid rgba(124,150,255,.42);border-radius:16px;background:rgba(13,17,31,.94);color:#f3f6ff;appearance:none;-webkit-appearance:none;font:400 13px/1.35 "Microsoft YaHei UI","PingFang SC","Segoe UI",system-ui,sans-serif;text-align:left;cursor:pointer;user-select:none;-webkit-user-select:none;max-width:330px;box-shadow:0 16px 40px rgba(0,0,0,.55);transition:transform .16s ease,border-color .16s ease}
.wrap:hover{transform:translateY(-2px);border-color:rgba(125,170,255,.88)}.wrap:active{transform:translateY(0)}.wrap:focus-visible{outline:2px solid #8fb0ff;outline-offset:3px}.wrap:disabled{cursor:progress}.wrap.ok{border-color:rgba(52,211,153,.68)}.wrap.err{border-color:rgba(248,113,113,.68)}
.ic{width:34px;height:34px;flex:0 0 auto;border-radius:11px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#38bdf8,#6d8dff);color:#0b1224;box-shadow:0 5px 14px rgba(56,189,248,.32)}.ic svg{width:18px;height:18px;display:block}.wrap.ok .ic{background:linear-gradient(135deg,#34d399,#22d3ee)}.wrap.err .ic{background:linear-gradient(135deg,#fb7185,#f87171);color:#2a0b0b}
.txt{min-width:0;display:flex;flex-direction:column;gap:2px}.top{display:flex;align-items:center;gap:7px;white-space:nowrap}.ttl{font-size:13px;font-weight:600;color:#f6f8ff;letter-spacing:.2px}.wrap.err .ttl{color:#fecaca}.count{font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;background:rgba(124,150,255,.2);border:1px solid rgba(124,150,255,.32);color:#cbd9ff}.wrap.ok .count,.wrap.err .count{display:none}.sub{font-size:11px;color:#9daac8;max-width:232px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spin{width:16px;height:16px;border-radius:50%;border:2px solid rgba(11,18,36,.25);border-top-color:#0b1224;display:block;animation:jk-gspin .8s linear infinite}@keyframes jk-gspin{to{transform:rotate(360deg)}}
.pick{pointer-events:auto;width:318px;max-width:min(318px,calc(100vw - 44px));box-sizing:border-box;border:1px solid rgba(124,150,255,.45);border-radius:16px;background:rgba(13,17,31,.96);color:#eef2ff;box-shadow:0 18px 46px rgba(0,0,0,.6);padding:12px;font:400 13px/1.4 "Microsoft YaHei UI","PingFang SC","Segoe UI",system-ui,sans-serif}.ph{display:flex;align-items:center;gap:8px;margin-bottom:9px}.ptitle{flex:1;min-width:0;font-size:12px;color:#cbd9ff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pall,.pcancel,.pgo{appearance:none;-webkit-appearance:none;border-radius:9px;border:1px solid rgba(124,150,255,.36);background:rgba(124,150,255,.14);color:#dfe8ff;font:500 12px/1 "Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;padding:6px 10px;cursor:pointer;white-space:nowrap}.pgo{border-color:rgba(56,189,248,.55);background:linear-gradient(135deg,#38bdf8,#6d8dff);color:#071022;font-weight:600}.pgo:disabled{opacity:.45;cursor:not-allowed}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:7px;max-height:236px;overflow:auto;padding-right:2px;margin-bottom:10px}.thumb{position:relative;appearance:none;-webkit-appearance:none;padding:0;margin:0;border:2px solid transparent;border-radius:9px;background:#0b1020;cursor:pointer;overflow:hidden;aspect-ratio:1/1;display:block;opacity:.55;outline:none}.thumb img{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}.thumb.on{opacity:1;border-color:#7aa2ff;box-shadow:0 0 0 2px rgba(122,162,255,.25)}
.thumb .num{position:absolute;left:4px;bottom:4px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:rgba(6,10,24,.8);color:#dfe8ff;font:600 10px/16px system-ui,sans-serif;text-align:center;pointer-events:none}.thumb .tick{position:absolute;right:4px;top:4px;width:14px;height:14px;border-radius:50%;border:2px solid #dfe8ff;background:rgba(6,10,24,.6);pointer-events:none}.thumb.on .tick{background:#5b8cff;border-color:#5b8cff;box-shadow:inset 0 0 0 2px #0b1020}.pf{display:flex;align-items:center;justify-content:flex-end;gap:8px}
@media (prefers-reduced-motion:reduce){.wrap{transition:none}.spin{animation:none}}
`
  let H, DOCK, PICK, GRID, PTITLE, PALL, PGO, BTN, IC, TTL, COUNT, SUB
  let DATA = null, MODE = 'normal', SEL = new Set(), BUSY = false, TIMER = null, PROBE_ID = '', LAST_FULL = 0, SIG = '', STARTED = false, PROBING = false

  function mk(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n }
  function on(el, fn) { el.addEventListener('click', (ev) => { try { ev.preventDefault(); ev.stopPropagation() } catch (_) {} fn(ev) }) }

  function setIcon(kind) {
    if (!IC) return
    while (IC.firstChild) IC.removeChild(IC.firstChild)
    if (kind === 'busy') return void IC.appendChild(mk('span', 'spin'))
    const svg = document.createElementNS(SVG_NS, 'svg')
    for (const [k, v] of [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2.2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v)
    const ds = kind === 'ok' ? ['m5 12.5 4.5 4.5L19 7.5'] : kind === 'err' ? ['M12 7v6', 'M12 17.2v.2'] : ['M12 4v10', 'm8 10 4 4 4-4', 'M5 19h14']
    for (const d of ds) {
      const path = document.createElementNS(SVG_NS, 'path')
      path.setAttribute('d', d)
      svg.appendChild(path)
    }
    IC.appendChild(svg)
  }

  function mount() {
    if (H && H.isConnected) return true
    const root = document.body || document.documentElement
    if (!root) return false
    if (!H) {
      const host = document.createElement('div')
      host.id = HOST_ID
      host.setAttribute('data-jukan-gallery', 'hidden')
      for (const [k, v] of [['all', 'initial'], ['position', 'fixed'], ['right', '22px'], ['bottom', '92px'], ['z-index', '2147483646'], ['display', 'none'], ['width', 'auto'], ['height', 'auto'], ['margin', '0'], ['padding', '0'], ['pointer-events', 'none']]) host.style.setProperty(k, v, 'important')
      const shadow = host.attachShadow({ mode: 'closed' })
      try {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(CSS)
        shadow.adoptedStyleSheets = [sheet]
      } catch (_) {
        try {
          const st = document.createElement('style')
          st.textContent = CSS
          shadow.appendChild(st)
        } catch (_) {}
      }
      const dock = mk('div', 'dock')
      const btn = mk('button', 'wrap')
      const ic = mk('span', 'ic')
      const ttl = mk('span', 'ttl', '下载原图')
      const count = mk('span', 'count', '')
      const sub = mk('span', 'sub', '')
      btn.type = 'button'
      ic.setAttribute('aria-hidden', 'true')
      const txt = mk('span', 'txt')
      const top = mk('span', 'top')
      top.append(ttl, count)
      txt.append(top, sub)
      btn.append(ic, txt)
      on(btn, () => onMain())
      dock.appendChild(btn)
      shadow.appendChild(dock)
      const stop = (ev) => {
        try { ev.stopPropagation() } catch (_) {}
      }
      for (const evName of ['pointerdown', 'mousedown', 'mouseup', 'dblclick', 'contextmenu']) host.addEventListener(evName, stop)
      H = host; DOCK = dock; BTN = btn; IC = ic; TTL = ttl; COUNT = count; SUB = sub
    }
    try { root.appendChild(H) } catch (_) { return false }
    return true
  }

  function show(v) { if (H) H.style.setProperty('display', v ? 'block' : 'none', 'important') }
  function hide() { show(false); if (H) H.setAttribute('data-jukan-gallery', 'hidden'); SIG = '' }
  function removePick() { if (PICK && PICK.parentNode) PICK.parentNode.removeChild(PICK); PICK = GRID = PTITLE = PALL = PGO = null; MODE = 'normal' }
  function currentId() {
    const m = /\/(?:note|video)\/(\d+)/.exec(String(location.href || ''))
    if (m) return m[1]
    try { const mid = new URLSearchParams(location.search).get('modal_id'); if (mid && /^\d+$/.test(mid)) return mid } catch (_) {}
    return ''
  }
  function sigOf(d) { return [d.id || 'page', d.images.length, d.images.join(','), d.title, d.author].join('|') }
  function clearTimer() { if (TIMER) { clearTimeout(TIMER); TIMER = null } }

  function renderNormal() {
    removePick()
    if (!DATA) return hide()
    if (!mount()) return
    clearTimer()
    BUSY = false
    const n = DATA.images.length
    SIG = sigOf(DATA)
    BTN.disabled = false
    BTN.className = 'wrap'
    BTN.title = '下载当前图文原图（无水印）'
    BTN.setAttribute('aria-label', '下载当前图文 ' + n + ' 张无水印原图')
    setIcon('down')
    TTL.textContent = '下载原图'
    COUNT.textContent = n + ' 张'
    const a = String(DATA.author || '').trim()
    const t = String(DATA.title || '').trim()
    SUB.textContent = DATA.id ? ([a, t].filter(Boolean).join(' · ') || '无水印原图 · 保存到本地') : (t || '页面图片 · 支持挑选下载')
    H.setAttribute('data-jukan-gallery', 'ready')
    H.setAttribute('data-count', String(n))
    H.title = ''
    show(true)
  }

  function syncPick() {
    const total = DATA ? DATA.images.length : 0
    const k = SEL.size
    if (PTITLE) PTITLE.textContent = '已选 ' + k + ' / ' + total + ' 张'
    if (PALL) PALL.textContent = k === total ? '全不选' : '全选'
    if (GRID) {
      for (let i = 0; i < GRID.children.length; i++) {
        const on = SEL.has(i)
        GRID.children[i].classList.toggle('on', on)
        GRID.children[i].setAttribute('aria-pressed', on ? 'true' : 'false')
      }
    }
    if (PGO) {
      PGO.textContent = '下载所选（' + k + ' 张）'
      PGO.disabled = k === 0
    }
  }

  function openPicker(keep) {
    if (!DATA || BUSY || !mount()) return
    clearTimer()
    const prev = keep ? new Set(SEL) : null
    removePick()
    const imgs = DATA.images
    SEL = keep && prev ? new Set([...prev].filter((i) => i < imgs.length)) : new Set(imgs.map((_, i) => i))
    const pick = mk('div', 'pick')
    const ph = mk('div', 'ph')
    const pt = mk('span', 'ptitle')
    const all = mk('button', 'pall')
    all.type = 'button'
    on(all, () => {
      if (SEL.size === imgs.length) SEL.clear()
      else for (let i = 0; i < imgs.length; i++) SEL.add(i)
      syncPick()
    })
    ph.append(pt, all)
    const grid = mk('div', 'grid')
    imgs.forEach((src, i) => {
      const b = mk('button', 'thumb')
      b.type = 'button'
      b.title = '第 ' + (i + 1) + ' 张：点击选择或取消'
      b.setAttribute('aria-label', '第 ' + (i + 1) + ' 张')
      const im = document.createElement('img')
      im.alt = ''
      im.loading = 'lazy'
      im.decoding = 'async'
      im.draggable = false
      im.src = src
      b.append(im, mk('span', 'num', String(i + 1)), mk('span', 'tick'))
      on(b, () => {
        if (SEL.has(i)) SEL.delete(i)
        else SEL.add(i)
        syncPick()
      })
      grid.append(b)
    })
    const pf = mk('div', 'pf')
    const go = mk('button', 'pgo')
    go.type = 'button'
    const cancel = mk('button', 'pcancel', '取消')
    cancel.type = 'button'
    on(cancel, () => renderNormal())
    on(go, () => confirmPick())
    pf.append(go, cancel)
    pick.append(ph, grid, pf)
    DOCK.insertBefore(pick, BTN)
    PICK = pick; GRID = grid; PTITLE = pt; PALL = all; PGO = go
    MODE = 'pick'
    syncPick()
    BTN.className = 'wrap'
    BTN.disabled = false
    BTN.title = '收起选图面板'
    BTN.setAttribute('aria-label', '收起选图面板')
    setIcon('down')
    TTL.textContent = '选择图片'
    COUNT.textContent = imgs.length + ' 张'
    SUB.textContent = '点缩略图挑选要下载的图片'
    H.setAttribute('data-jukan-gallery', 'pick')
    H.setAttribute('data-count', String(imgs.length))
    show(true)
  }

  function confirmPick() {
    if (BUSY || !DATA || !SEL.size) return
    const idx = [...SEL].sort((a, b) => a - b)
    removePick()
    download(idx)
  }

  function onMain() {
    if (BUSY || !DATA) return
    if (MODE === 'pick') renderNormal()
    else if (DATA.images.length > 1) openPicker(false)
    else download(null)
  }

  function finish(res) {
    removePick()
    BUSY = false
    if (!mount()) return
    if (!res || typeof res !== 'object') res = { ok: false, error: { message: '下载失败' } }
    const schedule = (ms) => {
      clearTimer()
      TIMER = setTimeout(() => {
        TIMER = null
        renderNormal()
      }, ms)
    }
    if (res.ok) {
      const d = res.data || {}
      const saved = Number(d.saved) || 0
      const total = Number(d.total) || saved
      const fails = d.failed && d.failed.length ? d.failed.length : 0
      const dir = String(d.dir || '')
      BTN.disabled = false
      BTN.className = fails ? 'wrap err' : 'wrap ok'
      BTN.title = dir || '保存完成'
      setIcon(fails ? 'err' : 'ok')
      TTL.textContent = fails ? '已保存 ' + saved + '/' + total + ' 张' : '已保存 ' + saved + ' 张原图'
      COUNT.textContent = ''
      SUB.textContent = fails ? fails + ' 张失败，详见运行日志' : dir ? '已保存到：' + dir : '保存完成'
      H.setAttribute('data-jukan-gallery', fails ? 'err' : 'ok')
      H.title = dir
      show(true)
      schedule(4500)
    } else {
      const msg = String((res.error && res.error.message) || '下载失败')
      BTN.disabled = false
      BTN.className = 'wrap err'
      BTN.title = msg
      setIcon('err')
      TTL.textContent = '下载失败'
      COUNT.textContent = ''
      SUB.textContent = msg.slice(0, 160)
      H.setAttribute('data-jukan-gallery', 'err')
      H.title = msg
      show(true)
      schedule(5200)
    }
  }

  async function download(indices) {
    if (BUSY || !DATA || !mount()) return
    removePick()
    BUSY = true
    clearTimer()
    const n = DATA.images.length
    BTN.disabled = true
    BTN.className = 'wrap busy'
    BTN.title = '正在保存无水印原图…'
    setIcon('busy')
    TTL.textContent = '正在保存…'
    COUNT.textContent = n + ' 张'
    SUB.textContent = indices && indices.length < n ? '正在下载所选的 ' + indices.length + ' 张原图' : '正在按原图地址下载，请稍候'
    H.setAttribute('data-jukan-gallery', 'busy')
    H.setAttribute('data-count', String(n))
    let res = null
    try {
      res = await ipcRenderer.invoke('agent:gallery-download', indices && indices.length ? { indices } : {})
    } catch (e) {
      res = { ok: false, error: { message: String((e && e.message) || e) } }
    }
    finish(res)
  }

  async function extract(fast) {
    try {
      const raw = await webFrame.executeJavaScript('(' + bundle.probe + ')(' + (fast ? 'true' : 'false') + ')')
      if (typeof raw === 'string') {
        try { return JSON.parse(raw) } catch (_) { return null }
      }
      return raw && typeof raw === 'object' ? raw : null
    } catch (_) {
      return null
    }
  }

  async function probe() {
    if (PROBING) return
    PROBING = true
    try {
      const id = currentId()
      if (id !== PROBE_ID) {
        PROBE_ID = id
        LAST_FULL = 0
        DATA = null
        SIG = ''
        if (!BUSY && !TIMER) { removePick(); hide() }
      }
      const now = Date.now()
      const full = !LAST_FULL || (!DATA && now - LAST_FULL >= 1500)
      if (full) LAST_FULL = now
      const obj = await extract(!full)
      if (PROBE_ID !== id) return
      const oid = String((obj && obj.id) || '')
      // 作品型平台（带数字 ID）：数据 id 必须与地址上的作品 ID 一致；页面型平台：没有作品 ID 也显示
      const usable = !!(obj && obj.ok && Array.isArray(obj.images) && obj.images.length && (oid ? oid === id : !id))
      if (usable) {
        const next = { id: oid, title: String(obj.title || ''), author: String(obj.author || ''), images: obj.images }
        const sig = sigOf(next)
        DATA = next
        if (!BUSY && !TIMER && (sig !== SIG || !H || !H.isConnected)) {
          SIG = sig
          if (MODE === 'pick') openPicker(true)
          else renderNormal()
        }
      } else if (DATA) {
        DATA = null
        SIG = ''
        if (!BUSY && !TIMER) { removePick(); hide() }
      }
    } finally {
      PROBING = false
    }
  }

  function start() {
    if (STARTED) return
    STARTED = true
    probe().catch(() => {})
    setInterval(() => probe().catch(() => {}), 700)
    window.addEventListener('popstate', () => probe().catch(() => {}))
    window.addEventListener('hashchange', () => probe().catch(() => {}))
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
})()

// 每次页面加载唯一：主进程据此区分「同页状态刷新」与「重新加载/重新打开」（续播提示按加载轮次只提示一次）
const LOAD_ID = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)

let el = null
let lastJson = ''
let lastSentAt = 0
let tickTimer = null
let pendingTick = null

function collectVideos() {
  const out = []
  const walk = (doc, depth) => {
    try {
      doc.querySelectorAll('video').forEach((v) => out.push(v))
    } catch (_) {}
    if (depth <= 0) return
    try {
      doc.querySelectorAll('iframe').forEach((f) => {
        try {
          const d = f.contentDocument
          if (d) walk(d, depth - 1)
        } catch (_) {}
      })
    } catch (_) {}
  }
  walk(document, 1)
  return out
}

function isEditable() {
  const a = document.activeElement
  if (!a) return false
  const tag = String(a.tagName || '').toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || a.isContentEditable === true
}

function pick() {
  const vids = collectVideos()
  if (!vids.length) {
    el = null
    return
  }
  if (el && vids.indexOf(el) >= 0) return
  let best = null
  let bestScore = -1
  for (const v of vids) {
    let score = 0
    try {
      const r = v.getBoundingClientRect()
      const visible = r.width > 0 && r.height > 0 && v.getClientRects().length > 0
      score = (visible ? 1e6 : 0) + r.width * r.height + (v.paused ? 0 : 5e5) + (v.duration > 1 ? 1e4 : 0)
    } catch (_) {}
    if (score > bestScore) {
      bestScore = score
      best = v
    }
  }
  el = best
}

function readState() {
  pick()
  const v = el
  const base = {
    loadId: LOAD_ID,
    url: location.href,
    title: document.title,
    editable: isEditable(),
    videoCount: collectVideos().length,
  }
  if (!v) {
    return Object.assign(base, { hasVideo: false, playing: false, currentTime: 0, duration: 0, rate: 1, volume: 1, muted: false, ended: false })
  }
  const d = Number(v.duration)
  const t = Number(v.currentTime)
  return Object.assign(base, {
    hasVideo: true,
    playing: !v.paused && !v.ended,
    currentTime: Number.isFinite(t) ? Math.round(t * 100) / 100 : 0,
    duration: Number.isFinite(d) ? Math.round(d) : 0,
    rate: Number(v.playbackRate) || 1,
    volume: Math.round((Number(v.volume) || 0) * 1000) / 1000,
    muted: !!v.muted,
    ended: !!v.ended,
  })
}

function report(force) {
  const state = readState()
  const json = JSON.stringify(state)
  const now = Date.now()
  const playing = state.playing
  const due = now - lastSentAt >= 450
  if (!force && json === lastJson && !(playing && now - lastSentAt >= 1000)) return
  if (!due && !force) return
  lastJson = json
  lastSentAt = now
  try {
    ipcRenderer.send('agent:state', state)
  } catch (_) {}
}

function scheduleReport() {
  if (pendingTick) return
  pendingTick = setTimeout(() => {
    pendingTick = null
    report(false)
  }, 60)
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v))
}

/** 起播；被自动播放策略拦下时先静音起播、成功后恢复原静音态。 */
async function startPlayback(v) {
  if (!defaultMute && !explicitMute) { if (v.muted) v.muted = false; if (v.volume === 0) v.volume = 1 }
  try {
    await v.play()
  } catch (err) {
    const name = String((err && err.name) || '')
    const before = v.muted
    if (v.muted || name !== 'NotAllowedError') throw err
    v.muted = true
    try { await v.play() } finally { v.muted = before }
  }
}

function hookDom() {
  try {
    const cap = true
    for (const ev of ['play', 'playing', 'pause', 'ratechange', 'volumechange', 'ended', 'loadedmetadata', 'seeked']) {
      document.addEventListener(ev, scheduleReport, cap)
    }
    const mo = new MutationObserver(scheduleReport)
    mo.observe(document.documentElement || document, { childList: true, subtree: true })
  } catch (_) {}
}

async function init() {
  hookDom()
  report(true)
  if (tickTimer) clearInterval(tickTimer)
  tickTimer = setInterval(() => report(false), 500)
}

ipcRenderer.on('agent:cmd', async (_e, msg) => {
  if (!msg || typeof msg.id !== 'number') return
  const { id, cmd, arg } = msg
  const ok = (extra) => ipcRenderer.send('agent:result', Object.assign({ id, ok: true }, extra || {}))
  const fail = (error) => ipcRenderer.send('agent:result', { id, ok: false, error: String(error || 'ERR') })
  try {
    pick()
    const v = el
    const needsVideo = ['toggle', 'play', 'pause', 'seekTo', 'seekBy', 'rate', 'volume', 'mute'].indexOf(cmd) >= 0
    if (needsVideo && !v) return fail('当前页面未检测到视频')
    if (cmd === 'play') await startPlayback(v)
    else if (cmd === 'pause') v.pause()
    else if (cmd === 'toggle') {
      if (v.paused || v.ended) await startPlayback(v)
      else v.pause()
    } else if (cmd === 'seekTo') {
      const target = Math.max(0, Number(arg) || 0)
      v.currentTime = Number.isFinite(v.duration) ? Math.min(target, v.duration) : target
    } else if (cmd === 'seekBy') {
      const delta = Number(arg) || 0
      let next = v.currentTime + delta
      if (Number.isFinite(v.duration)) next = Math.min(next, v.duration)
      v.currentTime = Math.max(0, next)
    } else if (cmd === 'rate') {
      const r = Number(arg)
      v.playbackRate = clamp(Number.isFinite(r) ? r : 1, 0.25, 4)
    } else if (cmd === 'volume') {
      const n = Number(arg)
      v.volume = clamp(Number.isFinite(n) ? n : v.volume, 0, 1)
    } else if (cmd === 'mute') {
      explicitMute = !!arg; v.muted = !!arg
      try { webFrame.executeJavaScriptInIsolatedWorld(1004, [{ code: `window.dispatchEvent(new CustomEvent("__jukan_mute",{detail:${!!arg}}))` }]).catch(() => {}) } catch (_) {}
    } else {
      return fail('ENOTSUP')
    }
    ok()
    setTimeout(() => report(true), 40)
  } catch (err) {
    fail((err && err.message) || err)
  }
})

if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', init)
else init()
