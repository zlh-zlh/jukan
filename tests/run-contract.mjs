import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href)
process.env.JUKAN_HOME = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'jukan2-contract-'))

const { CHANNELS, CHANNEL_LIST } = await imp('src/shared/contracts.mjs')
const { TOPIC_LIST, TOPICS } = await imp('src/shared/topics.mjs')
const { SETTINGS_SCHEMA, SETTINGS_GROUPS } = await imp('src/shared/settings-schema.mjs')
const { registry } = await imp('src/main/platform/registry.mjs')
await registry.init()

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log('  ok', name)
}

check('IPC 契约：通道全部有描述，带校验的通道拒绝空 payload', () => {
  assert.equal(CHANNEL_LIST.length, 51)
  for (const ch of CHANNEL_LIST) {
    const c = CHANNELS[ch]
    assert.equal(typeof c.desc, 'string')
    assert.ok(c.desc.length > 0, ch)
  }
  const noPayload = CHANNEL_LIST.filter((ch) => !CHANNELS[ch].validate)
  assert.ok(noPayload.includes('app:boot') && noPayload.includes('platform:state'))
  for (const ch of CHANNEL_LIST) {
    const c = CHANNELS[ch]
    if (!c.validate || ch === 'library:addCurrent') continue
    assert.throws(() => c.validate(undefined), (e) => e && e.code === 'EINVAL', `${ch} 应拒绝空 payload`)
  }
  assert.deepEqual(CHANNELS['settings:update'].validate({ patch: { videoPopup: false } }), { patch: { videoPopup: false } })
  assert.equal(CHANNELS['platform:switch'].validate({ id: 'tencent' }).id, 'tencent')
  assert.equal(CHANNELS['player:action'].validate({ action: 'seekFwd', arg: 5 }).arg, 5)
  assert.equal(CHANNELS['bus:subscribe'].validate({ topics: ['a', 'a', 'b'] }).topics.length, 2)
  assert.throws(() => CHANNELS['nav:open'].validate({ url: 'javascript:1' }), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['hotkeys:update'].validate({ action: 'mute', keys: ['N'] }), { action: 'mute', keys: ['N'] })
  assert.throws(() => CHANNELS['hotkeys:update'].validate({ action: 'mute', keys: [] }), (e) => e.code === 'EINVAL')
  assert.throws(() => CHANNELS['hotkeys:update'].validate({ action: 'mute', keys: [''] }), (e) => e.code === 'EINVAL')
  assert.equal(CHANNELS['hotkeys:reset'].validate, undefined)
  assert.deepEqual(CHANNELS['resume:decide'].validate({ accept: true }), { accept: true })
  assert.throws(() => CHANNELS['resume:decide'].validate({ accept: 'yes' }), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['logs:tail'].validate({}), { lines: 200 })
  assert.deepEqual(CHANNELS['logs:tail'].validate({ lines: 120 }), { lines: 120 })
  assert.throws(() => CHANNELS['logs:tail'].validate({ lines: 0 }), (e) => e.code === 'EINVAL')
  assert.throws(() => CHANNELS['logs:tail'].validate({ lines: 'many' }), (e) => e.code === 'EINVAL')
  assert.equal(CHANNELS['logs:openDir'].validate, undefined)
  assert.equal(CHANNELS['userscripts:list'].validate, undefined)
  assert.equal(CHANNELS['userscripts:checkUpdates'].validate, undefined)
  assert.equal(CHANNELS['userscripts:importFile'].validate, undefined)
  assert.equal(CHANNELS['userscripts:install'].validate({ url: '  https://x.test/a.user.js  ' }).url, 'https://x.test/a.user.js')
  assert.deepEqual(CHANNELS['userscripts:install'].validate({ source: '// ==UserScript==' }), { source: '// ==UserScript==' })
  assert.throws(() => CHANNELS['userscripts:install'].validate({}), (e) => e.code === 'EINVAL')
  assert.throws(() => CHANNELS['userscripts:install'].validate({ url: 'javascript:alert(1)' }), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['userscripts:toggle'].validate({ id: 'abc', enabled: false }), { id: 'abc', enabled: false })
  assert.throws(() => CHANNELS['userscripts:toggle'].validate({ id: 'abc', enabled: 'no' }), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['userscripts:remove'].validate({ id: 'abc' }), { id: 'abc' })
  assert.equal(CHANNELS['gallery:info'].validate, undefined)
  assert.equal(CHANNELS['gallery:openDir'].validate, undefined)
  assert.deepEqual(CHANNELS['dialog:pickDir'].validate({ title: ' 选择文件夹 ', defaultPath: ' C:/x ' }), { title: '选择文件夹', defaultPath: 'C:/x' })
  assert.deepEqual(CHANNELS['dialog:pickDir'].validate({}), { title: '', defaultPath: '' })
  assert.throws(() => CHANNELS['dialog:pickDir'].validate('bad'), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['gallery:download'].validate({}), { dryRun: false })
  assert.deepEqual(CHANNELS['gallery:download'].validate({ dryRun: true }), { dryRun: true })
  assert.throws(() => CHANNELS['gallery:download'].validate({ dryRun: 'yes' }), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['gallery:download'].validate({ indices: [2, 0, 2] }), { dryRun: false, indices: [2, 0] })
  assert.throws(() => CHANNELS['gallery:download'].validate({ indices: [] }), (e) => e.code === 'EINVAL')
  assert.throws(() => CHANNELS['gallery:download'].validate({ indices: [-1] }), (e) => e.code === 'EINVAL')
  assert.throws(() => CHANNELS['gallery:download'].validate({ indices: [1.5] }), (e) => e.code === 'EINVAL')
  assert.equal(CHANNELS['downloads:list'].validate, undefined)
  assert.equal(CHANNELS['favorites:list'].validate, undefined)
  assert.deepEqual(CHANNELS['favorites:addCurrent'].validate({}), {})
  assert.deepEqual(CHANNELS['favorites:addCurrent'].validate({ platform: 'bili', url: 'https://x.test/v', title: ' t ', category: '动漫' }), { platform: 'bili', url: 'https://x.test/v', title: 't', category: '动漫' })
  assert.deepEqual(CHANNELS['favorites:remove'].validate({ key: 'bili:abc' }), { key: 'bili:abc' })
  assert.deepEqual(CHANNELS['favorites:category'].validate({ key: 'bili:abc', category: '综艺' }), { key: 'bili:abc', category: '综艺' })
  assert.throws(() => CHANNELS['favorites:category'].validate({ key: '', category: '综艺' }), (e) => e.code === 'EINVAL')
  assert.equal(CHANNELS['downloads:clear'].validate, undefined)
  assert.deepEqual(CHANNELS['downloads:retry'].validate({ id: ' g1 ' }), { id: 'g1' })
  assert.throws(() => CHANNELS['downloads:retry'].validate({}), (e) => e.code === 'EINVAL')
  assert.deepEqual(CHANNELS['downloads:cancel'].validate({ id: 'g1' }), { id: 'g1' })
  assert.throws(() => CHANNELS['downloads:cancel'].validate({ id: '' }), (e) => e.code === 'EINVAL')
})

