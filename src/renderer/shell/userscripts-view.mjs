/** 设置面板 → 用户脚本（类油猴）：安装 .user.js、启停、删除、检查更新；只经 window.hub 契约。 */
import { relTime } from './ui-dom.mjs'

export function buildUserscriptSection({ h, invoke, toast }) {
  const meta = h('div', { class: 'set-desc', id: 'usMeta', text: '读取中…' })
  const list = h('div', { class: 'us-list', id: 'usList' })
  const input = h('input', {
    id: 'usInstallUrl',
    type: 'url',
    placeholder: '粘贴脚本地址（.user.js 直链，如 Greasy Fork 的「安装此脚本」链接）',
    'aria-label': '用户脚本地址',
    spellcheck: 'false',
    autocomplete: 'off',
  })
  const installBtn = h('button', { id: 'usInstallBtn', class: 'btn primary small', text: '安装' })
  const checkBtn = h('button', { id: 'usCheckBtn', class: 'btn ghost small', text: '检查更新' })
  const importBtn = h('button', { id: 'usImportBtn', class: 'btn ghost small', text: '从文件导入' })
  const refreshBtn = h('button', { class: 'btn ghost small', text: '刷新' })

  function rowOf(s) {
    const title = h(
      'div',
      { class: 'us-title' },
      h('span', { class: 'us-name', text: s.name }),
      h('span', { class: 'us-ver', text: `v${s.version || '0'}` }),
      s.enabled ? null : h('span', { class: 'us-badge off', text: '已停用' }),
      s.lastError ? h('span', { class: 'us-badge err', text: '更新失败', title: s.lastError }) : null
    )
    const bits = [`匹配 ${s.matches} 条规则`]
    if (s.site) bits.push(`来源 ${s.site}`)
    bits.push(s.lastCheckedAt ? `检查于 ${relTime(s.lastCheckedAt)}` : '尚未检查更新')
    if (s.lastError) bits.push(s.lastError)
    const cb = h('input', { type: 'checkbox', 'aria-label': `启用脚本 ${s.name}` })
    cb.checked = !!s.enabled
    cb.addEventListener('change', async () => {
      const r = await invoke('userscripts:toggle', { id: s.id, enabled: cb.checked })
      if (r.ok) {
        toast(cb.checked ? `已启用：${s.name}（刷新页面后生效）` : `已停用：${s.name}（刷新页面后生效）`, 'ok')
        refresh()
      } else cb.checked = !cb.checked
    })
    return h(
      'div',
      { class: 'us-row' },
      h(
        'div',
        { class: 'us-main' },
        title,
        s.description ? h('div', { class: 'us-desc', text: s.description }) : null,
        h('div', { class: 'us-sub', text: bits.join(' · ') })
      ),
      h(
        'div',
        { class: 'us-actions' },
        h('label', { class: 'switch', title: s.enabled ? '点击停用' : '点击启用' }, cb, h('span', { class: 'slider' })),
        h('button', {
          class: 'btn ghost small danger-hover',
          text: '删除',
          onclick: async () => {
            const r = await invoke('userscripts:remove', { id: s.id })
            if (r.ok) {
              toast(`已删除：${s.name}`, 'ok')
              refresh()
            }
          },
        })
      )
    )
  }

  function render(data) {
    const scripts = (data && data.scripts) || []
    const enabledCount = scripts.filter((s) => s.enabled).length
    const bits = [`已安装 ${scripts.length} 个`, `启用 ${enabledCount} 个`, data.autoUpdate ? '自动更新已开启' : '自动更新已关闭']
    if (!data.enabled) bits.push('总开关已关闭（设置 → 通用 → 用户脚本）')
    meta.textContent = bits.join(' · ')
    list.replaceChildren()
    if (!scripts.length) {
      list.append(
        h('div', {
          class: 'us-empty',
          text: '还没有安装脚本。粘贴 .user.js 地址后点「安装」，或「从文件导入」本地脚本。安装后在匹配的网站刷新页面即会注入；支持 @match / @include / @exclude、GM_getValue / GM_setValue / GM_addStyle / GM_log / GM_xmlhttpRequest，更新来源优先 @updateURL / @downloadURL。',
        })
      )
      return
    }
    for (const s of scripts) list.append(rowOf(s))
  }

  async function refresh() {
    const r = await invoke('userscripts:list')
    if (!r.ok) {
      meta.textContent = '读取失败'
      return
    }
    render(r.data)
  }

  async function doInstall() {
    const url = input.value.trim()
    if (!url) {
      input.focus()
      toast('先粘贴脚本地址', 'error')
      return
    }
    installBtn.disabled = true
    const label = installBtn.textContent
    installBtn.textContent = '安装中…'
    try {
      const r = await invoke('userscripts:install', { url })
      if (r.ok) {
        toast(`${r.data.updated ? '已更新' : '已安装'}：${r.data.name} v${r.data.version}（刷新对应网站生效）`, 'ok')
        input.value = ''
        refresh()
      }
    } finally {
      installBtn.disabled = false
      installBtn.textContent = label
    }
  }

  async function doCheck() {
    checkBtn.disabled = true
    const label = checkBtn.textContent
    checkBtn.textContent = '检查中…'
    try {
      const r = await invoke('userscripts:checkUpdates')
      if (r.ok) {
        const d = r.data
        if (!d.checked) toast('没有可检查的脚本（需要 @updateURL / @downloadURL 或安装地址）', 'info')
        else if (d.updated.length) toast(`已更新 ${d.updated.length} 个脚本：${d.updated.map((u) => u.name).join('、')}`, 'ok')
        else if (d.failed.length) toast(`${d.failed.length} 个脚本检查失败，详见列表`, 'error')
        else toast(`${d.checked} 个脚本均为最新`, 'ok')
        refresh()
      }
    } finally {
      checkBtn.disabled = false
      checkBtn.textContent = label
    }
  }

  async function doImport() {
    const r = await invoke('userscripts:importFile')
    if (!r.ok || !r.data || r.data.canceled) return
    const d = r.data
    if (d.added.length) toast(`已导入 ${d.added.length} 个脚本：${d.added.map((x) => x.name).join('、')}`, 'ok')
    if (d.errors.length) toast(`${d.errors.length} 个文件导入失败：${d.errors[0].error}`, 'error')
    refresh()
  }

  installBtn.addEventListener('click', doInstall)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doInstall()
  })
  checkBtn.addEventListener('click', doCheck)
  importBtn.addEventListener('click', doImport)
  refreshBtn.addEventListener('click', refresh)

  const section = h(
    'section',
    { class: 'settings-group', id: 'usSection' },
    h('h3', { text: '用户脚本' }),
    h(
      'div',
      { class: 'group-card us-card' },
      h(
        'div',
        { class: 'set-row' },
        h(
          'div',
          { class: 'set-info' },
          h('div', { class: 'set-label', text: '类油猴脚本扩展（.user.js）' }),
          h('div', {
            class: 'set-desc',
            text: '脚本在匹配的网站页面启动时注入到隔离环境（拿不到 Node / 内核接口），可使用 GM_getValue / GM_setValue / GM_addStyle / GM_log / GM_xmlhttpRequest 等常用 API。安装、更新或启停后刷新平台页面生效。',
          }),
          meta
        ),
        h('div', { class: 'set-ctrl log-btns' }, refreshBtn, checkBtn, importBtn)
      ),
      h('div', { class: 'us-install' }, input, installBtn),
      list
    )
  )
  refresh()
  return section
}
