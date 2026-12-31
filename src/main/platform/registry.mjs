import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { platformsDir } from '../kernel/paths.mjs'
import { logger } from '../kernel/logger.mjs'

const SLOTS = ['推荐', '电视剧', '电影', '综艺', '纪录片', '体育', '游戏']

let list = []
let byId = new Map()
let issues = []

function asRegexList(v) {
  if (v === undefined) return []
  const arr = Array.isArray(v) ? v : [v]
  return arr.filter((r) => r instanceof RegExp)
}

function validate(desc, dirName) {
  const errs = []
  if (!desc || typeof desc !== 'object') return ['没有 export default 对象']
  const isId = (s) => typeof s === 'string' && /^[a-z][a-z0-9_-]{1,24}$/.test(s)
  if (!isId(desc.id)) errs.push('id 非法')
  else if (desc.id !== dirName) errs.push(`id(${desc.id}) 必须与目录名(${dirName})一致`)
  if (typeof desc.order !== 'number') errs.push('order 必须是数字')
  if (typeof desc.name !== 'string' || !desc.name.trim()) errs.push('name 缺失')
  if (typeof desc.brand !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(desc.brand)) errs.push('brand 必须是十六进制颜色')
  if (typeof desc.partition !== 'string' || !desc.partition.startsWith('persist:')) errs.push('partition 必须以 persist: 开头')
  for (const k of ['home', 'search']) {
    if (typeof desc[k] !== 'string' || !/^https?:\/\//.test(desc[k])) errs.push(`${k} 必须是 http(s) URL`)
  }
  if (!desc.channels || typeof desc.channels !== 'object' || !Object.keys(desc.channels).length) errs.push('channels 不能为空')
  else {
    for (const [c, u] of Object.entries(desc.channels)) {
      if (typeof u !== 'string' || !/^https?:\/\//.test(u)) errs.push(`频道 ${c} 的 URL 非法`)
    }
  }
  if (!desc.url || typeof desc.url.looksLikeVideo !== 'function') errs.push('url.looksLikeVideo(u) 缺失')
  if (!desc.key || typeof desc.key.canonical !== 'function') errs.push('key.canonical(u) 缺失')
  if (!desc.login || !Array.isArray(desc.login.cookies)) errs.push('login.cookies 缺失')
  return errs
}

/** 顶栏频道拆分：7 个常显槽位（缺则用别名顶替，再不足按平台优先级补齐），其余进溢出。 */
export function splitNav(p) {
  if (!p || !p.channels) return { visible: [], overflow: [] }
  const visible = []
  const used = new Set()
  for (const slot of SLOTS) {
    let label = null
    if (slot in p.channels) label = slot
    else {
      const alias = p.navAlias && p.navAlias[slot]
      if (alias && alias in p.channels) label = alias
    }
    if (!label) continue
    used.add(label)
    visible.push({ key: label, label, url: p.channels[label], slot, aliased: label !== slot })
  }
  if (visible.length < SLOTS.length) {
    for (const name of p.navPriority || Object.keys(p.channels)) {
      if (visible.length >= SLOTS.length) break
      if (used.has(name) || !(name in p.channels)) continue
      used.add(name)
      visible.push({ key: name, label: name, url: p.channels[name], slot: null, extra: true })
    }
  }
  const overflow = Object.keys(p.channels)
    .filter((c) => !used.has(c))
    .map((c) => ({ key: c, label: c, url: p.channels[c] }))
  return { visible, overflow }
}

export const registry = {
  async init() {
    const dir = platformsDir()
    list = []
    byId = new Map()
    issues = []
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())
    } catch (e) {
      issues.push({ id: '(dir)', errors: [`平台目录不可读: ${dir}`] })
      return this
    }
    for (const ent of entries) {
      const indexFile = path.join(dir, ent.name, 'index.mjs')
      if (!fs.existsSync(indexFile)) continue
      let desc
      try {
        const mod = await import(pathToFileURL(indexFile).href)
        desc = mod.default
      } catch (e) {
        issues.push({ id: ent.name, errors: [`加载失败: ${(e && e.message) || e}`] })
        continue
      }
      const errs = validate(desc, ent.name)
      if (desc && desc.url) {
        desc.url = { videoWindow: asRegexList(desc.url.videoWindow), looksLikeVideo: desc.url.looksLikeVideo }
      }
      if (desc && !desc.navAlias) desc.navAlias = {}
      if (errs.length) {
        issues.push({ id: ent.name, errors: errs })
        continue
      }
      if (byId.has(desc.id)) {
        issues.push({ id: desc.id, errors: ['id 重复'] })
        continue
      }
      desc.dir = path.join(dir, ent.name)
      desc.nav = splitNav(desc)
      list.push(desc)
      byId.set(desc.id, desc)
    }
    list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    if (issues.length) logger.warn('registry', `平台注册表自检有 ${issues.length} 条问题`, issues)
    logger.info('registry', `已加载 ${list.length} 个平台包: ${list.map((p) => p.id).join(', ')}`)
    return this
  },
  list() {
    return list
  },
  ids() {
    return list.map((p) => p.id)
  },
  get(id) {
    return byId.get(id)
  },
  splitNav,
  selfCheck() {
    return {
      ok: issues.length === 0,
      count: list.length,
      platforms: list.map((p) => ({ id: p.id, name: p.name, order: p.order, channels: Object.keys(p.channels).length, features: p.capabilities || {} })),
      issues,
    }
  },
}
