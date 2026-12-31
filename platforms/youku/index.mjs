// 平台包：优酷（频道/规则迁自 1.8 实测数据）
export default {
  id: 'youku',
  order: 3,
  name: '优酷',
  brand: '#61f6ff',
  partition: 'persist:youku',
  home: 'https://www.youku.com/',
  search: 'https://so.youku.com/search_video/q_{kw}',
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
  capabilities: { mediaAgent: true, adPauseBlock: true, clientJump: true, sessionKeep: true, assetCollect: true },
  url: {
    videoWindow: [/^https?:\/\/v\.youku\.com\/(?:video(?:\/|\?|$)|v_show\/id_)/i],
    looksLikeVideo(u) {
      return /^https?:\/\/v\.youku\.com\/(?:video(?:\/|\?|$)|v_show\/id_)/i.test(u.href) || u.searchParams.has('vid')
    },
  },
  key: {
    canonical(u) {
      const m = /\/v_show\/id_([A-Za-z0-9=]+)/i.exec(u.pathname)
      if (m) return `youku:${m[1]}`
      const vid = u.searchParams.get('vid')
      if (vid) return `youku:${vid}`
      return ''
    },
  },
  login: { url: 'https://www.youku.com/', cookies: ['__aysid'] },
}
