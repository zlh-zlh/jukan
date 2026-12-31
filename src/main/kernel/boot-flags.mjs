/** 启动参数：必须在 app ready 之前一次性算好。 */
export function computeBootFlags({ settings, platform = process.platform, cacheDir = '' }) {
  const flags = []
  const hw = settings.get('hardwareDecode')
  if (hw === 'off') flags.push('--disable-accelerated-video-decode')
  else if (hw === 'on') {
    flags.push('--ignore-gpu-blocklist')
    if (platform === 'win32') flags.push('--enable-features=PlatformHEVCDecoderSupport')
  }
  const disableGpu = !!settings.get('disableGpu')
  if (disableGpu) flags.push('--disable-gpu')
  else {
    // 只按功耗策略派生（Chromium 内置开关，零依赖）；disableGpu 优先。
    const mode = settings.get('powerMode')
    if (mode === 'saver') flags.push('--force_low_power_gpu')
    else if (mode === 'performance') flags.push('--force_high_performance_gpu')
  }
  // 素材缓存：磁盘 HTTP 缓存上限 2GB（跨启动保留，下次打开直接复用上次缓存的图片/封面等素材）
  if (settings.get('assetCache') !== false) {
    flags.push(`--disk-cache-size=${2 * 1024 * 1024 * 1024}`)
    if (cacheDir) flags.push(`--disk-cache-dir=${cacheDir}`)
  }
  if (platform === 'win32') flags.push('--disable-gpu-sandbox')
  return flags
}

export function applyBootFlags(app, flags) {
  for (const flag of flags) {
    const body = flag.replace(/^--/, '')
    const i = body.indexOf('=')
    if (i < 0) app.commandLine.appendSwitch(body)
    else app.commandLine.appendSwitch(body.slice(0, i), body.slice(i + 1))
  }
}
