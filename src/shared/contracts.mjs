/**
 * IPC 契约：唯一通道清单 + 入参校验。渲染层只能调这里声明的通道。
 * 每个条目：{ desc, validate?(payload) -> normalized }
 * validate 不通过时 throw Error（code=EINVAL）。
 */
const bad = (msg) => {
  const e = new Error(msg)
  e.code = 'EINVAL'
  throw e
}
const obj = (p) => {
  if (!p || typeof p !== 'object' || Array.isArray(p)) bad('payload 必须是对象')
  return p
}
const str = (v, name, max = 2048) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) bad(`${name} 必须是非空字符串`)
  return v.trim()
}
const bool = (v, name) => {
  if (typeof v !== 'boolean') bad(`${name} 必须是布尔值`)
  return v
}

export const CHANNELS = {
  'app:boot': { desc: '启动快照：注册表 / 设置 schema / 热键 / 当前状态' },
  'bus:subscribe': {
    desc: '订阅事件主题',
    validate: (p) => {
      obj(p)
      if (!Array.isArray(p.topics) || p.topics.some((t) => typeof t !== 'string')) bad('topics 必须是字符串数组')
      if (p.topics.length > 40) bad('topics 过多')
      return { topics: [...new Set(p.topics)] }
    },
  },

  'settings:get': { desc: '读取全部设置与 schema' },
  'settings:update': {
    desc: '按 key 更新设置',
    validate: (p) => {
      obj(p)
      const patch = obj(p.patch)
      const keys = Object.keys(patch)
      if (!keys.length) bad('patch 不能为空')
      if (keys.length > 64) bad('patch 过大')
      return { patch: { ...patch } }
    },
  },
  'settings:reset': { desc: '恢复默认设置' },

  'platform:switch': {
    desc: '切换平台',
    validate: (p) => ({ id: str(obj(p).id, 'id', 32) }),
  },
  'platform:state': { desc: '当前平台宿主状态' },

  'nav:back': { desc: '后退' },
  'nav:reload': { desc: '刷新' },
  'nav:home': { desc: '回平台首页' },
  'nav:open': {
    desc: '在当前平台打开 URL（仅 http/https）',
    validate: (p) => {
      const url = str(obj(p).url, 'url', 4096)
      if (!/^https?:\/\//i.test(url)) bad('url 只允许 http(s)')
      return { url }
    },
  },
  'nav:search': {
    desc: '在当前平台搜索',
    validate: (p) => ({ query: str(obj(p).query, 'query', 200) }),
  },

  'surface:panel': {
    desc: '壳层面板开合（开时平台视图让位）',
    validate: (p) => ({ open: bool(obj(p).open, 'open') }),
  },
  'surface:overlay': {
    desc: '壳层浮层开合（开时平台视图让位）',
    validate: (p) => ({ open: bool(obj(p).open, 'open') }),
  },

  'window:minimize': { desc: '最小化主窗' },
  'window:maximize': { desc: '最大化 / 还原主窗' },
  'window:close': { desc: '关闭主窗' },
  'window:setTopmost': {
    desc: '主窗置顶开关',
    validate: (p) => ({ topmost: bool(obj(p).topmost, 'topmost') }),
  },

  'player:action': {
    desc: '执行播放语义动作（playPause / seekFwd / seekBack / volumeUp / volumeDown / mute / toggleTopmost / toggleFullscreen / zoomIn / zoomOut / zoomReset / bossKey）',
    validate: (p) => {
      obj(p)
      const action = str(p.action, 'action', 40)
      return { action, arg: p.arg === undefined ? undefined : p.arg }
    },
  },
  'player:state': { desc: '当前播放会话状态快照' },

  'library:get': { desc: '观看记录（续播数据）' },
  'library:open': { desc: '打开观看记录条目', validate: (p) => ({ key: str(obj(p).key, 'key', 300) }) },
  'library:removeHistory': { desc: '移除观看记录', validate: (p) => ({ key: str(obj(p).key, 'key', 300) }) },
  'library:clearHistory': { desc: '清空观看记录' },

  'favorites:list': { desc: '获取全局收藏与分类' },
  'favorites:addCurrent': {
    desc: '全局收藏/取消收藏当前视频（已收藏时再点即取消）',
    validate: (p) => {
      const o = obj(p)
      const out = {}
      for (const [k, max] of [['platform', 40], ['url', 2000], ['title', 200], ['category', 20]]) {
        if (o[k] !== undefined) out[k] = str(o[k], k, max)
      }
      return out
    },
  },
  'favorites:remove': { desc: '取消收藏', validate: (p) => ({ key: str(obj(p).key, 'key', 300) }) },
  'favorites:category': {
    desc: '修改收藏分类',
    validate: (p) => {
      const o = obj(p)
      return { key: str(o.key, 'key', 300), category: str(o.category, 'category', 20) }
    },
  },

  'hotkeys:update': {
    desc: '更新某个动作的热键并持久化到 hotkeys.json（键位无法识别或与其他动作冲突则拒绝）',
    validate: (p) => {
      obj(p)
      const action = str(p.action, 'action', 40)
      if (!Array.isArray(p.keys) || !p.keys.length || p.keys.length > 6) bad('keys 必须是 1–6 个键位的数组')
      const keys = p.keys.map((k) => {
        if (typeof k !== 'string' || !k.trim() || k.length > 40) bad('keys 必须是非空字符串数组')
        return k.trim()
      })
      return { action, keys }
    },
  },
  'hotkeys:reset': { desc: '恢复默认热键表（清空 hotkeys.json 覆盖项）' },

  'resume:decide': {
    desc: '续播提示决定：accept=true 跳到上次进度并播放（false 表示从头播放）；待命令落地后返回结果，无待决提示或目标已关闭时 accepted=false',
    validate: (p) => ({ accept: bool(obj(p).accept, 'accept') }),
  },

  'power:status': { desc: '电源状态与低功耗策略快照' },
  'cache:stats': { desc: '素材缓存占用统计（目录 / 字节数 / 2GB 上限）' },
  'cache:clear': { desc: '清除素材缓存（磁盘缓存与缓存目录）' },
  'diag:snapshot': { desc: '诊断快照' },
  'logs:tail': {
    desc: '读取当天运行日志尾部（默认 200 行，最多 1000 行），供设置面板「运行日志」查看',
    validate: (p) => {
      const o = obj(p)
      if (o.lines === undefined) return { lines: 200 }
      if (!Number.isFinite(o.lines)) bad('lines 必须是数字')
      const lines = Math.floor(o.lines)
      if (lines < 1 || lines > 1000) bad('lines 需在 1–1000 之间')
      return { lines }
    },
  },
  'logs:openDir': { desc: '在系统文件管理器中打开日志目录' },

  'gallery:info': { desc: '图文原图下载信息：当前保存目录 / 默认目录 / 是否自定义' },
  'gallery:download': {
    desc: '下载当前平台图文作品的无水印原图并落盘到下载目录；dryRun=true 时只解析不落盘；indices 传 0 起的图片序号表示只下载所选',
    validate: (p) => {
      const o = obj(p)
      const out = { dryRun: o.dryRun === undefined ? false : bool(o.dryRun, 'dryRun') }
      if (o.indices !== undefined) {
        if (!Array.isArray(o.indices) || !o.indices.length || o.indices.length > 200) bad('indices 必须是 1–200 个图片序号的数组')
        const idx = []
        for (const v of o.indices) {
          if (!Number.isInteger(v) || v < 0 || v > 10000) bad('indices 只能包含非负整数序号')
          if (!idx.includes(v)) idx.push(v)
        }
        out.indices = idx
      }
      return out
    },
  },
  'gallery:openDir': { desc: '创建并在系统文件管理器中打开原图下载目录' },
  'dialog:pickDir': {
    desc: '弹出系统文件夹选择框（原图下载目录等），返回所选目录；取消时 canceled=true',
    validate: (p) => {
      const o = obj(p)
      return {
        title: typeof o.title === 'string' ? o.title.trim().slice(0, 80) : '',
        defaultPath: typeof o.defaultPath === 'string' ? o.defaultPath.trim().slice(0, 1024) : '',
      }
    },
  },

  'downloads:list': { desc: '下载任务队列：任务列表（queued / running / done / failed / cancelled）与并发槽位' },
  'downloads:retry': { desc: '重试失败或已取消的下载任务（沿用任务里保存的原图地址与 Referer/UA）', validate: (p) => ({ id: str(obj(p).id, 'id', 64) }) },
  'downloads:cancel': { desc: '取消还在排队中的下载任务', validate: (p) => ({ id: str(obj(p).id, 'id', 64) }) },
  'downloads:clear': { desc: '清除已结束（完成 / 失败 / 取消）的下载任务记录' },

  'userscripts:list': { desc: '用户脚本列表（含总开关与自动更新状态）' },
  'userscripts:install': {
    desc: '安装 / 更新用户脚本：传 url（http/https 直链）或直接传源码 source',
    validate: (p) => {
      const o = obj(p)
      const out = {}
      if (typeof o.url === 'string' && o.url.trim()) {
        const url = o.url.trim()
        if (!/^https?:\/\//i.test(url) || url.length > 2048) bad('url 只允许 http(s) 且不超过 2048 字符')
        out.url = url
      }
      if (typeof o.source === 'string' && o.source.trim()) {
        if (o.source.length > 1200 * 1024) bad('脚本源码过大')
        out.source = o.source
      }
      if (!out.url && !out.source) bad('需要 url 或 source')
      return out
    },
  },
  'userscripts:remove': { desc: '删除用户脚本', validate: (p) => ({ id: str(obj(p).id, 'id', 64) }) },
  'userscripts:toggle': {
    desc: '启用 / 停用用户脚本',
    validate: (p) => ({ id: str(obj(p).id, 'id', 64), enabled: bool(obj(p).enabled, 'enabled') }),
  },
  'userscripts:checkUpdates': { desc: '立即检查并应用用户脚本更新（比较 @version，来源为 @updateURL/@downloadURL/安装地址）' },
  'userscripts:importFile': { desc: '打开文件选择框，从本地导入一个或多个 .user.js 文件' },
}

export const CHANNEL_LIST = Object.keys(CHANNELS)
