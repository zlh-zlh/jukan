/**
 * 四家长视频 + 一家短视频 —— 官方频道表（一手数据，非猜测）
 *
 * 数据来源：
 *  - 优酷：Mac 客户端离线缓存 webPlayerVersion/2.2.0/*.html 内嵌
 *          window.__INITIAL_DATA__.config.main（28 项，含 playlistCateID 与 channelurl）
 *  - 腾讯：v.qq.com 首页 SSR 内嵌 channel_name 列表 + 实测 /channel/{slug} 全部 200
 *  - 爱奇艺：实测 /{拼音}/ 路径，9 个 200；无「资讯」频道（404）
 *  - 哔哩哔哩：bilibili.com 首页 SSR .channel-link（40 项）
 *  - 抖音：www.douyin.com 真实 DOM 的顶栏 <a>（probe-dy.js 抓取，共 10 项）
 */

const PLATFORMS = {
  tencent: {
    id: 'tencent',
    name: '腾讯视频',
    brand: '#ff5c38',            // 取自 11.194.3297.0/res/*.svg 出现频次最高的十六进制
    home: 'https://v.qq.com/channel/choice',
    search: 'https://v.qq.com/x/search/?q={kw}',
    partition: 'persist:tencent',
    channels: {
      推荐: 'https://v.qq.com/channel/choice',
      电视剧: 'https://v.qq.com/channel/tv',
      电影: 'https://v.qq.com/channel/movie',
      综艺: 'https://v.qq.com/channel/variety',
      动漫: 'https://v.qq.com/channel/cartoon',
      少儿: 'https://v.qq.com/channel/child',
      纪录片: 'https://v.qq.com/channel/documentary',
      资讯: 'https://v.qq.com/channel/news',
      体育: 'https://v.qq.com/channel/sports',
      游戏: 'https://v.qq.com/channel/game',
      知识: 'https://v.qq.com/channel/knowledge',
      音乐: 'https://v.qq.com/channel/music',
      短剧: 'https://v.qq.com/channel/shortterm',
      播客: 'https://v.qq.com/channel/podcast',
      科技: 'https://v.qq.com/channel/tech',
      汽车: 'https://v.qq.com/channel/auto',
      时尚: 'https://v.qq.com/channel/fashion',
      生活: 'https://v.qq.com/channel/life',
    },
  },

  iqiyi: {
    id: 'iqiyi',
    name: '爱奇艺',
    brand: '#00da5a',            // 取自 webapp CSS --colorTheme
    home: 'https://www.iqiyi.com/',
    search: 'https://so.iqiyi.com/so/q_{kw}',
    partition: 'persist:iqiyi',
    channels: {
      推荐: 'https://www.iqiyi.com/',
      电视剧: 'https://www.iqiyi.com/dianshiju/',
      电影: 'https://www.iqiyi.com/dianying/',
      综艺: 'https://www.iqiyi.com/zongyi/',
      动漫: 'https://www.iqiyi.com/dongman/',
      少儿: 'https://www.iqiyi.com/ertong/',
      纪录片: 'https://www.iqiyi.com/jilupian/',
      体育: 'https://www.iqiyi.com/sports',
      游戏: 'https://www.iqiyi.com/youxi/',
      知识: 'https://www.iqiyi.com/zhishi/',
      // 注意：爱奇艺没有「资讯」频道，/zixun/ 实测 404。
      // 顶栏必须按平台动态渲染，不能画死。
    },
  },

  youku: {
    id: 'youku',
    name: '优酷',
    brand: '#61f6ff',            // 取自 webLayoutVersion/2.7.0 CSS 强调色
    home: 'https://www.youku.com/',
    search: 'https://so.youku.com/search_video/q_{kw}',
    partition: 'persist:youku',
    channels: {
      推荐: 'https://www.youku.com/',
      电视剧: 'https://tv.youku.com/',
      电影: 'https://movie.youku.com/',
      综艺: 'https://zy.youku.com/',
      动漫: 'https://comic.youku.com/',
      少儿: 'https://child.youku.com/',
      纪录片: 'https://jilupian.youku.com/',
      资讯: 'https://news.youku.com/',
      体育: 'https://sports.youku.com/',
      游戏: 'https://game.youku.com/',
      音乐: 'https://music.youku.com/',
      娱乐: 'https://ent.youku.com/',
      搞笑: 'https://fun.youku.com/',
      原创: 'https://dv.youku.com/',
      亲子: 'https://baby.youku.com/',
      生活: 'https://life.youku.com/',
      汽车: 'https://auto.youku.com/',
      科技: 'https://tech.youku.com/',
      时尚: 'https://fashion.youku.com/',
      旅游: 'https://travel.youku.com/',
      教育: 'https://edu.youku.com/',
    },
  },

  bili: {
    id: 'bili',
    name: '哔哩哔哩',
    brand: '#fb7299',
    home: 'https://www.bilibili.com/',
    search: 'https://search.bilibili.com/all?keyword={kw}',
    partition: 'persist:bili',
    channels: {
      推荐: 'https://www.bilibili.com/',
      // B站没有单一「动漫」，官方拆成三个入口，顶栏要跟着拆
      番剧: 'https://www.bilibili.com/anime/',
      国创: 'https://www.bilibili.com/guochuang/',
      动画: 'https://www.bilibili.com/c/douga/',
      电视剧: 'https://www.bilibili.com/tv/',
      电影: 'https://www.bilibili.com/movie/',
      综艺: 'https://www.bilibili.com/variety/',
      纪录片: 'https://www.bilibili.com/documentary/',
      资讯: 'https://www.bilibili.com/c/information/',
      游戏: 'https://www.bilibili.com/c/game/',
      知识: 'https://www.bilibili.com/c/knowledge/',
      科技: 'https://www.bilibili.com/c/tech/',
      音乐: 'https://www.bilibili.com/c/music/',
      舞蹈: 'https://www.bilibili.com/c/dance/',
      鬼畜: 'https://www.bilibili.com/c/kichiku/',
      影视: 'https://www.bilibili.com/c/cinephile/',
      娱乐: 'https://www.bilibili.com/c/ent/',
      美食: 'https://www.bilibili.com/c/food/',
      汽车: 'https://www.bilibili.com/c/car',
      时尚: 'https://www.bilibili.com/c/fashion/',
      体育: 'https://www.bilibili.com/c/sports/',
      动画短片: 'https://www.bilibili.com/c/shortplay/',
    },
  },

  douyin: {
    id: 'douyin',
    name: '抖音',
    brand: '#fe2c55',            // 抖音品牌红，取自官方 Logo
    home: 'https://www.douyin.com/?recommend=1',
    search: 'https://www.douyin.com/search/{kw}',
    partition: 'persist:douyin',
    // 抖音是短视频信息流，没有「电视剧/电影」这类长视频分区，
    // 所以它在顶栏常显的那 7 格只能靠自身频道补齐（见 splitNav 的补位逻辑）。
    // navPriority 决定补位顺序：信息流类在前，账号类（关注/朋友/我的）在后。
    navPriority: ['推荐', '精选', '放映厅', '短剧', '直播', '小游戏', '关注', '朋友', 'AI抖音', '我的'],
    channels: {
      推荐: 'https://www.douyin.com/?recommend=1',
      精选: 'https://www.douyin.com/jingxuan',
      放映厅: 'https://www.douyin.com/vs',
      短剧: 'https://www.douyin.com/series',
      直播: 'https://live.douyin.com/',
      小游戏: 'https://www.douyin.com/microgame',
      关注: 'https://www.douyin.com/follow',
      朋友: 'https://www.douyin.com/friend',
      AI抖音: 'https://www.douyin.com/aisearch',
      我的: 'https://www.douyin.com/user/self',
    },
  },
}

