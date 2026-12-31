// 平台包：抖音（短视频：不弹独立视频窗；7 个常显槽位由 navPriority 补齐）
export default {
  id: 'douyin',
  order: 5,
  name: '抖音',
  brand: '#fe2c55',
  partition: 'persist:douyin',
  home: 'https://www.douyin.com/?recommend=1',
  search: 'https://www.douyin.com/search/{kw}',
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
  navPriority: ['推荐', '精选', '放映厅', '短剧', '直播', '小游戏', '关注', '朋友', 'AI抖音', '我的'],
  capabilities: { mediaAgent: true, clientJump: true, assetCollect: true, gallery: true },
  url: {
    videoWindow: [],
    looksLikeVideo(u) {
      return /^https?:\/\/(?:www\.)?douyin\.com\/(?:video|note)\/\d+/i.test(u.href) || u.searchParams.has('modal_id')
    },
  },
  key: {
    canonical(u) {
      const m = /\/(?:video|note)\/(\d+)/.exec(u.pathname)
      if (m) return `douyin:${m[1]}`
      const mid = u.searchParams.get('modal_id')
      if (mid) return `douyin:${mid}`
      return ''
    },
  },
  login: { url: 'https://www.douyin.com/?recommend=1', cookies: ['sessionid', 'sessionid_ss', 'sid_guard'] },
}
