import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const SRC = path.join(ROOT, 'src')

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'out') continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const files = walk(SRC).filter((f) => /\.(mjs|js|html|css)$/.test(f))
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/')
const platformIds = fs
  .readdirSync(path.join(ROOT, 'platforms'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log('  ok', name)
}

check('核心源码零平台 id 字面量（平台只在 platforms/ 出现）', () => {
  const hits = []
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8')
    for (const id of platformIds) {
      const re = new RegExp(`\\b${id}\\b`, 'i')
      if (re.test(text)) hits.push(`${rel(f)}: ${id}`)
    }
  }
  assert.deepEqual(hits, [], `发现平台 id 硬编码: ${hits.join('; ')}`)
})

check('依赖方向：平台层不 import 播放/窗口/数据；播放不 import 窗口/数据；数据不 import 平台/播放/窗口', () => {
  const importsOf = (f) => {
    const text = fs.readFileSync(f, 'utf8')
    return [...text.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] || m[2])
  }
  const resolve = (from, spec) => {
    if (!spec.startsWith('.')) return ''
    return path.resolve(path.dirname(from), spec)
  }
  const issues = []
  for (const f of files.filter((x) => x.endsWith('.mjs'))) {
    const own = rel(f)
    for (const spec of importsOf(f)) {
      const target = resolve(f, spec)
      if (!target) continue
      const t = path.relative(ROOT, target).split(path.sep).join('/')
      if (own.startsWith('src/main/platform/') && /src\/main\/(player|windows|data)\//.test(t)) issues.push(`${own} -> ${t}`)
      if (own.startsWith('src/main/player/') && /src\/main\/(windows|data|platform)\//.test(t)) issues.push(`${own} -> ${t}`)
      if (own.startsWith('src/main/data/') && /src\/main\/(windows|player|platform)\//.test(t)) issues.push(`${own} -> ${t}`)
      if (own.startsWith('src/main/windows/') && /src\/main\/(player|data|platform)\//.test(t)) issues.push(`${own} -> ${t}`)
      if (own.startsWith('src/renderer/') && /src\/main\//.test(t)) issues.push(`${own} -> ${t}`)
      if (own.startsWith('src/main/kernel/') && /src\/main\/(?!kernel\/)/.test(t)) issues.push(`${own} -> ${t}`)
    }
  }
  assert.deepEqual(issues, [], issues.join('; '))
})

check('文件规模：bootstrap ≤ 150 行；单文件 ≤ 600 行', () => {
  const boot = path.join(ROOT, 'src/main/bootstrap.mjs')
  assert.ok(fs.readFileSync(boot, 'utf8').split('\n').length <= 150, 'bootstrap 超过 150 行')
  const big = []
  for (const f of files) {
    const n = fs.readFileSync(f, 'utf8').split('\n').length
    if (n > 600) big.push(`${rel(f)}: ${n}`)
  }
  assert.deepEqual(big, [], big.join('; '))
})

check('平台包自包含：每个目录有 index.mjs，包内任何脚本都不 import 主进程模块', () => {
  const walkPkg = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walkPkg(full, out)
      else if (/\.(mjs|js)$/.test(ent.name)) out.push(full)
    }
    return out
  }
  for (const id of platformIds) {
    const index = path.join(ROOT, 'platforms', id, 'index.mjs')
    assert.ok(fs.existsSync(index), `${id}/index.mjs 缺失`)
    for (const f of walkPkg(path.join(ROOT, 'platforms', id))) {
      const text = fs.readFileSync(f, 'utf8')
      assert.ok(!/src\/main|\.\.\/\.\.\/src|\.\.\/\.\.\/\.\.\/src/.test(text), `${rel(f)} 不得引用主进程源码`)
    }
  }
})

check('壳层页面：无内联脚本、无内联事件属性、CSP 存在', () => {
  const html = fs.readFileSync(path.join(SRC, 'renderer/shell/index.html'), 'utf8')
  assert.match(html, /Content-Security-Policy/)
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), '发现内联 <script>')
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html), '发现内联事件属性')
  const js = fs.readFileSync(path.join(SRC, 'renderer/shell/shell.mjs'), 'utf8')
  assert.ok(!/eval\s*\(|new Function/.test(js))
})

check('渲染层只用 window.hub 契约，不直接碰 Node/Electron API', () => {
  for (const f of files.filter((x) => rel(x).startsWith('src/renderer/') && x.endsWith('.mjs'))) {
    const text = fs.readFileSync(f, 'utf8')
    assert.ok(!/require\(|node:|electron/i.test(text), `${rel(f)} 不得引用 Node/Electron`)
  }
})

console.log(`architecture: ${passed} 项通过`)
