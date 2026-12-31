/**
 * 老片画质增强（隔离世界 preload 模块，零 Node 依赖）：
 * 纯 CSS / SVG 直通增强——绝不隐藏 <video>、绝不插入覆盖 canvas、绝不改定位与层级。
 * 只对低分辨率播放中的片源施加轻量锐化与对比度/饱和度提升；高清片源保持原画。
 * 任何异常一律清除滤镜回到原画，保证优酷等复杂容器页面不会出现无画面。
 */
const NS = 'http://www.w3.org/2000/svg'
const SVG_ID = 'jukan-clarity-svg'
const FILTER_ID = 'jukan-clarity-filter'
const LEVELS = {
  off: { css: '', kernel: '' },
  soft: { css: 'contrast(1.05) saturate(1.06) brightness(1.02)', kernel: '' },
  standard: { css: 'contrast(1.07) saturate(1.08) brightness(1.02)', kernel: '0 -0.14 0 -0.14 1.56 -0.14 0 -0.14 0' },
  strong: { css: 'contrast(1.10) saturate(1.10) brightness(1.03)', kernel: '0 -0.22 0 -0.22 1.88 -0.22 0 -0.22 0' },
}

const cfg0 = window.__jukanPlayCfg || {}
let level = cfg0.clarityBoost || 'standard'
let defaultMute = !!cfg0.defaultMute, explicitMute = false, lastUnmutePlay = 0
let disabled = false
const marked = new WeakSet()

function ensureSvg(cfg) {
  if (!cfg.kernel || document.querySelector('base')) return null
  let svg = document.getElementById(SVG_ID)
  if (svg && svg.getAttribute('data-kernel') === cfg.kernel) return svg
  if (svg && svg.parentNode) svg.parentNode.removeChild(svg)
  svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('id', SVG_ID)
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-kernel', cfg.kernel)
  const defs = document.createElementNS(NS, 'defs')
  const filter = document.createElementNS(NS, 'filter')
  for (const [k, v] of [['id', FILTER_ID], ['x', '0'], ['y', '0'], ['width', '100%'], ['height', '100%'], ['color-interpolation-filters', 'sRGB']]) filter.setAttribute(k, v)
  const conv = document.createElementNS(NS, 'feConvolveMatrix')
  for (const [k, v] of [['order', '3'], ['kernelMatrix', cfg.kernel], ['divisor', '1'], ['preserveAlpha', 'true']]) conv.setAttribute(k, v)
  filter.appendChild(conv)
  defs.appendChild(filter)
  svg.appendChild(defs)
  const root = document.documentElement || document.body
  if (!root) return null
  root.appendChild(svg)
  return svg
}

function pickTarget() {
  let best = null
  let area = 0
  for (const v of document.querySelectorAll('video')) {
    if (!v.isConnected || v.readyState < 2 || !v.videoWidth || !v.videoHeight || v.paused || v.ended) continue
    const r = v.getBoundingClientRect()
    const a = r.width * r.height
    if (a <= area || a < 160 * 90) continue
    const st = getComputedStyle(v)
    if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue
    area = a
    best = v
  }
  return best
}

function isLowRes(v) {
  const r = v.getBoundingClientRect()
  return v.videoWidth <= 960 || (v.videoWidth <= 1280 && v.videoWidth < r.width * 0.85)
}

function clearAll() {
  for (const v of document.querySelectorAll('video')) {
    if (marked.has(v) || v.style.filter) {
      try { v.style.filter = '' } catch (_) {}
    }
  }
}

/** 关闭「默认静音」且用户未在软件内手动静音时，持续解除站点自带的 muted / 零音量。 */
function applyAudio() {
  if (defaultMute || explicitMute) return
  const now = Date.now()
  for (const v of document.querySelectorAll('video')) {
    if (v.paused || v.ended) continue
    let changed = false
    try {
      if (v.muted) { v.muted = false; changed = true }
      if (v.volume === 0) { v.volume = 1; changed = true }
    } catch (_) {}
    if (changed && v.paused && now - lastUnmutePlay > 1500) {
      lastUnmutePlay = now
      try { v.play().catch(() => {}) } catch (_) {}
    }
  }
}

function apply() {
  applyAudio()
  if (disabled) return
  try {
    const cfg = LEVELS[level] || LEVELS.off
    const target = cfg.css ? pickTarget() : null
    const svg = target && isLowRes(target) ? ensureSvg(cfg) : null
    const want = target && isLowRes(target) && cfg.css ? (svg && cfg.kernel ? `url(#${FILTER_ID}) ${cfg.css}` : cfg.css) : ''
    for (const v of document.querySelectorAll('video')) {
      const next = v === target ? want : ''
      if (v.style.filter !== next) {
        v.style.filter = next
        if (next) marked.add(v)
      }
    }
    if (svg && want && !String(document.getElementById(FILTER_ID)?.tagName || '').toLowerCase().includes('filter')) clearAll()
  } catch (_) {
    disabled = true
    clearAll()
  }
}

window.addEventListener('__jukan_play_cfg', (ev) => {
  const next = ev && ev.detail
  if (!next) return
  level = next.clarityBoost || 'off'
  defaultMute = !!next.defaultMute
  explicitMute = false
  disabled = false
  apply()
})
window.addEventListener('__jukan_mute', (ev) => { explicitMute = !!(ev && ev.detail); applyAudio() })

const timer = setInterval(apply, 600)
if (timer.unref) timer.unref()
apply()
