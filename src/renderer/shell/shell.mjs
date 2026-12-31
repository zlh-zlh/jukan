/* 壳层逻辑：只通过 window.hub 契约通信；平台视图由主进程排版，不归这里管。 */
import { h, platformAvatar, fmtTime, relTime } from './ui-dom.mjs'
import { createSettingsView } from './settings-view.mjs'
import { createFavoritesView } from './favorites-view.mjs'

const $ = (sel) => document.querySelector(sel)
const hub = window.hub

const TOPICS = [
  'platform.state',
  'platform.activated',
  'media.state',
  'media.ended',
  'settings.changed',
  'surface.changed',
  'window.state',
  'library.changed',
  'ui.toast',
  'ui.panel',
]

const state = {
  boot: null,
  platforms: new Map(),
  activeId: null,
  platform: {},
  media: {},
  win: { maximized: false, topmost: false },
  settings: null,
  settingsValues: {},
  panel: null,
  lib: { history: [] },
  libTimer: null,
}

function toast(text, kind = 'info') {
  const box = $('#toasts')
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status', text })
  box.append(el)
  setTimeout(() => {
    el.classList.add('out')
    setTimeout(() => el.remove(), 220)
  }, 2800)
}

async function invoke(channel, payload) {
  const res = await hub.invoke(channel, payload)
  if (!res || !res.ok) {
    const msg = (res && res.error && res.error.message) || '操作失败'
    toast(msg, 'error')
    return { ok: false, error: res && res.error }
  }
  return { ok: true, data: res.data }
}

const settingsView = createSettingsView({
  h,
  invoke,
  toast,
  onSaved: (key, value) => {
    state.settingsValues[key] = value
  },
})

const favoritesView = createFavoritesView({
  h,
  invoke,
  toast,
  platformAvatar,
  fmtTime,
  relTime,
  platformOf: (id) => state.platforms.get(id) || null,
  paintBrand,
  historyRow: (item) => historyRow(item),
})

async function toggleFavorite() {
  const r = await invoke('favorites:addCurrent')
  if (r.ok) {
    toast(r.data.action === 'added' ? `已收藏到「${r.data.category}」` : '已取消收藏', 'ok')
    if (state.activeId === 'favorites') await refreshLibrary()
  }
}

/* ---------- 顶栏页签 ---------- */

