/**
 * 平台优化配置加载器
 *
 * 设计（用户诉求，2026-12-17）：
 *   每个平台一个文件夹，文件夹里存着「从该平台官方/第三方 Linux 客户端借鉴来的优化」
 *   的配置（config.json）和说明（README.md）。
 *   在聚看里点到某个平台，就启用那个文件夹里的配置；切走再切回、或改了 config.json
 *   之后重新进来，都会重新读取——改配置不用改主进程代码。
 *
 * 职责边界：
 *   - 只负责「读配置 / 缓存 / 判断某个优化项是否开启 / 记录激活日志」。
 *   - 不含任何网络、下载、浏览器行为；那些逻辑在各平台自己的 patch 模块里（如 douyin/boost.js）。
 *   - 任何读取失败都降级为「该优化关闭」，绝不让配置问题拖垮应用启动或平台切换。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = __dirname
const IDS = ['tencent', 'iqiyi', 'youku', 'bilibili', 'douyin']
// 频道表里 B站 id 是 'bili'，配置文件夹却按全名 'bilibili' 建；这里做一次目录别名。
const DIR_ALIAS = { bili: 'bilibili' }
const CACHE = new Map() // id -> { mtime, cfg }
const ACTIVE = { id: null, at: 0, cfg: null }

/** 某平台文件夹是否存在 config.json */
function configPath(id) {
  return path.join(ROOT, DIR_ALIAS[id] || id, 'config.json')
}

/**
 * 读取并缓存某平台配置。文件被改动（mtime 变化）时自动重载。
 * 返回规范化对象：{ id, name, enabled, features:{key:{enabled,...}}, _loadedAt, _error }
 */
function load(id, { force = false } = {}) {
  if (!id || !/^[a-z0-9_-]+$/.test(id)) return blank(id, 'invalid id')
  const file = configPath(id)
  let stat
  try {
    stat = fs.statSync(file)
  } catch (e) {
    return blank(id, 'no config.json')
  }
  const hit = CACHE.get(id)
  if (!force && hit && hit.mtime === stat.mtimeMs) return hit.cfg

  let cfg
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    cfg = {
      id,
      name: raw.name || id,
      source: raw.source || '',
      note: raw.note || '',
      enabled: raw.enabled !== false, // 缺省视为开启
      features: normalizeFeatures(raw.features),
      _loadedAt: Date.now(),
      _error: null,
    }
  } catch (e) {
    cfg = blank(id, 'parse error: ' + (e && e.message))
  }
  CACHE.set(id, { mtime: stat.mtimeMs, cfg })
  return cfg
}

function normalizeFeatures(features) {
  const out = {}
  if (!features || typeof features !== 'object') return out
  for (const [key, val] of Object.entries(features)) {
    // 配置项既可以是 {enabled:true,...} 对象，也可以直接是 true/false
    const on = typeof val === 'object' && val !== null ? val.enabled !== false : val !== false
    out[key] = typeof val === 'object' && val !== null
      ? { ...val, enabled: on }
      : { enabled: on }
  }
  return out
}

function blank(id, err) {
  return { id, name: id, enabled: false, features: {}, _loadedAt: 0, _error: err || null }
}

/**
 * 切到某平台时调用：激活该文件夹的配置。
 * 返回激活后的配置，并写入 active 状态供 on/off 判断。
 */
function activate(id) {
  const cfg = load(id)
  ACTIVE.id = id
  ACTIVE.at = Date.now()
  ACTIVE.cfg = cfg
  return cfg
}

/** 当前激活的平台配置 */
function current() {
  return ACTIVE
}

/**
 * 某个优化项当前是否生效。
 * isOn('douyin','preflightProbe') —— 同时要求平台 enabled 且该项 enabled。
 * 可传第二参数为平台 id 覆盖当前激活平台（供后台逻辑按平台查询）。
 */
function isOn(feature, platformId) {
  const id = platformId || ACTIVE.id
  if (!id) return false
  const cfg = id === ACTIVE.id && ACTIVE.cfg ? ACTIVE.cfg : load(id)
  if (!cfg.enabled) return false
  const f = cfg.features && cfg.features[feature]
  return !!(f && f.enabled)
}

/** 列出所有平台及其配置概览（给诊断/UI 用） */
function list() {
  return IDS.map((id) => {
    const cfg = load(id)
    return {
      id,
      name: cfg.name,
      enabled: cfg.enabled,
      features: Object.fromEntries(
        Object.entries(cfg.features).map(([k, v]) => [k, v.enabled]),
      ),
      error: cfg._error,
    }
  })
}

/** 强制重载（改完 config.json 想立即生效时可调用） */
function reload(id) {
  if (id) return load(id, { force: true })
  CACHE.clear()
  return list()
}

module.exports = { load, activate, current, isOn, list, reload, configPath }
