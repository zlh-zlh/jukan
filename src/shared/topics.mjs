/** 事件主题单一来源。壳层订阅与主进程 emit 只允许用这里的字符串。 */
export const TOPICS = {
  SETTINGS_CHANGED: 'settings.changed',
  PLATFORM_STATE: 'platform.state',
  PLATFORM_ACTIVATED: 'platform.activated',
  MEDIA_STATE: 'media.state',
  MEDIA_ENDED: 'media.ended',
  ACTION_RESULT: 'player.result',
  SURFACE_CHANGED: 'surface.changed',
  WINDOW_STATE: 'window.state',
  LIBRARY_CHANGED: 'library.changed',
  RESUME_OFFER: 'resume.offer',
  TOAST: 'ui.toast',
  UI_PANEL: 'ui.panel',
  DOWNLOADS_CHANGED: 'downloads.changed',
}

export const TOPIC_LIST = Object.values(TOPICS)
