/**
 * 图文原图下载（纯函数）：只做校验、URL 过滤、扩展名嗅探与文件名清理，不访问网络/磁盘。
 * 原则：绝不改写图片 URL（CDN 签名与完整 URL 绑定，改参数必 403）；带水印模板一律丢弃。
 */
const WATERMARK_RX = /tplv-dy-water|watermark/i

export function isWatermarkedUrl(url) {
  return WATERMARK_RX.test(String(url || ''))
}

/** 校验平台提取脚本返回的数据：只保留 http(s) 且非水印的原图链接，标题/作者裁剪。 */
export function normalizeGallery(raw, { max = 80 } = {}) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '未检测到图文作品数据' }
  if (raw.ok === false) return { ok: false, error: String(raw.error || '未检测到图文作品数据').slice(0, 200) }
  const images = []
  const seen = new Set()
  for (const item of Array.isArray(raw.images) ? raw.images : []) {
    if (typeof item !== 'string') continue
    const url = item.trim()
    if (!/^https?:\/\//i.test(url) || url.length > 4096) continue
    if (isWatermarkedUrl(url) || seen.has(url)) continue
    seen.add(url)
    images.push(url)
    if (images.length >= max) break
  }
  if (!images.length) return { ok: false, error: '没有找到可下载的无水印原图（当前页面可能不是图文作品）' }
  return {
    ok: true,
    id: String(raw.id || '').slice(0, 64),
    title: String(raw.title || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200),
    author: String(raw.author || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80),
    images,
  }
}

/** 按文件头 → Content-Type → URL 后缀判断图片扩展名；HTML 错误页不算图片。 */
export function sniffImageExt(buf, contentType = '', url = '') {
  const b = buf && buf.length ? buf : null
  if (b) {
    const head = b.subarray(0, 64).toString('utf8').trimStart().toLowerCase()
    if (head.startsWith('<') && /^<(?:!doctype|html|head|body|\?xml)/.test(head)) return ''
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
    if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp'
    if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('ascii', 0, 6))) return 'gif'
    if (b.length >= 12 && b.toString('ascii', 4, 8) === 'ftyp') {
      const brand = b.toString('ascii', 8, 12)
      if (/^avi[fs]$/.test(brand)) return 'avif'
      if (/^(heic|heix|mif1|msf1)$/.test(brand)) return 'heic'
    }
    if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'bmp'
  }
  const ct = String(contentType || '').toLowerCase()
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return 'jpg'
  if (ct.includes('image/png')) return 'png'
  if (ct.includes('image/webp')) return 'webp'
  if (ct.includes('image/gif')) return 'gif'
  if (ct.includes('image/avif')) return 'avif'
  if (ct.includes('image/heic') || ct.includes('image/heif')) return 'heic'
  // 只有泛型/空 Content-Type 才参考 URL 后缀；text/html 等错误响应直接拒绝
  if (!ct || ct.includes('octet-stream') || ct.startsWith('image/')) {
    const m = /\.(jpe?g|png|webp|gif|avif|heic|bmp)(?:[?#]|$)/i.exec(String(url || ''))
    if (m) return m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase()
  }
  return ''
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** Windows/macOS 通用的路径片段清理：非法字符、控制字符、首尾点空格、保留设备名、长度上限。 */
export function sanitizeSegment(name, { max = 60, fallback = '未命名' } = {}) {
  let s = String(name == null ? '' : name)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  s = s.replace(/[. ]+$/g, '')
  if (max > 0 && s.length > max) s = s.slice(0, max)
  s = s.trim().replace(/[. ]+$/g, '')
  if (!s) return fallback
  if (RESERVED.test(s)) s = `_${s}`
  return s
}

/** 作品文件夹名：作者 - 标题 (作品ID)，避免同名作品互相覆盖。 */
export function galleryFolderName({ author, title, id } = {}) {
  const a = sanitizeSegment(author || '', { max: 24, fallback: '' })
  const t = sanitizeSegment(title || '', { max: 40, fallback: '' })
  const sid = sanitizeSegment(String(id || ''), { max: 24, fallback: '' })
  let base = [a, t].filter(Boolean).join(' - ')
  if (!base) base = sid || '聚看原图'
  if (sid && !base.includes(sid)) base = `${base} (${sid})`
  return sanitizeSegment(base, { max: 96, fallback: '聚看原图' })
}

/** 下载后的文件名：001.jpg / 002.webp … 保持作品原顺序。 */
export function galleryFileName(index, ext) {
  const n = String(Math.max(0, Math.floor(Number(index) || 0)) + 1).padStart(3, '0')
  const e = String(ext || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
  return `${n}.${e === 'jpeg' ? 'jpg' : e}`
}
