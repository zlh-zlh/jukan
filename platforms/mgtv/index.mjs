// 平台包：芒果TV（频道/规则迁自 1.8 实测数据）
export default {
  id: 'mgtv',
  order: 6,
  name: '芒果TV',
  brand: '#fe8100',
  partition: 'persist:mgtv',
  home: 'https://www.mgtv.com/',
  search: 'https://so.mgtv.com/so?k={kw}',
  channels: {
    推荐: 'https://www.mgtv.com/',
    电视剧: 'https://www.mgtv.com/tv/',
    电影: 'https://www.mgtv.com/movie/',
    综艺: 'https://www.mgtv.com/show/',
    少儿: 'https://www.mgtv.com/child/',
    动漫: 'https://www.mgtv.com/cartoon/',
    纪录片: 'https://www.mgtv.com/doc/',
    新闻: 'https://www.mgtv.com/news/',
    音乐: 'https://www.mgtv.com/music/',
    游戏: 'https://www.mgtv.com/game/',
    教育: 'https://www.mgtv.com/edu/',
    播客: 'https://www.mgtv.com/boke/',
    短剧: 'https://www.mgtv.com/short/',
    直播: 'https://www.mgtv.com/live/',
  },
  capabilities: { mediaAgent: true, clientJump: true, assetCollect: true },
  url: {
    videoWindow: [/^https?:\/\/(?:www\.|m\.)?mgtv\.com\/(?:b\/\d+\/\d+|l\/\d+\/\d+|h\/\d+)\.html/i],
    looksLikeVideo(u) {
      return /^https?:\/\/(?:www\.|m\.)?mgtv\.com\/(?:b\/\d+\/\d+|l\/\d+\/\d+|h\/\d+)\.html/i.test(u.href) || /\/(?:b|l)\/\d+\/\d+\.html/i.test(u.pathname)
    },
  },
  key: {
    canonical(u) {
      let m = /\/(?:b|l)\/\d+\/(\d+)\.html?/i.exec(u.pathname)
      if (m) return `mgtv:${m[1]}`
      m = /\/h\/(\d+)\.html?/i.exec(u.pathname)
      if (m) return `mgtv:h${m[1]}`
      m = /\/b\/(\d+)(?:\.html?)?$/i.exec(u.pathname)
      if (m) return `mgtv:b${m[1]}`
      return ''
    },
  },
  // 登录为页内弹窗：回首页点头像
  login: { url: 'https://www.mgtv.com/', cookies: ['uuid', 'id', 'loginAccount', 'vipStatus'] },
}
