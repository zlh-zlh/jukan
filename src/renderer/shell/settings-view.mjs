/** 设置面板视图：由 schema 渲染分组卡片，修改即时保存；含素材缓存与诊断快照。 */
import { buildLogSection } from './logs-view.mjs'
import { buildUserscriptSection } from './userscripts-view.mjs'

export function createSettingsView({ h, invoke, toast, onSaved }) {
  function buildControl(item, value, schema) {
    if (item.type === 'bool') {
      const input = h('input', { type: 'checkbox', 'aria-label': item.label })
      input.checked = !!value
      input.addEventListener('change', () => saveSetting(item, input.checked, schema))
      return h('label', { class: 'switch' }, input, h('span', { class: 'slider' }))
    }
    if (item.type === 'enum' || item.type === 'startPlatform' || item.type === 'platform') {
      const sel = h('select', { 'aria-label': item.label })
      if (item.type === 'enum') {
        for (const v of item.values) sel.append(h('option', { value: v, text: v }))
      } else {
        if (item.type === 'startPlatform') sel.append(h('option', { value: 'last', text: '跟随上次' }))
        if (item.type === 'platform') sel.append(h('option', { value: '', text: '（未记录）' }))
        for (const p of statePlatforms()) sel.append(h('option', { value: p.id, text: p.name }))
      }
      sel.value = value === undefined || value === null ? item.default : value
      sel.addEventListener('change', () => saveSetting(item, sel.value, schema))
      return sel
    }
    const input = h('input', { type: 'text', 'aria-label': item.label, placeholder: item.placeholder || (item.default === '' ? '留空 = 默认' : ''), spellcheck: 'false' })
    input.value = value || ''
    input.addEventListener('change', () => saveSetting(item, input.value.trim(), schema))
    if (item.type !== 'path') return input
    const useDefault = h('button', { class: 'btn ghost small', text: '用默认', type: 'button', onclick: async () => { input.value = ''; useDefault.disabled = true; await saveSetting(item, '', schema) } })
    useDefault.disabled = !input.value.trim()
    input.addEventListener('input', () => { useDefault.disabled = !input.value.trim() })
    const pick = h('button', {
      class: 'btn ghost small',
      text: '选择…',
      type: 'button',
      'data-act': 'pick-dir',
      onclick: async () => {
        const cur = input.value.trim()
        const r = await invoke('dialog:pickDir', { title: '选择' + item.label, ...(cur ? { defaultPath: cur } : {}) })
        if (!r.ok) { toast('无法打开文件夹选择框', 'error'); return }
        if (r.data.canceled || !r.data.dir) return
        input.value = r.data.dir
        useDefault.disabled = false
        await saveSetting(item, r.data.dir, schema)
      },
    })
    return h('div', { class: 'path-ctrl' }, input, pick, useDefault)
  }

  let platforms = []
  const statePlatforms = () => platforms

  async function saveSetting(item, value, schema) {
    const res = await invoke('settings:update', { patch: { [item.key]: value } })
    if (!res.ok) return res
    onSaved(item.key, value)
    const nr = (res.data && res.data.needsRestart) || []
    if (nr.length) toast(`已保存，重启后生效：${nr.map((k) => labelOf(schema, k)).join('、')}`, 'ok')
    else toast('已保存', 'ok')
    return res
  }

  function labelOf(schema, key) {
    const item = schema.find((s) => s.key === key)
    return item ? item.label : key
  }

  function fmtBytes(n) {
    const v = Number(n) || 0
    if (v < 1024) return `${v} B`
    if (v < 1048576) return `${(v / 1024).toFixed(0)} KB`
    if (v < 1073741824) return `${(v / 1048576).toFixed(1)} MB`
    return `${(v / 1073741824).toFixed(2)} GB`
  }

  async function refreshCacheInfo(el) {
    const r = await invoke('cache:stats')
    if (!r.ok) return
    const d = r.data
    el.textContent = `上限 ${fmtBytes(d.limit)} · 当前已用 ${fmtBytes(d.bytes)}（${d.files} 个文件）\n目录：${d.dir}`
  }

  async function showDiagnostics(pre) {
    const r = await invoke('diag:snapshot')
    if (!r.ok) return
    pre.textContent = JSON.stringify(r.data, null, 2)
    pre.hidden = false
    pre.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  function render(body, data, values, bootPlatforms) {
    platforms = bootPlatforms || []
    const { schema, groups } = data
    body.replaceChildren()

    const toolbar = h(
      'div',
      { class: 'settings-toolbar' },
      h('span', { class: 'toolbar-tip' }, h('span', { class: 'tip-dot' }), '修改即时保存；标有「重启」的项在下次启动应用时生效。'),
      h('button', {
        class: 'btn ghost small',
        text: '恢复默认',
        onclick: async () => {
          const r = await invoke('settings:reset')
          if (r.ok) toast('已恢复默认设置', 'ok')
        },
      })
    )
    body.append(toolbar)

    for (const g of groups) {
      const items = schema.filter((it) => it.group === g.id && !it.hidden)
      if (!items.length) continue
      const card = h('div', { class: 'group-card' })
      for (const item of items) {
        const info = h(
          'div',
          { class: 'set-info' },
          h('div', { class: 'set-label' }, item.label, item.restart ? h('span', { class: 'set-badge', text: '重启' }) : null),
          h('div', { class: 'set-desc', text: item.desc || '' })
        )
        card.append(h('div', { class: 'set-row', 'data-key': item.key }, info, h('div', { class: 'set-ctrl' }, buildControl(item, values[item.key], schema))))
      }
      body.append(h('section', { class: 'settings-group' }, h('h3', { text: g.label }), card))
    }

    // 素材缓存
    const cacheInfo = h('div', { class: 'set-desc cache-desc', text: '读取中…' })
    body.append(
      h('section', { class: 'settings-group' },
        h('h3', { text: '素材缓存' }),
        h('div', { class: 'group-card' },
          h('div', { class: 'set-row' },
            h('div', { class: 'set-info' }, h('div', { class: 'set-label', text: '本地素材缓存' }), cacheInfo),
            h('div', { class: 'set-ctrl log-btns' },
              h('button', { class: 'btn ghost small', text: '刷新', onclick: () => refreshCacheInfo(cacheInfo) }),
              h('button', {
                class: 'btn ghost small',
                text: '清除缓存',
                onclick: async () => {
                  const r = await invoke('cache:clear')
                  if (r.ok) { toast('已清除素材缓存', 'ok'); refreshCacheInfo(cacheInfo) }
                },
              })
            )
          )
        )
      )
    )
    refreshCacheInfo(cacheInfo)

    // 图文原图下载（本地能力：按作品保存无水印原图，目录在「通用 → 原图下载目录」设置）
    const galInfo = h('div', { class: 'set-desc cache-desc', text: '读取中…' })
    const refreshGalInfo = async () => {
      const r = await invoke('gallery:info')
      if (!r.ok) return
      galInfo.textContent = `当前保存目录：${r.data.dir}${r.data.custom ? '' : '（默认）'}`
    }
    const pickGalleryDir = async () => {
      const cur = await invoke('gallery:info')
      const r = await invoke('dialog:pickDir', { title: '选择原图保存位置', ...(cur.ok && cur.data.dir ? { defaultPath: cur.data.dir } : {}) })
      if (!r.ok) { toast('无法打开文件夹选择框', 'error'); return }
      if (r.data.canceled || !r.data.dir) return
      const dd = schema.find((s) => s.key === 'downloadDir')
      if (!dd) return
      const sv = await saveSetting(dd, r.data.dir, schema)
      if (!sv || !sv.ok) return
      const inp = body.querySelector('[data-key="downloadDir"] input[type="text"]')
      if (inp) { inp.value = r.data.dir; inp.dispatchEvent(new Event('input', { bubbles: true })) }
      refreshGalInfo()
    }
    body.append(
      h('section', { class: 'settings-group' },
        h('h3', { text: '图文原图下载' }),
        h('div', { class: 'group-card' },
          h('div', { class: 'set-row' },
            h('div', { class: 'set-info' },
              h('div', { class: 'set-label', text: '无水印原图下载' }),
              galInfo,
              h('div', { class: 'set-desc', text: '在支持图文的平台（抖音图文作品、哔哩哔哩评论区图片与专栏/动态正文图）打开页面后，右下角会出现悬浮下载框：多张图可点缩略图挑选，再保存到按作品分的文件夹；点「选择保存位置…」或到「通用 → 原图下载目录」可更改保存文件夹。' })
            ),
            h('div', { class: 'set-ctrl log-btns' },
              h('button', { class: 'btn ghost small', text: '刷新', onclick: refreshGalInfo }),
              h('button', { class: 'btn ghost small', text: '选择保存位置…', type: 'button', 'data-act': 'pick-gallery-dir', onclick: () => pickGalleryDir() }),
              h('button', {
                class: 'btn ghost small',
                text: '打开下载目录',
                onclick: async () => {
                  const r = await invoke('gallery:openDir')
                  if (r.ok) toast(r.data.opened ? '已打开下载目录' : '无法打开下载目录', r.data.opened ? 'ok' : 'error')
                },
              })
            )
          )
        )
      )
    )
    refreshGalInfo()

    body.append(buildUserscriptSection({ h, invoke, toast }))
    body.append(buildLogSection({ h, invoke, toast }))

    // 诊断
    const diagPre = h('pre', { class: 'diag', hidden: true })
    body.append(
      h('section', { class: 'settings-group' },
        h('h3', { text: '诊断' }),
        h('div', { class: 'group-card' },
          h('div', { class: 'set-row' },
            h('div', { class: 'set-info' },
              h('div', { class: 'set-label', text: '诊断快照' }),
              h('div', { class: 'set-desc', text: '版本 / 启动参数 / 注册表自检 / 热键冲突 / 仓储条数 / 最近日志' })
            ),
            h('div', { class: 'set-ctrl' }, h('button', { class: 'btn ghost small', text: '查看', onclick: () => showDiagnostics(diagPre) }))
          ),
          diagPre
        )
      )
    )
  }

  return { render }
}
