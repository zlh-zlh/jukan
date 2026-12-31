/**
 * 用户脚本（类油猴）元数据纯函数：解析 ==UserScript== 头、URL 匹配、版本比较。
 * 不依赖 Electron / Node，可在主进程与单测中直接使用。
 */

const SPECIAL = /[.+?^${}()|[\]\\]/g
const globToRe = (glob) =>
  new RegExp(
    '^' +
      String(glob)
        .split('*')
        .map((part) => part.replace(SPECIAL, '\\$&'))
        .join('.*') +
      '$',
    'i'
  )

const clip = (v, n) => String(v === undefined || v === null ? '' : v).trim().slice(0, n)

/** 解析脚本源码头部的元数据块；无有效头或缺少 @name 时返回 null。 */
export function parseUserScript(source) {
  if (typeof source !== 'string') return null
  const text = source.replace(/^\uFEFF/, '')
  const start = text.indexOf('==UserScript==')
  if (start < 0) return null
  const end = text.indexOf('==/UserScript==', start)
  if (end < 0) return null
  const meta = {
    name: '',
    namespace: '',
    version: '',
    description: '',
    author: '',
    match: [],
    include: [],
    exclude: [],
    grant: [],
    runAt: 'document-end',
    updateUrl: '',
    downloadUrl: '',
    homepage: '',
    icon: '',
  }
  const body = text.slice(start + '==UserScript=='.length, end)
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/^\s*\/\/\s?/, '').replace(/^\s*\*+\s?/, '').trim()
    if (!line.startsWith('@')) continue
    const m = /^@(\S+)\s*(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const val = m[2].trim()
    if (!val && key !== 'required') continue
    if (key === 'name') {
      if (!meta.name) meta.name = val
    } else if (key === 'namespace') meta.namespace = val
    else if (key === 'version') {
      if (!meta.version) meta.version = val
    } else if (key === 'description') {
      if (!meta.description) meta.description = val
    } else if (key === 'author') {
      if (!meta.author) meta.author = val
    } else if (key === 'match') meta.match.push(val)
    else if (key === 'include') meta.include.push(val)
    else if (key === 'exclude') meta.exclude.push(val)
    else if (key === 'grant') meta.grant.push(val)
    else if (key === 'run-at') meta.runAt = val.toLowerCase()
    else if (key === 'updateurl') {
      if (!meta.updateUrl) meta.updateUrl = val
    } else if (key === 'downloadurl') {
      if (!meta.downloadUrl) meta.downloadUrl = val
    } else if (key === 'homepage' || key === 'homepageurl') meta.homepage = val
    else if (key === 'icon') meta.icon = val
  }
  if (!meta.name) return null
  meta.name = clip(meta.name, 100)
  meta.namespace = clip(meta.namespace, 120)
  meta.version = clip(meta.version, 40)
  meta.description = clip(meta.description, 300)
  meta.author = clip(meta.author, 60)
  meta.match = meta.match.slice(0, 60).map((s) => clip(s, 400))
  meta.include = meta.include.slice(0, 60).map((s) => clip(s, 400))
  meta.exclude = meta.exclude.slice(0, 60).map((s) => clip(s, 400))
  meta.grant = meta.grant.slice(0, 40).map((s) => clip(s, 60))
  meta.updateUrl = clip(meta.updateUrl, 1000)
  meta.downloadUrl = clip(meta.downloadUrl, 1000)
  meta.homepage = clip(meta.homepage, 1000)
  meta.icon = clip(meta.icon, 1000)
  return meta
}

/** 单条规则匹配：支持 Tampermonkey/Chrome 风格 match pattern、通配符 glob 与 /正则/flags。 */
export function matchesPattern(pattern, url) {
  if (typeof pattern !== 'string' || !pattern || typeof url !== 'string') return false
  const p = pattern.trim()
  if (!p) return false
  // /regex/flags
  if (p.startsWith('/')) {
    const last = p.lastIndexOf('/')
    if (last > 0) {
      try {
        const flags = p.slice(last + 1).replace(/[^gimsuy]/g, '')
        return new RegExp(p.slice(1, last), flags).test(url)
      } catch (_) {
        return false
      }
    }
  }
  const m = /^(\*|https?|file):\/\/([^/]*)(\/.*)?$/i.exec(p)
  if (!m) return globToRe(p).test(url)
  let u
  try {
    u = new URL(url)
  } catch (_) {
    return false
  }
  const scheme = m[1].toLowerCase()
  const us = u.protocol.replace(/:$/, '').toLowerCase()
  if (scheme === '*') {
    if (us !== 'http' && us !== 'https') return false
  } else if (scheme !== us) return false
  const host = (m[2] || '').toLowerCase()
  if (host && host !== '*') {
    const uh = u.hostname.toLowerCase()
    const uhost = u.host.toLowerCase()
    const target = host.includes(':') ? uhost : uh
    if (host.startsWith('*.')) {
      const base = host.slice(2)
      if (target !== base && !target.endsWith('.' + base)) return false
    } else if (host.includes('*')) {
      if (!globToRe(host).test(target)) return false
    } else if (target !== host) return false
  }
  const path = m[3] && m[3].length ? m[3] : '/*'
  return globToRe(path).test(u.pathname + u.search + u.hash)
}

/** 地址是否命中脚本：@match 或 @include 至少一条命中，且不命中任何 @exclude。 */
export function matchUserScript(meta, url) {
  if (!meta || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false
  const inc = [].concat(meta.match || [], meta.include || [])
  if (!inc.length) return false
  if (!inc.some((p) => matchesPattern(p, url))) return false
  return !(meta.exclude || []).some((p) => matchesPattern(p, url))
}

/** 版本比较（按点/连字符分段数字比较，缺失段按 0；无法解析时退化为字符串比较）。 */
export function compareVersions(a, b) {
  const pa = String(a || '0').match(/\d+/g) || []
  const pb = String(b || '0').match(/\d+/g) || []
  if (!pa.length || !pb.length) {
    const sa = String(a || '')
    const sb = String(b || '')
    return sa === sb ? 0 : sa > sb ? 1 : -1
  }
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = Number(pa[i] || 0)
    const y = Number(pb[i] || 0)
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

/** 取 URL 的站点标识（host）用于界面展示；非法返回空串。 */
export function hostOf(url) {
  try {
    const u = new URL(String(url || ''))
    return u.host || ''
  } catch (_) {
    return ''
  }
}
