/** 远程页面只允许的最小白名单权限：页面内全屏、写剪贴板、DRM（Widevine 等）。其余一律拒绝。 */
const SAFE_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'mediaKeySystem'])

/** Electron 安全清单 #5：不给远程内容开权限。未设处理函数时默认全部批准，必须逐会话显式拒绝。 */
export function hardenSession(ses, logger) {
  if (!ses) return
  try {
    if (ses.__jukanHarden) return
    ses.__jukanHarden = true
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      const allow = SAFE_PERMISSIONS.has(permission)
      if (!allow) logger.info('security', `拒绝页面权限请求: ${permission}`)
      callback(allow)
    })
    ses.setPermissionCheckHandler((_wc, permission) => SAFE_PERMISSIONS.has(permission))
  } catch (e) {
    logger.warn('security', `会话权限加固失败: ${(e && e.message) || e}`)
  }
}
