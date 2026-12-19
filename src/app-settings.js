/**
 * 应用设置（通用 / 播放 / 窗口 / 缓存位置）
 *
 * 与日志设置（logging.json）分开保存，统一放在家目录隐藏目录 ~/.jukan/ 下：
 *   ~/.jukan/settings.json（权限 600）
 *
 * 纯 Node、不引用 electron：启动参数（硬件解码、缓存目录、启动平台）需要在 app ready
 * 之前读取，主进程在文件最顶部调用 init() 即可；也方便单独自测。
 *
 * 字段：
 *   hardwareDecode: 'auto' | 'on' | 'off'   硬件解码（重启生效）
 *   videoPopup:     boolean                 点击视频是否弹独立窗口（抖音始终不弹）
 *   closeToTray:    boolean                 点关闭按钮时收进托盘继续播放
 *   minimizeToTray: boolean                 点最小化时收进托盘而不是留在任务栏
 *   autostart:      boolean                 开机自动启动（Linux 写 ~/.config/autostart/jukan.desktop）
 *   startPlatform:  'last' | 平台 id         启动时打开哪个平台；'last' = 上次停留的平台
 *   lastPlatform:   平台 id                 记录上次停留的平台（应用自动维护）
 *   precache:       boolean                 是否采集素材预缓存（关闭后不再采集新封面）
 *   preventSleep:   boolean                 播放视频时阻止屏幕关闭/系统睡眠
 *   cacheDir:       string                  素材预缓存目录，空串 = 默认 userData/asset-cache
 */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

const PLATFORM_IDS = ['tencent', 'iqiyi', 'youku', 'bili', 'douyin']

const DEFAULTS = {
  hardwareDecode: 'auto',
  videoPopup: true,
  closeToTray: true,
  minimizeToTray: false,
  autostart: false,
  startPlatform: 'last',
  lastPlatform: 'tencent',
  precache: true,
  preventSleep: true,
  cacheDir: '',
}

let file = ''
let data = { ...DEFAULTS }
let loaded = false

function isPlatformId(v) {
  return typeof v === 'string' && PLATFORM_IDS.includes(v)
}

function sanitize(raw) {
  const out = { ...DEFAULTS }
  if (!raw || typeof raw !== 'object') return out
  if (['auto', 'on', 'off'].includes(raw.hardwareDecode)) out.hardwareDecode = raw.hardwareDecode
  if (typeof raw.videoPopup === 'boolean') out.videoPopup = raw.videoPopup
  if (typeof raw.closeToTray === 'boolean') out.closeToTray = raw.closeToTray
  if (typeof raw.minimizeToTray === 'boolean') out.minimizeToTray = raw.minimizeToTray
  if (typeof raw.autostart === 'boolean') out.autostart = raw.autostart
  if (raw.startPlatform === 'last' || isPlatformId(raw.startPlatform)) out.startPlatform = raw.startPlatform
  if (isPlatformId(raw.lastPlatform)) out.lastPlatform = raw.lastPlatform
  if (typeof raw.precache === 'boolean') out.precache = raw.precache
  if (typeof raw.preventSleep === 'boolean') out.preventSleep = raw.preventSleep
  if (typeof raw.cacheDir === 'string') out.cacheDir = raw.cacheDir.trim()
  return out
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
    try {
      fs.chmodSync(file, 0o600)
    } catch (_) {}
  } catch (_) {}
}

/** 读取配置；opts.dir 可覆盖根目录（测试用），默认 ~/.jukan */
function init(opts = {}) {
  const base = opts.dir || path.join(os.homedir(), '.jukan')
  file = path.join(base, 'settings.json')
  data = { ...DEFAULTS }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    data = sanitize(raw)
  } catch (_) {
    /* 首次启动或文件损坏：使用默认值，下次保存时重建 */
  }
  loaded = true
  return { ...data }
}

function ensure() {
  if (!loaded) init()
}

function getAll() {
  ensure()
  return { ...data }
}

function get(key) {
  ensure()
  return data[key]
}

function update(patch = {}) {
  ensure()
  const next = { ...data }
  if (patch && typeof patch === 'object') {
    if (patch.hardwareDecode !== undefined && ['auto', 'on', 'off'].includes(patch.hardwareDecode)) {
      next.hardwareDecode = patch.hardwareDecode
    }
    if (patch.videoPopup !== undefined) next.videoPopup = !!patch.videoPopup
    if (patch.closeToTray !== undefined) next.closeToTray = !!patch.closeToTray
    if (patch.minimizeToTray !== undefined) next.minimizeToTray = !!patch.minimizeToTray
    if (patch.autostart !== undefined) next.autostart = !!patch.autostart
    if (patch.startPlatform !== undefined && (patch.startPlatform === 'last' || isPlatformId(patch.startPlatform))) {
      next.startPlatform = patch.startPlatform
    }
    if (isPlatformId(patch.lastPlatform)) next.lastPlatform = patch.lastPlatform
    if (patch.precache !== undefined) next.precache = !!patch.precache
    if (patch.preventSleep !== undefined) next.preventSleep = !!patch.preventSleep
    if (patch.cacheDir !== undefined && typeof patch.cacheDir === 'string') next.cacheDir = patch.cacheDir.trim()
  }
  data = next
  persist()
  return { ...data }
}

/** 恢复默认设置：保留缓存目录与上次平台，避免重置后素材搬家或启动平台突兀变化 */
function reset() {
  ensure()
  data = { ...DEFAULTS, cacheDir: data.cacheDir, lastPlatform: data.lastPlatform }
  persist()
  return { ...data }
}

function pathOf() {
  ensure()
  return file
}

function defaults() {
  return { ...DEFAULTS }
}

module.exports = { init, get, getAll, update, reset, pathOf, defaults, DEFAULTS, PLATFORM_IDS }
