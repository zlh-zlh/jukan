/** 收藏页：按标准大类分组，展示收藏条目与最近 7 天播放进度。只经 window.hub 契约通信。 */
const DEFAULT_CATEGORIES = ['动漫', '电视剧', '综艺', '电影', '纪录片', '其他']

function groupFavorites(items, categories) {
  const map = new Map(categories.map((c) => [c, []]))
  for (const it of items) {
    const c = categories.includes(it.category) ? it.category : (categories.includes('其他') ? '其他' : categories[0])
    if (!map.has(c)) map.set(c, [])
    map.get(c).push(it)
  }
  return [...map.entries()].filter(([, arr]) => arr.length > 0).map(([name, arr]) => ({ name, items: arr }))
}

export function createFavoritesView({ h, invoke, toast, platformAvatar, fmtTime, relTime, platformOf, paintBrand, historyRow }) {
  let expanded = false

  function favRow(item, progressMap, categories, onChanged) {
    const p = platformOf(item.platform) || { id: item.platform, name: item.platform, brand: '' }
    paintBrand(p)
    const avatar = platformAvatar({ ...p, id: item.platform, name: p.name }, 'lib-avatar avatar-wrap')
    const prog = progressMap.get(item.key)
    const meta = h('div', { class: 'lib-meta' },
      h('span', { class: 'lib-plat', text: p.name || item.platform }),
      h('span', { class: 'lib-sep', text: '·' }),
      h('span', { text: prog ? `进度 ${fmtTime(prog.t)}${prog.d ? ' / ' + fmtTime(prog.d) : ''}` : '未播放' }),
      h('span', { class: 'lib-sep', text: '·' }),
      h('span', { text: `收藏于 ${relTime(item.createdAt)}` })
    )
    const main = [h('div', { class: 'lib-title', text: item.title || item.url }), meta]
    if (prog && prog.d > 0) {
      const ratio = Math.max(0, Math.min(1, Number(prog.t || 0) / Number(prog.d)))
      main.push(h('progress', { class: 'lib-progress', value: ratio.toFixed(4), max: '1' }))
    }
    const sel = h('select', { class: 'fav-cat', 'aria-label': '修改分类', title: '修改分类' })
    for (const c of categories) sel.append(h('option', { value: c, text: c }))
    sel.value = categories.includes(item.category) ? item.category : '其他'
    sel.addEventListener('change', async () => {
      const r = await invoke('favorites:category', { key: item.key, category: sel.value })
      if (r.ok) { toast(`已移到「${sel.value}」`, 'ok'); onChanged() }
    })
    const actions = h('div', { class: 'set-ctrl lib-actions' },
      sel,
      h('button', {
        class: 'btn primary small',
        text: '继续',
        onclick: async () => { const r = await invoke('library:open', { key: item.key }); if (r.ok) toast('已打开', 'ok') },
      }),
      h('button', {
        class: 'btn ghost small danger-hover',
        text: '取消收藏',
        onclick: async () => {
          const r = await invoke('favorites:remove', { key: item.key })
          if (r.ok) { toast('已取消收藏', 'ok'); onChanged() }
        },
      })
    )
    return h('div', { class: 'fav-row' }, avatar, h('div', { class: 'lib-main' }, main), actions)
  }

  function render(body, data) {
    const categories = (data && data.categories && data.categories.length) ? data.categories : DEFAULT_CATEGORIES
    const { favorites = [], history = [], historyTtlDays = 7 } = data || {}
    body.replaceChildren()
    const refresh = () => invoke('library:get').then((r) => { if (r.ok) render(body, r.data) })
    const addCurrent = async () => {
      const r = await invoke('favorites:addCurrent')
      if (r.ok) toast(r.data.action === 'added' ? `已收藏到「${r.data.category}」` : '已取消收藏', 'ok')
    }
    body.append(h('div', { class: 'fav-toolbar' },
      h('div', { class: 'fav-title' }, '收藏', h('span', { class: 'fav-count', text: `${favorites.length} 个` })),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn primary small', text: '☆ 收藏当前视频 (F)', onclick: addCurrent }),
      h('button', { class: 'btn ghost small', text: '刷新', onclick: refresh })
    ))
    const wrap = h('div', { class: 'fav-body' })
    const groups = groupFavorites(favorites, categories)
    const progressMap = new Map(history.map((x) => [x.key, x]))
    if (groups.length) {
      wrap.append(h('div', { class: 'fav-section-title', text: '我的收藏' }))
      for (const g of groups) {
        const sec = h('section', { class: 'fav-group' },
          h('div', { class: 'fav-group-head' },
            h('span', { class: 'fav-group-name', text: g.name }),
            h('span', { class: 'fav-group-num', text: `${g.items.length}` })
          )
        )
        for (const item of g.items) sec.append(favRow(item, progressMap, categories, refresh))
        wrap.append(sec)
      }
    } else {
      wrap.append(h('div', { class: 'lib-empty' },
        h('img', { class: 'empty-logo', src: './brand/logo.svg', alt: '', 'aria-hidden': 'true' }),
        h('div', { class: 'empty-title', text: '还没有收藏的视频' }),
        h('div', { class: 'lib-empty-sub', text: '在任意平台打开视频后，点右上角星形或「收藏当前视频」，收藏会按动漫、电视剧、综艺等分类放在这里。' })
      ))
    }

    const shown = expanded ? history : history.slice(0, 5)
    wrap.append(h('div', { class: 'fav-section-title', text: '播放进度' },
      h('span', { class: 'fav-ttl-tip', text: `保留最近 ${historyTtlDays} 天，超期自动清理；收藏不受影响` })
    ))
    if (history.length) {
      const histSec = h('section', { class: 'fav-group' })
      for (const it of shown) histSec.append(historyRow(it))
      if (history.length > 5) {
        histSec.append(h('div', { class: 'fav-more' },
          h('button', {
            class: 'btn ghost small',
            text: expanded ? '收起' : `更多查看（最近 ${historyTtlDays} 天共 ${history.length} 条）`,
            onclick: () => { expanded = !expanded; render(body, data) },
          })
        ))
      }
      wrap.append(histSec)
    } else {
      wrap.append(h('div', { class: 'fav-hist-empty', text: `最近 ${historyTtlDays} 天还没有播放进度` }))
    }
    body.append(wrap)
  }

  return { render, reset: () => { expanded = false } }
}
