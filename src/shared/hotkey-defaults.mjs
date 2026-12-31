/** 默认热键表（2.0.1：8 条基础上补全屏与页面缩放；改动经 hotkeys:update 落到 hotkeys.json）。 */
export const DEFAULT_HOTKEYS = [
  { action: 'playPause', label: '播放 / 暂停', keys: ['Space'], scope: 'window' },
  { action: 'seekBack', label: '后退 5 秒', keys: ['Left'], scope: 'window', arg: 5 },
  { action: 'seekFwd', label: '前进 5 秒', keys: ['Right'], scope: 'window', arg: 5 },
  { action: 'volumeUp', label: '音量 +', keys: ['Up'], scope: 'window' },
  { action: 'volumeDown', label: '音量 −', keys: ['Down'], scope: 'window' },
  { action: 'mute', label: '静音切换', keys: ['M'], scope: 'window' },
  { action: 'toggleTopmost', label: '窗口置顶', keys: ['T'], scope: 'window' },
  { action: 'toggleFullscreen', label: '全屏 / 退出全屏', keys: ['F11'], scope: 'window' },
  { action: 'zoomIn', label: '页面放大', keys: ['Ctrl+='], scope: 'window' },
  { action: 'zoomOut', label: '页面缩小', keys: ['Ctrl+-'], scope: 'window' },
  { action: 'zoomReset', label: '页面缩放重置', keys: ['Ctrl+0'], scope: 'window' },
  { action: 'bossKey', label: '老板键', keys: ['Ctrl+Alt+H'], scope: 'global' },
]