/** 顶栏的规范顺序（跨平台统一）。渲染时按平台实际拥有的项过滤。 */
const NAV_ORDER = [
  '推荐',
  '精选',
  '播客',
  'AI抖音',
  '关注',
  '朋友',
  '直播',
  '放映厅',
  '小游戏',
  '我的',
  '动漫',
  '番剧',
  '国创',
  '动画',
  '电视剧',
  '电影',
  '综艺',
  '少儿',
  '纪录片',
  '资讯',
  '体育',
  '游戏',
  '知识',
  '音乐',
  '舞蹈',
  '鬼畜',
  '影视',
  '娱乐',
  '搞笑',
  '原创',
  '美食',
  '短剧',
  '科技',
  '汽车',
  '时尚',
  '生活',
  '旅游',
  '教育',
  '亲子',
]

/**
 * 常显槽位 —— 取四家长视频全齐的 7 个共性频道。
 * 动漫、资讯、少儿这些「多数家有但并非全齐」的，一律进 ⋯ 面板。
 * 原则：顶栏出现什么，四家就都有什么，切换平台时位置绝不塌陷。
 * 短视频平台（抖音）不适用这套分区，走下面 splitNav 的「补位」。
 */
const SLOTS = ['推荐', '电视剧', '电影', '综艺', '纪录片', '体育', '游戏']