// CSP style-src 'self' 禁止行内样式；平台品牌色由构造样式表（CSSOM）注入，不产生 style 属性
let brandSheet = null
const brandSeen = new Set()
try {
  brandSheet = new CSSStyleSheet()
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, brandSheet]
} catch (_) {
  brandSheet = null
}
function paintBrand(p) {
  if (!brandSheet || !p || !p.brand || brandSeen.has(p.id)) return
  if (!/^[a-z0-9_-]+$/i.test(p.id) || !/^#[0-9a-fA-F]{3,8}$/.test(p.brand)) return
  try {
    brandSheet.insertRule(`.tab-dot[data-brand="${p.id}"]{background:${p.brand}}`, brandSheet.cssRules.length)
    brandSheet.insertRule(`.tab[data-id="${p.id}"]{--brand:${p.brand}}`, brandSheet.cssRules.length)
    brandSheet.insertRule(`.avatar-wrap[data-brand="${p.id}"] .avatar-mono{background:${p.brand}}`, brandSheet.cssRules.length)
    brandSeen.add(p.id)
  } catch (_) {}
}

function renderTabs() {
  const nav = $('#tabs')
  nav.replaceChildren()
  for (const p of state.boot ? state.boot.platforms : []) {
    paintBrand(p)
    const active = p.id === state.activeId
    const avatar = platformAvatar(p, 'tab-avatar avatar-wrap')
    avatar.append(h('span', { class: 'tab-dot', 'data-brand': p.id, 'aria-hidden': 'true' }))
    const tab = h(
      'button',
      {
        class: `tab${active ? ' active' : ''}`,
        title: p.name,
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
        'data-id': p.id,
        onclick: () => switchPlatform(p.id),
      },
      avatar,
      h('span', { class: 'tab-name', text: p.name })
    )
    nav.append(tab)
  }
  const favActive = state.activeId === 'favorites'
  nav.append(h(
    'button',
    {
      class: `tab fav-tab${favActive ? ' active' : ''}`,
      title: '收藏',
      role: 'tab',
      'aria-selected': favActive ? 'true' : 'false',
      'data-id': 'favorites',
      onclick: () => switchPlatform('favorites'),
    },
    h('span', { class: 'tab-fav-ico', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3.2 2.7 5.6 6.1.9-4.4 4.3 1.1 6-5.5-2.9-5.5 2.9 1.1-6-4.4-4.3 6.1-.9z"/></svg>' }),
    h('span', { class: 'tab-name', text: '收藏' })
  ))
  const activeTab = nav.querySelector('.tab.active')
  if (activeTab) activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

async function switchPlatform(id) {
  if (id === state.activeId) return
  const r = await invoke('platform:switch', { id })
  if (!r.ok) return
  state.activeId = id
  state.platform = r.data
  state.media = {}
  renderTabs()
  updateStatus()
  syncPanelChrome()
}

function updateStatus() {
  const hint = $('#hintSub')
  if (hint) {
    const p = state.platform || {}
    hint.textContent = state.activeId ? `${p.title || ''}  ${p.url || ''}`.trim() : '多平台汇聚 · 一站观看'
  }
  // 平台视图首次打开前不挂载（避免露黑底），壳层显示品牌加载卡片；视图挂上后覆盖舞台
  const active = !!state.activeId
  const attached = !!(state.platform && state.platform.attached)
  const stageHint = document.querySelector('.stage-hint')
  if (stageHint) stageHint.hidden = active
  const favView = $('#favoritesView')
  if (favView) {
    const onFav = state.activeId === 'favorites'
    favView.hidden = !onFav
    if (onFav) favoritesView.render(favView, state.lib)
  }
  const box = $('#stageLoading')
  if (box) {
    const show = active && state.activeId !== 'favorites' && !attached
    box.hidden = !show
    if (show) {
      const pname = (state.platforms.get(state.activeId) || {}).name || ''
      $('#loadingTitle').textContent = pname ? `正在打开 ${pname}` : '正在打开页面'
      $('#loadingSub').textContent = (state.platform && state.platform.loading) ? '正在加载页面资源，马上就绪…' : '正在准备页面视图…'
    }
  }
}

async function doSearch() {
  const input = $('#q')
  const q = input.value.trim()
  if (!q) {
    input.focus()
    return
  }
  if (!state.activeId) return toast('先切到一个平台', 'error')
  const r = await invoke('nav:search', { query: q })
  if (r.ok) input.blur()
}

/* ---------- 面板：设置 / 观看记录 ---------- */

function syncPanelChrome() {
  $('#btnFav').classList.toggle('active', state.activeId === 'favorites')
  $('#btnSettings').classList.toggle('active', state.panel === 'settings')
  $('#btnLibrary').classList.toggle('active', state.panel === 'library')
  $('#btnTop').classList.toggle('active', !!state.win.topmost)
  $('#btnMax').classList.toggle('is-max', !!state.win.maximized)
}

async function openPanel(name) {
  state.panel = name
  $('#panel').hidden = false
  $('#panelTitle').textContent = name === 'settings' ? '设置' : '观看记录'
  syncPanelChrome()
  for (const tab of document.querySelectorAll('.ptab')) {
    const on = tab.dataset.panel === name
    tab.classList.toggle('active', on)
    tab.setAttribute('aria-selected', on ? 'true' : 'false')
  }
  await invoke('surface:panel', { open: true })
  if (name === 'settings') await refreshSettings()
  else await refreshLibrary()
}

function closePanel() {
  if (!state.panel) return
  state.panel = null
  $('#panel').hidden = true
  syncPanelChrome()
  invoke('surface:panel', { open: false })
}

async function refreshSettings() {
  const r = await invoke('settings:get')
  if (!r.ok) return
  state.settings = { schema: r.data.schema, groups: r.data.groups }
  state.settingsValues = { ...r.data.values }
  if (state.panel === 'settings') renderSettings()
}

function renderSettings() {
  if (!state.settings) return
  settingsView.render($('#panelBody'), state.settings, state.settingsValues, state.boot ? state.boot.platforms : [])
}

async function refreshLibrary() {
  const r = await invoke('library:get')
  if (!r.ok) return
  state.lib = r.data
  if (state.panel === 'library') renderLibrary()
  if (state.activeId === 'favorites') favoritesView.render($('#favoritesView'), state.lib)
}

function platformOf(id) {
  return state.platforms.get(id) || null
}

function historyRow(item) {
  const p = platformOf(item.platform) || { id: item.platform, name: item.platform }
  paintBrand(p)
  const avatar = platformAvatar({ ...p, id: item.platform, name: p.name || item.platform }, 'lib-avatar avatar-wrap')
  const prog = item.d ? `${fmtTime(item.t)} / ${fmtTime(item.d)}` : fmtTime(item.t)
  const meta = h('div', { class: 'lib-meta' },
    h('span', { class: 'lib-plat', text: p.name || item.platform }),
    h('span', { class: 'lib-sep', text: '·' }),
    h('span', { text: `进度 ${prog}` }),
    h('span', { class: 'lib-sep', text: '·' }),
    h('span', { text: relTime(item.updatedAt) })
  )
  const mainChildren = [h('div', { class: 'lib-title', text: item.title || item.url }), meta]
  if (item.d > 0) {
    const ratio = Math.max(0, Math.min(1, Number(item.t || 0) / Number(item.d)))
    mainChildren.push(h('progress', { class: 'lib-progress', value: ratio.toFixed(4), max: '1' }))
  }
  const actions = h('div', { class: 'set-ctrl lib-actions' },
    h('button', { class: 'btn primary small', text: '继续', onclick: async () => { const r = await invoke('library:open', { key: item.key }); if (r.ok) toast('已打开', 'ok') } }),
    h('button', {
      class: 'btn ghost small danger-hover',
      text: '移除',
      onclick: async () => {
        const r = await invoke('library:removeHistory', { key: item.key })
        if (r.ok) refreshLibrary()
      },
    })
  )
  return h('div', { class: 'lib-row' }, avatar, h('div', { class: 'lib-main' }, mainChildren), actions)
}

function renderLibrary() {
  const body = $('#panelBody')
  body.replaceChildren()
  const { history } = state.lib
  body.append(h('div', { class: 'lib-toolbar' },
    h('span', { class: 'toolbar-tip' }, h('span', { class: 'tip-dot' }), '播放超过 1 秒后自动记录进度（每 5 秒落盘一次）'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn ghost small', text: '刷新', onclick: refreshLibrary }),
    history.length ? h('button', { class: 'btn ghost small danger-hover', text: '清空', onclick: async () => { const r = await invoke('library:clearHistory'); if (r.ok) refreshLibrary() } }) : null
  ))
  const hs = h('section', { class: 'lib-section' })
  if (!history.length) {
    hs.append(h('div', { class: 'lib-empty' },
      h('img', { class: 'empty-logo', src: './brand/logo.svg', alt: '', 'aria-hidden': 'true' }),
      h('div', { class: 'empty-title', text: '还没有观看记录' }),
      h('div', { class: 'lib-empty-sub', text: '打开任意平台的视频播放一会儿，这里会自动帮你记住进度。' })
    ))
  } else {
    for (const it of history) hs.append(historyRow(it))
  }
  body.append(hs)
}

/* ---------- 事件 ---------- */

function onEvent(topic, data) {
  switch (topic) {
    case 'platform.state':
      state.platform = data
      if (data.activeId && data.activeId !== state.activeId) {
        if (state.panel) closePanel()
        state.activeId = data.activeId
        renderTabs()
      }
      updateStatus()
      syncPanelChrome()
      break
    case 'platform.activated':
      if (data.activeId !== state.activeId && state.panel) closePanel()
      state.platform = data
      state.activeId = data.activeId
      state.media = {}
      renderTabs()
      updateStatus()
      syncPanelChrome()
      break
    case 'media.state':
      state.media = data
      break
    case 'window.state':
      state.win = { ...state.win, ...data }
      $('#btnTop').setAttribute('aria-pressed', state.win.topmost ? 'true' : 'false')
      $('#btnMax').setAttribute('aria-label', state.win.maximized ? '还原' : '最大化')
      $('#btnMax').title = state.win.maximized ? '还原' : '最大化'
      syncPanelChrome()
      break
    case 'ui.toast':
      toast(data.text, data.kind || 'info')
      break
    case 'ui.panel':
      if (data && (data.name === 'settings' || data.name === 'library')) openPanel(data.name)
      break
    case 'library.changed':
      if (state.panel === 'library' || state.activeId === 'favorites') {
        clearTimeout(state.libTimer)
        state.libTimer = setTimeout(refreshLibrary, 300)
      }
      break
    case 'settings.changed':
      if (state.panel === 'settings') refreshSettings()
      break
    default:
      break
  }
}

/* ---------- 绑定与启动 ---------- */

function bindUi() {
  $('#btnSearch').addEventListener('click', doSearch)
  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch()
    if (e.key === 'Escape') $('#q').blur()
  })
  $('#btnSettings').addEventListener('click', () => (state.panel === 'settings' ? closePanel() : openPanel('settings')))
  $('#btnLibrary').addEventListener('click', () => (state.panel === 'library' ? closePanel() : openPanel('library')))
  $('#btnFav').addEventListener('click', toggleFavorite)
  $('#btnPanelClose').addEventListener('click', closePanel)
  for (const tab of document.querySelectorAll('.ptab')) {
    tab.addEventListener('click', () => (state.panel === tab.dataset.panel ? closePanel() : openPanel(tab.dataset.panel)))
  }
  $('#btnTop').addEventListener('click', async () => {
    const next = !state.win.topmost
    const r = await invoke('window:setTopmost', { topmost: next })
    if (r.ok) {
      state.win.topmost = r.data.topmost
      $('#btnTop').setAttribute('aria-pressed', state.win.topmost ? 'true' : 'false')
      syncPanelChrome()
      toast(state.win.topmost ? '主窗已置顶' : '已取消置顶')
    }
  })
  $('#btnMin').addEventListener('click', () => invoke('window:minimize'))
  $('#btnMax').addEventListener('click', async () => {
    const r = await invoke('window:maximize')
    if (r.ok) {
      state.win.maximized = r.data.maximized
      $('#btnMax').classList.toggle('is-max', !!state.win.maximized)
      $('#btnMax').setAttribute('aria-label', state.win.maximized ? '还原' : '最大化')
    }
  })
  $('#btnClose').addEventListener('click', () => invoke('window:close'))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.panel) closePanel()
    const tag = (e.target && e.target.tagName) || ''
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) {
      e.preventDefault()
      toggleFavorite()
    }
  })
}

export async function boot() {
  bindUi()
  const res = await hub.invoke('app:boot')
  if (!res.ok) {
    toast(`启动数据获取失败：${(res.error && res.error.message) || ''}`, 'error')
    return
  }
  const b = res.data
  state.boot = b
  for (const p of b.platforms) state.platforms.set(p.id, p)
  state.settings = { schema: b.settings.schema, groups: b.settings.groups }
  state.settingsValues = { ...b.settings.values }
  state.activeId = b.platform.activeId || null
  state.platform = b.platform
  state.lib = {
    history: b.history || [],
    favorites: b.favorites || [],
    categories: b.favoriteCategories || [],
    historyTtlDays: b.historyTtlDays || 7,
  }
  state.win = { maximized: !!(b.window && b.window.maximized), topmost: !!(b.window && b.window.topmost) }
  renderTabs()
  updateStatus()
  syncPanelChrome()
  await hub.subscribe(TOPICS, onEvent)
}

boot().catch((e) => {
  console.error(e)
  toast(`初始化失败：${(e && e.message) || e}`, 'error')
})
