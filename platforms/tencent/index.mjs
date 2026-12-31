// 平台包：腾讯视频（频道/规则迁自 1.8 实测数据）
export default {
  id: 'tencent',
  order: 1,
  name: '腾讯视频',
  brand: '#ff5c38',
  partition: 'persist:tencent',
  home: 'https://v.qq.com/channel/choice',
  search: 'https://v.qq.com/x/search/?q={kw}',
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
  capabilities: { mediaAgent: true, adPauseBlock: true, clientJump: true, assetCollect: true },
  url: {
    videoWindow: [/^https?:\/\/(?:v|m)\.qq\.com\/x\/(?:cover|page|advplay|movie)\//i],
    looksLikeVideo(u) {
      return /^https?:\/\/(?:v|m)\.qq\.com\/x\/(?:cover|page|advplay|movie)\//i.test(u.href) || u.searchParams.has('vid') || u.searchParams.has('cid')
    },
  },
  key: {
    canonical(u) {
      const m = /\/x\/(?:cover|page|movie|advplay)\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i.exec(u.pathname)
      if (m) return `tencent:${m[1]}:${m[2]}`
      if (u.searchParams.get('vid')) return `tencent:vid:${u.searchParams.get('vid')}`
      if (u.searchParams.get('cid')) return `tencent:cid:${u.searchParams.get('cid')}`
      return ''
    },
  },
  login: { url: 'https://v.qq.com/channel/choice', cookies: ['v_vuserid', 'v_vusession', 'v_t_access_token', 'vuserid'] },
}