/**
 * 槽位别名：某平台没有该频道时，用它的同义入口顶替，避免位置塌陷。
 * 典型：B站没有单一「动漫」，官方拆成番剧/国创/动画，取「番剧」占动漫槽。
 */
const ALIAS = {
  动漫: { bili: '番剧' },
  资讯: {},          // 爱奇艺确无资讯频道，槽位跳过
  少儿: {},          // B站确无少儿频道，槽位跳过
}

/** 某平台实际拥有的频道序列（按 NAV_ORDER 排） */
function navFor(platformId) {
  const p = PLATFORMS[platformId]
  if (!p) return []
  return NAV_ORDER.filter((c) => c in p.channels)
}

/** 每个频道被几家平台拥有，用于判定「独有」 */
function coverage() {
  const m = {}
  for (const c of NAV_ORDER) {
    m[c] = Object.values(PLATFORMS).filter((p) => c in p.channels).length
  }
  return m
}

/**
 * 把一个平台的频道拆成「顶栏常显」与「⋯ 溢出」两组。
 *
 * 规则：
 *  1. 按 SLOTS 顺序取槽位；本平台没有该频道时，查 ALIAS 顶替；顶替不到就跳过。
 *  2. 已占用的频道不再重复出现在溢出组。
 *  3. 溢出组一律按 NAV_ORDER 排序，并把「只有本平台有」的项标上 only:true，
 *     方便下拉面板里做视觉区分。
 */
function splitNav(platformId) {
  const p = PLATFORMS[platformId]
  if (!p) return { visible: [], overflow: [] }
  const cov = coverage()
  const used = new Set()
  const visible = []

  for (const slot of SLOTS) {
    let label = null
    if (slot in p.channels) label = slot
    else {
      const alias = ALIAS[slot] && ALIAS[slot][platformId]
      if (alias && alias in p.channels) label = alias
    }
    if (!label) continue
    used.add(label)
    visible.push({ key: label, label, url: p.channels[label], slot, aliased: label !== slot })
  }

  // 补位：抖音是短视频信息流，没有电视剧/电影/综艺这些分区，7 个槽位顶不满。
  // 不足时用它自己的频道按 navPriority 补齐，保证五家顶栏条目数一致，
  // 切到抖音时顶栏不会突然塌成只剩「推荐」一格。
  if (visible.length < SLOTS.length) {
    for (const name of p.navPriority || Object.keys(p.channels)) {
      if (visible.length >= SLOTS.length) break
      if (used.has(name) || !(name in p.channels)) continue
      used.add(name)
      visible.push({ key: name, label: name, url: p.channels[name], slot: null, extra: true })
    }
  }

  const overflow = NAV_ORDER.filter((c) => c in p.channels && !used.has(c)).map((c) => ({
    key: c,
    label: c,
    url: p.channels[c],
    only: cov[c] === 1,
  }))

  return { visible, overflow }
}

module.exports = { PLATFORMS, NAV_ORDER, SLOTS, ALIAS, navFor, coverage, splitNav }
