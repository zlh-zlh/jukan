/**
 * 全局收藏分类（纯函数，零 Electron / Node 依赖）。
 * 收藏永久保留；播放进度按 7 天清理，两者以相同 key 关联。
 */
export const CATEGORIES = ['动漫', '电视剧', '综艺', '电影', '纪录片', '其他']

export const HISTORY_TTL_DAYS = 7
export const HISTORY_TTL_MS = HISTORY_TTL_DAYS * 24 * 3600 * 1000

const RULES = [
  ['动漫', /动漫|番剧|国创|动画|二次元|anime|bangumi|guochuang|dongman|cartoon|acgn/i],
  ['电视剧', /电视剧|剧集|连续剧|drama|series|tvshow/i],
  ['综艺', /综艺|真人秀|variety|talkshow/i],
  ['电影', /电影|影片|movie|film|cinema/i],
  ['纪录片', /纪录片|纪录|documentary/i],
]

export function isValidCategory(c) {
  return typeof c === 'string' && CATEGORIES.includes(c)
}

function urlHints(u) {
  if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) return ''
  try {
    const x = new URL(u)
    const host = x.hostname.toLowerCase()
    const parts = [x.pathname, x.search]
    // 平台专属频道路径：B 站番剧/国创、腾讯/优酷/爱奇艺频道段
    if (/(^|\.)bilibili\.com$/.test(host)) {
      if (/^\/(anime|guochuang|bangumi)(\/|$)/i.test(x.pathname)) parts.push('动漫')
    }
    return parts.join(' ')
  } catch (_) {
    return ''
  }
}

/** 自动按「平台频道 → 页面地址 → 标题」归一到标准大类；允许手动指定覆盖。 */
export function normalizeCategory({ platform = '', url = '', title = '', channel = '', category = '' } = {}) {
  if (isValidCategory(category)) return category
  const hints = [String(channel || ''), urlHints(url), String(title || '')]
  for (const text of hints) {
    if (!text) continue
    for (const [name, re] of RULES) if (re.test(text)) return name
  }
  return '其他'
}

/** 按固定分类顺序分组，空分类不返回。 */
export function groupFavorites(items) {
  const out = new Map(CATEGORIES.map((c) => [c, []]))
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue
    const c = isValidCategory(it.category) ? it.category : '其他'
    out.get(c).push(it)
  }
  return CATEGORIES.map((name) => ({ name, items: out.get(name) })).filter((g) => g.items.length > 0)
}
