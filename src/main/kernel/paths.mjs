import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const APP_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))
export const VERSION = '2.0.8'

export function home() {
  return process.env.JUKAN_HOME ? path.resolve(process.env.JUKAN_HOME) : path.join(os.homedir(), '.jukan')
}
export function ensureHome() {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
}
export function dataFile(name) {
  return path.join(home(), name)
}
export function logsDir() {
  return path.join(home(), 'logs')
}
export function assetCacheDir() {
  return path.join(home(), 'asset-cache')
}
export function assetsDir(...parts) {
  return path.join(APP_ROOT, 'assets', ...parts)
}
export function platformsDir() {
  return process.env.JUKAN_PLATFORMS_DIR ? path.resolve(process.env.JUKAN_PLATFORMS_DIR) : path.join(APP_ROOT, 'platforms')
}
export function preloadPath(name) {
  return path.join(APP_ROOT, 'src', 'preload', name)
}
export function rendererPath(...parts) {
  return path.join(APP_ROOT, 'src', 'renderer', ...parts)
}
let clarityCache = ''
export function claritySource() {
  if (!clarityCache) clarityCache = fs.readFileSync(preloadPath('video-clarity.js'), 'utf8')
  return clarityCache
}
let favoriteCache = ''
export function favoriteSource() {
  if (!favoriteCache) favoriteCache = fs.readFileSync(preloadPath('quick-favorite.js'), 'utf8')
  return favoriteCache
}
