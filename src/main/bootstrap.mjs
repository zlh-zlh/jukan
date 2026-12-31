import { app, globalShortcut, protocol } from 'electron'
import path from 'node:path'
import { ensureHome, VERSION, assetCacheDir } from './kernel/paths.mjs'
import { logger } from './kernel/logger.mjs'
import { registry } from './platform/registry.mjs'
import { settings } from './kernel/settings.mjs'
import { computeBootFlags, applyBootFlags } from './kernel/boot-flags.mjs'
import { findDeepLink, parseDeepLink } from './platform/deeplink.mjs'
import { start } from './app.mjs'

if (process.argv.includes('--uninstall-clean')) {
  // 清单式卸载清理：按 install-manifest.json 删缓存/用户数据/注册表项后立刻退出（不开窗、不抢单实例锁）
  // 不能在这里顶层 await app.whenReady()：模块求值未完成时 Electron 不会派发 ready，会卡死
  app.whenReady().then(async () => {
    try {
      const { runUninstallClean } = await import('./uninstall/runtime.mjs')
      app.exit(runUninstallClean({ purgeUser: process.argv.includes('--purge-user') }))
    } catch (_) {
      app.exit(1)
    }
  })
} else {
ensureHome()
// 壳层页面走自定义协议（标准 + 安全源），保证 ES Module 与严格 CSP 可用
protocol.registerSchemesAsPrivileged([
  { scheme: 'jukan', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])
await registry.init()
settings.init({ platformIds: registry.ids() })
const bootFlags = computeBootFlags({ settings, platform: process.platform, cacheDir: assetCacheDir() })
applyBootFlags(app, bootFlags)
logger.info('app', `聚看 ${VERSION} 启动，启动参数: ${bootFlags.join(' ') || '(无)'}`)

const initialLink = findDeepLink(process.argv)
let ctl = null
let pendingLink = initialLink
let canRun = true
if (!process.env.JUKAN_E2E) {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    canRun = false
    app.quit()
  } else {
    // 单实例：第二个实例只负责把深链/焦点交回已运行实例
    try {
      if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient('jukan', process.execPath, [path.resolve(process.argv[1])])
      else app.setAsDefaultProtocolClient('jukan')
    } catch (_) {}
    app.on('second-instance', (_e, argv) => {
      if (!ctl) return
      ctl.focusMain()
      const link = findDeepLink(argv)
      if (link) ctl.deepLink(link)
    })
    app.on('open-url', (e, url) => {
      e.preventDefault()
      const link = parseDeepLink(url)
      if (!link) return
      if (!ctl) {
        pendingLink = link // 主进程还没装配好：先记下，启动完成后再打开
        return
      }
      ctl.focusMain()
      ctl.deepLink(link)
    })
  }
}

if (canRun) {
  app.whenReady()
    .then(async () => {
      const { registerInstall } = await import('./uninstall/runtime.mjs')
      const man = registerInstall()
      logger.info('app', `安装清单已更新: ${man.entries.length} 条路径 / ${man.registry.length} 个注册表项`)
      ctl = await start({ bootFlags })
      if (pendingLink) ctl.deepLink(pendingLink)
    })
    .catch((err) => {
      logger.error('app', `启动失败: ${(err && err.stack) || err}`)
      app.exit(1)
    })
}

app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => {
  try {
    globalShortcut.unregisterAll()
  } catch (_) {}
})
process.on('uncaughtException', (err) => {
  logger.error('app', `uncaughtException: ${(err && err.stack) || err}`)
})
process.on('unhandledRejection', (err) => {
  logger.error('app', `unhandledRejection: ${(err && err.stack) || err}`)
})
}
