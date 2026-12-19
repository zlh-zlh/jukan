/**
 * 抖音后台增强 —— 借鉴三家 Linux 客户端的下载/请求技巧
 *
 * 来源（见工作区报告《B站抖音腾讯视频-技巧分析与聚看借鉴判断.md》）：
 *   ① 抖音 dy-bridge-main.js(73KB)：前置探测区分 403/签名过期/Referer 拒、Referer 策略梯度、
 *      换第二个网络栈复刻、落盘诊断日志、will-download 竞态处理。
 *   ② B站 msojocs 客户端：备份下载 URL 回退（getBackupDownloadUrl）。
 *   ③ 腾讯 Re:Birth：静态资源长缓存 query（max_age=31536000）。
 *
 * 设计原则：
 *   - 纯模块、无副作用、零 Electron 强依赖；网络请求通过注入的 probe 函数完成，便于 Node 自测。
 *   - 任何一步失败都「放行原 URL 原行为」——绝不让增强反而把存图弄坏。
 *   - 只服务对象：抖音存图 / 图集。其余平台的配置文件夹可以放自己的 patch，互不影响。
 */
'use strict'

// 至少是图片/视频才认为探测通过；错误正文一般是 text/html、application/json
const MEDIA_RE = /^(image|video)\//i
const TEXT_RE = /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded))/i

/**
 * Referer 策略梯度（借鉴抖音 buildRefererVariants）。
 * 视频/图片 CDN 防盗链多只认 Referer，"允许空 Referer、拒绝非白名单 Referer"很常见，
 * 所以把「不带 Referer」放在前列。
 * @param {{pageUrl?:string, videoId?:string}} ctx
 * @returns {Array<{label:string, referer:string|null}>}
 */
function refererVariants(ctx = {}) {
  const list = []
  const push = (label, ref) => {
    if (list.some((v) => v.label === label)) return
    list.push({ label, referer: ref || null })
  }
  push('none', null) // 裸请求的原生形态，最常见能过
  push('douyin-home', 'https://www.douyin.com/')
  if (ctx.pageUrl) push('current-page', ctx.pageUrl)
  if (ctx.videoId) push('video-page', 'https://www.douyin.com/video/' + ctx.videoId)
  return list
}

// 探测片段里如果出现明显是错误页/签名提示的文本，也判为不可用。
// 只放极短的强特征，避免误伤正文里恰好含这些词的媒体流。
const BAD_TEXT = ['signature expired', 'access denied', 'x-signature', 'invalid signature']

/**
 * 判定一次探测结果。
 * @param {{status?:number, contentType?:string, bytes?:number, error?:string, sample?:string}} res
 * @returns {{usable:boolean, reason:string}}
 *   reason ∈ ok | http-403 | http-4xx | http-5xx | text-body | bad-text | empty-body | net-error | transport
 */
function classifyProbe(res) {
  if (res.error) return { usable: false, reason: 'net-error' }
  const status = Number(res.status) || 0
  if (status === 403 || status === 401) return { usable: false, reason: 'http-403' }
  if (status >= 500) return { usable: false, reason: 'http-5xx' }
  if (status >= 400) return { usable: false, reason: 'http-4xx' }
  // 先看正文里的强特征（签名过期/拒绝），再按 content-type 判文本——否则
  // application/json 的错误体会被 text-body 抢先归类，拿不到更精确的 bad-text 原因。
  if (res.sample) {
    const s = String(res.sample).slice(0, 512).toLowerCase()
    if (BAD_TEXT.some((k) => s.includes(k))) return { usable: false, reason: 'bad-text' }
  }
  const ct = (res.contentType || '').toLowerCase()
  if (ct && TEXT_RE.test(ct) && !MEDIA_RE.test(ct)) return { usable: false, reason: 'text-body' }
  if (Number(res.bytes) === 0) return { usable: false, reason: 'empty-body' }
  return { usable: true, reason: 'ok' }
}

/**
 * 探测一个 URL 在给定 Referer 下能否拿到媒体内容。
 * @param {string} url
 * @param {string|null} referer
 * @param {function} probeFn 形如 async ({url, referer, timeout}) => {status,contentType,bytes,error}
 * @param {number} timeout
 */
async function probeOne(url, referer, probeFn, timeout = 6000) {
  try {
    const res = await probeFn({ url, referer, timeout })
    return classifyProbe(res || {})
  } catch (e) {
    return { usable: false, reason: 'transport' }
  }
}

/**
 * 为一个 URL 选出最佳 Referer：按梯度依次探测，第一个可用的即返回。
 * 全部失败时也返回 { referer:null, reason } —— 调用方据此决定「换备份 URL」或「放行原行为」。
 * @returns {Promise<{referer:string|null, reason:string, tried:Array}>}
 */
