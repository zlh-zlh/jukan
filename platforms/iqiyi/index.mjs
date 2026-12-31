// 平台包：爱奇艺（频道/规则迁自 1.8 实测数据；无「资讯」频道）
export default {
  id: 'iqiyi',
  order: 2,
  name: '爱奇艺',
  brand: '#00da5a',
  partition: 'persist:iqiyi',
  home: 'https://www.iqiyi.com/',
  search: 'https://so.iqiyi.com/so/q_{kw}',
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
  },
  capabilities: { mediaAgent: true, adPauseBlock: true, clientJump: true, sessionKeep: true, assetCollect: true },
  url: {
    videoWindow: [/^https?:\/\/(?:www\.)?iqiyi\.com\/(?:v_|tvg\/to_page_url)/i],
    looksLikeVideo(u) {
      return /^https?:\/\/(?:www\.)?iqiyi\.com\/(?:v_|tvg\/to_page_url)/i.test(u.href) || /\/v_[0-9a-z]+\.html/i.test(u.pathname)
    },
  },
  key: {
    canonical(u) {
      const m = /\/v_([0-9a-z]+)\.html/i.exec(u.pathname)
      if (m) return `iqiyi:${m[1].toLowerCase()}`
      const v = u.searchParams.get('v') || u.searchParams.get('video_id') || u.searchParams.get('vid')
      if (v) return `iqiyi:${String(v).toLowerCase()}`
      return ''
    },
  },
  login: { url: 'https://www.iqiyi.com/', cookies: ['P00001', 'P00003', 'QC005'] },
}
