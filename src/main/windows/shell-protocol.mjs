/**
 * 壳层静态资源协议：jukan://shell/* → src/renderer/shell/*；
 * jukan://shell/platform-icons/* → assets/icons/*（仅白名单文件名，供页签/记录显示平台图标）。
 */
import { protocol, net } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { rendererPath, assetsDir } from '../kernel/paths.mjs'

export function platformIconFile(id) {
  if (!/^[a-z0-9_-]{1,32}$/i.test(String(id || ''))) return null
  for (const ext of ['svg', 'png']) {
    const name = `${id}.${ext}`
    if (fs.existsSync(assetsDir('icons', name))) return name
  }
  return null
}

function safeResolve(baseDir, rel) {
  const file = path.resolve(baseDir, rel)
  return file !== baseDir && file.startsWith(baseDir + path.sep) ? file : null
}

export function registerShellProtocol() {
  const baseDir = path.resolve(rendererPath('shell'))
  const iconsDir = path.resolve(assetsDir('icons'))
  protocol.handle('jukan', (request) => {
    try {
      const url = new URL(request.url)
      if (url.host !== 'shell') return new Response('not found', { status: 404 })
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
      let root = baseDir
      if (rel.startsWith('platform-icons/')) {
        root = iconsDir
        const name = rel.slice('platform-icons/'.length)
        if (!/^[a-z0-9_-]{1,40}\.(svg|png)$/i.test(name)) return new Response('forbidden', { status: 403 })
        rel = name
      }
      const file = safeResolve(root, rel)
      if (!file) return new Response('forbidden', { status: 403 })
      return net.fetch(pathToFileURL(file).toString())
    } catch (_) {
      return new Response('bad request', { status: 400 })
    }
  })
}
