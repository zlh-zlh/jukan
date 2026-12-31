/**
 * 清单式卸载的 Electron 接线：
 *   registerInstall()    —— 每次启动更新 install-manifest.json（安装目录、数据目录、缓存目录、协议注册表项）；
 *   runUninstallClean()  —— `Jukan.exe --uninstall-clean [--purge-user]` 卸载清理：按清单删缓存/用户数据/注册表项。
 * NSIS 卸载器（build-res/installer.nsh 的 customUnInstall）先调用清理再删安装目录，两段互不重复。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { app } from 'electron'
import { home, logsDir, assetCacheDir, VERSION } from '../kernel/paths.mjs'
import { ensureManifest, loadManifest, fallbackEntries, planCleanup, applyFileCleanup } from './manifest.mjs'

export function registerInstall() {
  // 便携版每次运行会解到临时目录再启动，不能把那当成「安装目录」登记；协议仍由程序自注册，照常记录
  const portable = !!process.env.PORTABLE_EXECUTABLE_DIR
  const installed = app.isPackaged && !portable
  return ensureManifest({
    homeDir: home(),
    version: VERSION,
    packaged: installed,
    installDir: installed ? path.dirname(process.execPath) : '',
    exePath: installed ? process.execPath : '',
    userDataDir: app.getPath('userData'),
    dataDir: home(),
    logsDir: logsDir(),
    cacheDir: assetCacheDir(),
    recordProtocol: app.isPackaged,
  })
}

export function runUninstallClean({ purgeUser = false } = {}) {
  const dataDir = home()
  const userDataDir = app.getPath('userData')
  const man = loadManifest(dataDir) || {
    schema: 1,
    app: 'jukan',
    entries: fallbackEntries({ dataDir, logsDir: logsDir(), cacheDir: assetCacheDir(), userDataDir }),
    registry: [],
  }
  const plan = planCleanup(man, { purgeUser, roots: [dataDir, userDataDir] })
  const files = applyFileCleanup(plan)
  let registryDeleted = 0
  if (process.platform === 'win32') {
    for (const r of plan.registry) {
      try {
        const args = ['delete', `${r.hive}\\${r.key}`]
        if (r.name) args.push('/v', r.name)
        args.push('/f')
        execFileSync('reg.exe', args, { stdio: 'ignore', windowsHide: true })
        registryDeleted += 1
      } catch (_) {
        // 键不存在或权限不足：忽略，保证重复执行是幂等的
      }
    }
  }
  const summary = {
    at: new Date().toISOString(),
    purgeUser,
    removed: files.removed,
    failed: files.failed,
    registry: plan.registry,
    registryDeleted,
    skipped: plan.skipped.length,
  }
  try {
    fs.writeFileSync(path.join(os.tmpdir(), 'jukan-uninstall.log'), JSON.stringify(summary, null, 2), 'utf8')
  } catch (_) {}
  return files.failed.length ? 1 : 0
}
