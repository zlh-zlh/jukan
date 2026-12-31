/** 设置面板 → 运行日志查看器：只通过传入的 h / invoke / toast 工作，不直接碰主进程。 */
export function buildLogSection({ h, invoke, toast }) {
  const box = h('pre', { class: 'logview', id: 'logView', tabindex: '0', 'aria-label': '运行日志' })
  box.textContent = '正在读取日志…'
  const meta = h('div', { class: 'set-desc', id: 'logMeta', text: '' })

  async function refresh() {
    const r = await invoke('logs:tail', { lines: 200 })
    if (!r.ok) {
      box.textContent = '日志读取失败'
      return
    }
    const d = r.data
    box.textContent = d.lines && d.lines.length ? d.lines.join('\n') : '（暂无日志）'
    meta.textContent = `最近 ${d.count || 0} 行 · ${d.file}`
    box.scrollTop = box.scrollHeight
  }

  async function copyLogs() {
    const text = box.textContent || ''
    try {
      await navigator.clipboard.writeText(text)
      toast('日志已复制，可直接粘贴发送', 'ok')
    } catch (_) {
      const range = document.createRange()
      range.selectNodeContents(box)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      toast('已全选日志，请按 Ctrl+C 复制', 'info')
    }
  }

  const buttons = h(
    'div',
    { class: 'set-ctrl log-btns' },
    h('button', { class: 'btn ghost small', text: '刷新', onclick: refresh }),
    h('button', { class: 'btn ghost small', text: '复制日志', onclick: copyLogs }),
    h('button', {
      class: 'btn ghost small',
      text: '打开日志目录',
      onclick: async () => {
        const r = await invoke('logs:openDir')
        if (r.ok) toast(r.data.opened ? '已打开日志目录' : '未能打开日志目录', r.data.opened ? 'ok' : 'error')
      },
    })
  )

  const section = h(
    'section',
    { class: 'settings-group log-section' },
    h('h3', { text: '运行日志' }),
    h(
      'div',
      { class: 'group-card log-card' },
      h(
        'div',
        { class: 'set-row log-head-row' },
        h(
          'div',
          { class: 'set-info' },
          h('div', { class: 'set-label', text: '平台运行细节' }),
          h('div', { class: 'set-desc', text: '记录平台加载、导航、补丁注入、视频识别、播放动作、设置变更等；出问题时点「复制日志」发给 AI 即可定位。' }),
          meta
        ),
        buttons
      ),
      box
    )
  )
  refresh()
  return section
}
