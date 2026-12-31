/**
 * 设置 schema：唯一真源。存储校验、设置页自动渲染、重启提示都由它派生。
 * 定位：纯播放工具——只保留真正影响「看视频」的项，不再放任何占位/预留开关。
 * 字段：key / group / type / default / label / desc / restart / hidden / values
 * type: bool | enum | startPlatform | platform
 */
export const SETTINGS_GROUPS = [
  { id: 'play', label: '播放' },
  { id: 'general', label: '通用' },
]

export const SETTINGS_SCHEMA = [
  { key: 'powerMode', group: 'play', type: 'enum', values: ['auto', 'saver', 'balanced', 'performance'], default: 'auto', label: '功耗策略', desc: 'auto 按电池/电量/全屏自动切档；saver 锁核显省电；performance 允许独显', restart: true },
  { key: 'hardwareDecode', group: 'play', type: 'enum', values: ['auto', 'on', 'off'], default: 'auto', label: '硬件解码', desc: 'auto 能硬解就硬解；on 允许系统 HEVC 硬解；off 强制软解（启动参数）', restart: true },
  { key: 'disableGpu', group: 'play', type: 'bool', default: false, label: '关闭 GPU 加速', desc: '老显卡 / 坏驱动兜底', restart: true },
  { key: 'preventSleep', group: 'play', type: 'bool', default: true, label: '播放时阻止休眠', desc: '只阻止系统睡眠；可见播放时才同时阻止息屏', restart: false },
  { key: 'pauseWhenMinimized', group: 'play', type: 'bool', default: false, label: '最小化 / 锁屏暂停播放', desc: '窗口不可见时自动暂停，避免后台白烧解码与 GPU', restart: false },
  { key: 'videoPopup', group: 'play', type: 'bool', default: true, label: '视频弹独立窗', desc: '点开视频页时开独立视频窗', restart: false },
  { key: 'defaultMute', group: 'play', type: 'bool', default: false, label: '默认静音播放', desc: '开启后视频起播保持静音；关闭（默认）时持续解除网页/站点播放器自带的静音与零音量，正常出声', restart: false },
  { key: 'clarityBoost', group: 'play', type: 'enum', values: ['off', 'soft', 'standard', 'strong'], default: 'standard', label: '老片画质增强', desc: '仅对低分辨率老片源施加轻量锐化与对比度/饱和度提升，不覆盖视频画面、高清片源保持原画；off 完全关闭', restart: false },
  { key: 'globalHotkeys', group: 'play', type: 'bool', default: true, label: '全局热键', desc: '老板键等系统级热键；关掉只保留窗口内热键', restart: false },
  { key: 'startPlatform', group: 'general', type: 'startPlatform', default: 'last', label: '启动平台', desc: 'last = 上次停留的平台', restart: false },
  { key: 'closeToTray', group: 'general', type: 'bool', default: true, label: '关闭到托盘', desc: '点关闭按钮时隐藏到系统托盘，托盘菜单可真正退出', restart: false },
  { key: 'assetCache', group: 'general', type: 'bool', default: true, label: '素材缓存', desc: '图片/封面等素材落盘缓存，上限 2GB，下次启动直接显示上次缓存的素材', restart: true },
  { key: 'downloadDir', group: 'general', type: 'path', default: '', placeholder: '留空 = 下载目录\\聚看原图', label: '原图下载目录', desc: '图文原图保存到哪个文件夹（按「作者 - 标题 (作品ID)」自动建子目录）；点「选择…」挑文件夹，留空 = 系统下载目录下的「聚看原图」', restart: false },
  { key: 'userscripts', group: 'general', type: 'bool', default: true, label: '用户脚本', desc: '在匹配的平台页面注入油猴式 .user.js 脚本；安装与管理见下方「用户脚本」区域', restart: false },
  { key: 'userscriptAutoUpdate', group: 'general', type: 'bool', default: true, label: '脚本自动更新', desc: '启动 20 秒后及每 6 小时自动检查已安装脚本的新版本（按 @version 比较）', restart: false },
  { key: 'lastPlatform', group: 'general', type: 'platform', default: '', label: '上次平台', desc: '自动维护', hidden: true },
]

export const SCHEMA_BY_KEY = Object.fromEntries(SETTINGS_SCHEMA.map((s) => [s.key, s]))
