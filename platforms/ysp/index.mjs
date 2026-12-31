// 平台包：央视频（www.yangshipin.cn，数据来自 `平台研究/央视频/网页版调研.md` 实测）
export default {
  id: 'ysp',
  order: 7,
  name: '央视频',
  brand: '#e60012',
  partition: 'persist:ysp',
  home: 'https://www.yangshipin.cn/',
  search: 'https://www.yangshipin.cn/search/result?query={kw}',
  channels: {
    推荐: 'https://www.yangshipin.cn/',
    电视: 'https://www.yangshipin.cn/tv/home',
    赛事: 'https://www.yangshipin.cn/project/home?tab=PG00000020',
    影视: 'https://www.yangshipin.cn/project/home?tab=PG00000021',
    节目库: 'https://www.yangshipin.cn/resource/pool',
  },
  capabilities: { mediaAgent: true },
  url: {
    videoWindow: [/^https?:\/\/(?:www\.)?yangshipin\.cn\/(?:video\/home|live\/detail|tv)(?:\?|$)/i],
    looksLikeVideo(u) {
      if (!/^(?:www\.)?yangshipin\.cn$/i.test(u.hostname)) return false
      if (/^\/(?:video\/home|live\/detail)\/?$/i.test(u.pathname)) return /[?&](?:vid|pid)=/i.test(u.search)
      if (/^\/tv\/?$/i.test(u.pathname)) return /[?&]pid=/i.test(u.search)
      return false
    },
  },
  key: {
    canonical(u) {
      const v = /[?&]vid=([A-Za-z0-9_-]+)/i.exec(u.search)
      if (v) return `ysp:${v[1]}`
      const p = /[?&]pid=([A-Za-z0-9_-]+)/i.exec(u.search)
      if (p) return `ysp:p${p[1]}`
      return ''
    },
  },
  // 登录为页内弹窗 SDK yspLogin（手机验证码 / 微信 / QQ / 微博）
  login: { url: 'https://www.yangshipin.cn/', cookies: ['yspopenid', 'ysp_openid', 'ysp_strAccesstoken'] },
}