async function pickReferer(url, ctx, probeFn, opts = {}) {
  let variants = refererVariants(ctx)
  // 关闭梯度时只保留第一个（空 Referer）变体
  if (opts.singleReferer) variants = variants.slice(0, 1)
  const tried = []
  for (const v of variants) {
    const r = await probeOne(url, v.referer, probeFn, opts.timeout)
    tried.push({ label: v.label, reason: r.reason })
    if (r.usable) return { referer: v.referer, reason: 'ok', label: v.label, tried }
  }
  // 给出最有诊断价值的失败原因（优先 403 > 文本正文 > 其它）
  const order = ['http-403', 'text-body', 'empty-body', 'http-4xx', 'http-5xx', 'net-error', 'transport']
  const reason = order.find((k) => tried.some((t) => t.reason === k)) || 'unknown'
  return { referer: null, reason, tried }
}

/**
 * 备份 URL 回退（借鉴 B站 getBackupDownloadUrl）。
 * 抖音图片常见它由多个 host 提供同一资源：douyinpic.com / byteimg.com / ixigua.com，
 * 且 URL 上常带签名 query。策略：
 *   1. 去掉签名 query（?x-expires=...&x-signature=...）——很多 CDN 裸 URL 反而能取；
 *   2. 在已知图片 host 间替换一次前缀（只在 host 不同、路径相同的镜像间尝试）。
 * 只做「结构性候选」，是否可用仍由 probeOne 判定。
 * @returns {string[]} 候选 URL（去重，不含原始 url）
 */
function backupUrls(url) {
  const out = []
  const add = (u) => { if (u && u !== url && !out.includes(u)) out.push(u) }
  try {
    const u = new URL(url)
    // 1) 去 query
    if (u.search) {
      const clean = new URL(url)
      clean.search = ''
      add(clean.toString())
    }
    // 2) 图片 host 互换（保留协议/路径/其余 query）
    const HOSTS = ['p3-douyinpic.com', 'p6-douyinpic.com', 'p9-douyinpic.com']
    const isPicHost = /(?:^|[-.])(?:douyinpic|byteimg|ixigua)\.com$/i.test(u.hostname)
    if (isPicHost) {
      for (const h of HOSTS) {
        if (u.hostname === h) continue
        const alt = new URL(url)
        alt.hostname = h
        add(alt.toString())
      }
    }
  } catch (_) {
    /* url 非法：不产生候选 */
  }
  return out.slice(0, 6)
}

/**
 * 静态资源长缓存 query（借鉴腾讯 addLongCache）：给 URL 追加 max_age 参数。
 * 只对图片/视频资源用；有 max_age 则改写，避免重复累积。
 */
function withLongCache(url, seconds = 31536000) {
  try {
    const u = new URL(url)
    u.searchParams.set('max_age', String(seconds))
    return u.toString()
  } catch (_) {
    return url
  }
}

/**
 * 诊断日志行（借鉴抖音 dy-download.log）：结构化的单行文本，交给调用方落盘。
 */
function logLine(tag, obj) {
  const ts = new Date().toISOString()
  let extra = ''
  try { extra = typeof obj === 'string' ? obj : JSON.stringify(obj) } catch (_) { extra = String(obj) }
  return `[${ts}] ${tag} ${extra}`.slice(0, 500)
}

/**
 * 完整探测流程：原 URL + 各备份 URL × Referer 梯度，返回第一个可用组合。
 * 这是给抖音存图调用的主入口。任何异常都返回 usable:false，由调用方放行原行为。
 * @param {string} url
 * @param {{pageUrl?:string, videoId?:string}} ctx
 * @param {function} probeFn 注入的探测函数
 * @param {object} opts {timeout, tryBackup, longCache}
 * @returns {Promise<{usable:boolean, url:string, referer:string|null, reason:string, tried:Array}>}
 */
async function resolve(url, ctx, probeFn, opts = {}) {
  const fallback = { usable: false, url, referer: null, reason: 'not-resolved', tried: [] }
  if (!url || !/^https?:/i.test(url)) return fallback
  const tried = []
  const candidates = [url]
  if (opts.tryBackup !== false) candidates.push(...backupUrls(url))

  for (const cand of candidates) {
    const finalUrl = opts.longCache ? withLongCache(cand) : cand
    const r = await pickReferer(finalUrl, ctx, probeFn, opts)
    for (const t of r.tried) tried.push({ url: finalUrl, ...t })
    if (r.reason === 'ok') {
      return { usable: true, url: finalUrl, referer: r.referer, reason: 'ok', label: r.label, tried }
    }
  }
  // 全失败：从所有尝试里挑一个最有诊断价值的原因回传（而不是笼统的 not-resolved）
  const order = ['http-403', 'bad-text', 'text-body', 'empty-body', 'http-4xx', 'http-5xx', 'net-error', 'transport']
  const reason = order.find((k) => tried.some((t) => t.reason === k)) || 'not-resolved'
  return { ...fallback, reason, tried }
}

module.exports = {
  refererVariants,
  classifyProbe,
  probeOne,
  pickReferer,
  backupUrls,
  withLongCache,
  logLine,
  resolve,
  MEDIA_RE,
  TEXT_RE,
  BAD_TEXT,
}
