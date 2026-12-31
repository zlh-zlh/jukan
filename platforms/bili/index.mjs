// 平台包：哔哩哔哩（id = bili，沿用 1.8 的 persist:bili；「动漫」槽用「番剧」顶替）
export default {
  id: 'bili',
  order: 4,
  name: '哔哩哔哩',
  brand: '#fb7299',
  partition: 'persist:bili',
  home: 'https://www.bilibili.com/',
  search: 'https://search.bilibili.com/all?keyword={kw}',
  channels: {
    推荐: 'https://www.bilibili.com/',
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
  navAlias: { 动漫: '番剧' },
  capabilities: { mediaAgent: true, clientJump: true, assetCollect: true, gallery: true, copyUnlock: true },
  url: {
    videoWindow: [/^https?:\/\/(?:www\.|m\.)?bilibili\.com\/(?:video\/(?:BV|av)|bangumi\/play\/)/i],
    looksLikeVideo(u) {
      return /^https?:\/\/(?:www\.|m\.)?bilibili\.com\/(?:video\/(?:BV|av)|bangumi\/play\/)/i.test(u.href)
    },
  },
  key: {
    canonical(u) {
      let m = /\/(BV[0-9A-Za-z]{10})/.exec(u.pathname)
      if (m) return `bili:${m[1]}`
      m = /\/video\/av(\d+)/i.exec(u.pathname)
      if (m) return `bili:av${m[1]}`
      m = /\/bangumi\/play\/(ep\d+|ss\d+)/i.exec(u.pathname)
      if (m) return `bili:${m[1].toLowerCase()}`
      const bvid = u.searchParams.get('bvid')
      if (bvid) return `bili:${bvid}`
      return ''
    },
  },
  login: { url: 'https://passport.bilibili.com/login', cookies: ['SESSDATA', 'DedeUserID'] },
}