check('事件主题表唯一且格式为 域.事件', () => {
  assert.equal(new Set(TOPIC_LIST).size, TOPIC_LIST.length)
  for (const t of TOPIC_LIST) assert.match(t, /^[a-z]+\.[a-z]+$/)
  assert.equal(TOPICS.MEDIA_STATE, 'media.state')
  assert.equal(TOPICS.RESUME_OFFER, 'resume.offer')
  assert.equal(TOPICS.UI_PANEL, 'ui.panel')
  assert.equal(TOPICS.DOWNLOADS_CHANGED, 'downloads.changed')
})

check('设置 schema：16 项、分组合法、默认值类型匹配（含静音/老片画质增强，无超分/插帧/显卡档位）', () => {
  assert.equal(SETTINGS_SCHEMA.length, 16)
  const groupIds = new Set(SETTINGS_GROUPS.map((g) => g.id))
  const keys = new Set()
  for (const item of SETTINGS_SCHEMA) {
    assert.ok(!keys.has(item.key), `重复 key ${item.key}`)
    keys.add(item.key)
    assert.ok(groupIds.has(item.group), `${item.key} 分组非法`)
    assert.equal(typeof item.label, 'string')
    if (item.type === 'bool') assert.equal(typeof item.default, 'boolean')
    if (item.type === 'enum') assert.ok(item.values.includes(item.default))
    if (item.type === 'path') assert.equal(typeof item.default, 'string')
  }
  const byKey = Object.fromEntries(SETTINGS_SCHEMA.map((it) => [it.key, it]))
  assert.equal(byKey.defaultMute.default, false)
  assert.equal(byKey.clarityBoost.default, 'standard')
  assert.deepEqual(byKey.clarityBoost.values, ['off', 'soft', 'standard', 'strong'])
  for (const k of ['superResolution', 'frameInterpolation', 'enhanceVendor', 'gpuInfo']) assert.equal(byKey[k], undefined, `不应再出现 ${k}`)
  assert.equal(byKey.userscripts.default, true)
  assert.equal(byKey.userscripts.group, 'general')
  assert.equal(byKey.userscriptAutoUpdate.default, true)
  assert.equal(byKey.downloadDir.group, 'general')
  assert.equal(byKey.downloadDir.default, '')
  assert.equal(byKey.downloadDir.restart, false)
})

check('平台包契约：字段齐全、可被公共快照序列化', () => {
  assert.equal(registry.list().length, 7)
  for (const p of registry.list()) {
    assert.ok(p.channels && Object.keys(p.channels).length >= 5, p.id)
    assert.match(p.home, /^https:\/\//)
    assert.match(p.search, /^https:\/\//)
    assert.ok(p.partition.startsWith('persist:'))
    assert.ok(Array.isArray(p.login.cookies))
    assert.ok(p.nav.visible.length >= 5, p.id)
    assert.ok(p.nav.visible.every((c) => typeof c.url === 'string' && c.url.startsWith('https://')))
    const pub = JSON.parse(JSON.stringify({ id: p.id, name: p.name, channels: p.channels, nav: p.nav, cookies: p.login.cookies }))
    assert.equal(pub.id, p.id)
  }
})

console.log(`contract: ${passed} 项通过`)
