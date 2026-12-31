import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jukan2-unit-'))
process.env.JUKAN_HOME = tmp
process.env.JUKAN_PLATFORMS_DIR = path.join(ROOT, 'platforms')

// 先放一份 1.8 形态的旧数据，验证迁移
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ hardwareDecode: 'off', videoPopup: false, closeToTray: false, unknownKey: 1 }))
fs.writeFileSync(
  path.join(tmp, 'history.json'),
  JSON.stringify({ items: { 'tencent:abc:def': { key: 'tencent:abc:def', platform: 'tencent', url: 'https://v.qq.com/x/cover/abc/def.html', title: '旧记录', t: 12, d: 100, updatedAt: Date.now() - 60000 } } })
)

const { registry } = await imp('src/main/platform/registry.mjs')
await registry.init()
const nav = await imp('src/main/platform/navigation.mjs')
const hk = await imp('src/shared/hotkeys.mjs')
const { DEFAULT_HOTKEYS } = await imp('src/shared/hotkey-defaults.mjs')
const { settings } = await imp('src/main/kernel/settings.mjs')
const { computeBootFlags } = await imp('src/main/kernel/boot-flags.mjs')
const { createMediaCenter } = await imp('src/main/data/media-center.mjs')
const { parseDeepLink, findDeepLink, linkKey, isDuplicateLink } = await imp('src/shared/deeplink.mjs')
const { resolveDeepLink } = await imp('src/main/platform/deeplink.mjs')
const { createLinkRouter } = await imp('src/main/links.mjs')
const { shouldOfferResume, fmtClock } = await imp('src/shared/resume.mjs')
const playState = await imp('src/shared/play-state.mjs')

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log('  ok', name)
}

check('注册表自检通过，七个平台按 order 排序（含央视频）', () => {
  const sc = registry.selfCheck()
  assert.equal(sc.ok, true, JSON.stringify(sc.issues))
  assert.equal(sc.count, 7)
  assert.deepEqual(registry.ids(), ['tencent', 'iqiyi', 'youku', 'bili', 'douyin', 'mgtv', 'ysp'])
})

check('顶栏频道拆分：七槽位 / 抖音补位 / 芒果补齐到七项', () => {
  const tencent = registry.get('tencent').nav
  assert.deepEqual(tencent.visible.map((x) => x.label), ['推荐', '电视剧', '电影', '综艺', '纪录片', '体育', '游戏'])
  assert.ok(tencent.overflow.length > 0)
  const douyin = registry.get('douyin').nav
  assert.equal(douyin.visible.length, 7)
  assert.deepEqual(douyin.visible.slice(0, 3).map((x) => x.label), ['推荐', '精选', '放映厅'])
  assert.ok(douyin.visible.every((x) => !douyin.overflow.some((o) => o.label === x.label)))
  assert.equal(registry.get('mgtv').nav.visible.length, 7)
})

check('canonicalKey 七平台 + 兜底去跟踪参数', () => {
  const c = nav.canonicalKey
  assert.equal(c('tencent', 'https://v.qq.com/x/cover/abc123/def456.html'), 'tencent:abc123:def456')
  assert.equal(c('tencent', 'https://v.qq.com/x/page/abc123.html?vid=xyz'), 'tencent:vid:xyz')
  assert.equal(c('iqiyi', 'https://www.iqiyi.com/v_19x0ABC.html'), 'iqiyi:19x0abc')
  assert.equal(c('youku', 'https://v.youku.com/v_show/id_XNTIzNDU2.html'), 'youku:XNTIzNDU2')
  assert.equal(c('bili', 'https://www.bilibili.com/video/BV1xx411c7mD'), 'bili:BV1xx411c7mD')
  assert.equal(c('douyin', 'https://www.douyin.com/video/7123456789012345678'), 'douyin:7123456789012345678')
  assert.equal(c('mgtv', 'https://www.mgtv.com/b/123456/7890123.html'), 'mgtv:7890123')
  assert.equal(c('ysp', 'https://www.yangshipin.cn/video/home?vid=abc123DEF&cid=9'), 'ysp:abc123DEF')
  assert.equal(c('ysp', 'https://www.yangshipin.cn/live/detail?pid=pid001'), 'ysp:ppid001')
  const fb = c('tencent', 'https://v.qq.com/some/page?utm_source=x&a=1&b=2')
  assert.equal(fb, 'tencent:v.qq.com/some/page?a=1&b=2')
  assert.equal(c('nope', 'https://x.test/'), '')
  assert.equal(c('tencent', 'javascript:alert(1)'), '')
})

check('looksLikeVideo / classify', () => {
  assert.equal(nav.looksLikeVideo('iqiyi', 'https://www.iqiyi.com/v_abc123.html'), true)
  assert.equal(nav.looksLikeVideo('tencent', 'https://v.qq.com/channel/choice'), false)
  assert.equal(nav.looksLikeVideo('douyin', 'https://www.douyin.com/?modal_id=123'), true)
  assert.equal(nav.isVideoUrl('iqiyi', 'https://www.iqiyi.com/v_abc123.html'), true)
  assert.equal(nav.isVideoUrl('douyin', 'https://www.douyin.com/video/123'), false)
  assert.equal(nav.classify('iqiyi', 'https://www.iqiyi.com/v_abc123.html', { videoPopup: true }).kind, 'video')
  assert.equal(nav.classify('iqiyi', 'https://www.iqiyi.com/v_abc123.html', { videoPopup: false }).kind, 'external')
  assert.equal(nav.classify('tencent', 'file:///etc/passwd', { videoPopup: true }).kind, 'blocked')
})

check('热键归一 / 输入转换 / 冲突检测', () => {
  assert.equal(hk.normalizeAccelerator('ctrl+alt+h'), 'Ctrl+Alt+H')
  assert.equal(hk.normalizeAccelerator(' shift + T '), 'Shift+T')
  const zero = { control: false, alt: false, shift: false, meta: false }
  assert.equal(hk.acceleratorFromInput({ ...zero, key: ' ' }), 'Space')
  assert.equal(hk.acceleratorFromInput({ ...zero, key: 'ArrowLeft' }), 'Left')
  assert.equal(hk.acceleratorFromInput({ ...zero, key: 'h', control: true, alt: true }), 'Ctrl+Alt+H')
  assert.equal(hk.acceleratorFromInput({ ...zero, key: 'F5' }), 'F5')
  assert.equal(hk.acceleratorFromInput({ ...zero, key: 'Unidentified' }), '')
  assert.equal(hk.flattenHotkeys(DEFAULT_HOTKEYS).length, DEFAULT_HOTKEYS.reduce((n, h) => n + h.keys.length, 0))
  assert.equal(hk.findConflicts(DEFAULT_HOTKEYS).length, 0)
  const dup = hk.findConflicts([{ action: 'a', keys: ['T'] }, { action: 'b', keys: ['T'] }])
  assert.equal(dup.length, 1)
  assert.deepEqual(dup[0].actions, ['a', 'b'])
})

check('设置：1.8 扁平文件迁移 / 校验 / 重启标记 / 恢复默认', () => {
  settings.init({ platformIds: registry.ids() })
  assert.equal(settings.get('hardwareDecode'), 'off')
  assert.equal(settings.get('videoPopup'), false)
  assert.equal(settings.get('closeToTray'), false)
  assert.equal(settings.all().precache, undefined)
  assert.equal(settings.all().lowSpecMode, undefined)
  const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'settings.json'), 'utf8'))
  assert.equal(disk.schemaVersion, 2)
  assert.equal(disk.values.videoPopup, false)
  assert.ok(fs.existsSync(path.join(tmp, 'settings.json.bak-1.8')))
  const r = settings.update({ hardwareDecode: 'on' })
  assert.deepEqual(r.changed, ['hardwareDecode'])
  assert.deepEqual(r.needsRestart, ['hardwareDecode'])
  assert.throws(() => settings.update({ hardwareDecode: 'bogus' }), (e) => e.code === 'EINVAL')
  assert.throws(() => settings.update({ startPlatform: 'no-such' }), (e) => e.code === 'EINVAL')
  assert.throws(() => settings.update({ unknownKey: true }), (e) => e.code === 'EINVAL')
  settings.setInternal('lastPlatform', 'iqiyi')
  assert.equal(settings.get('lastPlatform'), 'iqiyi')
  const flags = computeBootFlags({ settings, platform: 'win32' })
  assert.ok(flags.includes('--ignore-gpu-blocklist') && flags.includes('--enable-features=PlatformHEVCDecoderSupport') && flags.includes('--disable-gpu-sandbox'))
  settings.reset()
  assert.equal(settings.get('hardwareDecode'), 'auto')
})

check('仓储：1.8 观看记录迁移 + 进度记录 + 清理', () => {
  const media = createMediaCenter({ canonical: nav.canonicalKey, looksLikeVideo: nav.looksLikeVideo })
  const all = media.list()
  assert.equal(all.length, 1)
  assert.equal(all[0].t, 12)
  assert.equal(all[0].title, '旧记录')
  assert.ok(fs.existsSync(path.join(tmp, 'history.json.bak-1.8')))
  const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf8'))
  assert.equal(disk.schemaVersion, 2)
  media.recordProgress({ platform: 'iqiyi', url: 'https://www.iqiyi.com/v_new1.html', title: '新片', t: 30, d: 1200 })
  media.recordProgress({ platform: 'tencent', url: 'https://v.qq.com/channel/choice', title: '不是视频页', t: 99, d: 100 })
  assert.equal(media.list().length, 2)
  assert.equal(media.find('iqiyi:new1').title, '新片')
  media.removeHistory('iqiyi:new1')
  assert.equal(media.list().length, 1)
  media.clearHistory()
  assert.equal(media.list().length, 0)
})

const { decidePower, shouldFallbackShaders, POWER_PROFILES } = await imp('src/shared/power-policy.mjs')
check('低功耗策略：电源/窗口状态决策、固定防休眠规则与启动参数', () => {
  const d = decidePower({ settings: { powerMode: 'auto', preventSleep: true, pauseWhenMinimized: true }, onBattery: true, playing: true })
  assert.equal(d.mode, 'saver')
  assert.equal(d.blocker, 'display')
  assert.equal(d.pause, false)
  assert.ok(d.profile.ffmpeg.vf === '')

  const d2 = decidePower({ settings: { powerMode: 'auto', preventSleep: true, pauseWhenMinimized: true }, onBattery: false, batteryLevel: 0.15, playing: true, minimized: true })
  assert.equal(d2.mode, 'saver')
  assert.equal(d2.blocker, 'suspend')
  assert.equal(d2.pause, true)

  const d3 = decidePower({ settings: { powerMode: 'auto', preventSleep: true }, onBattery: false, playing: true, fullscreen: false })
  assert.equal(d3.mode, 'balanced')
  assert.equal(d3.blocker, 'display')

  const d4 = decidePower({ settings: { powerMode: 'auto', preventSleep: false }, onBattery: false, playing: true })
  assert.equal(d4.blocker, 'none')

  const d5 = decidePower({ settings: { powerMode: 'auto', preventSleep: true }, onBattery: false, playing: false })
  assert.equal(d5.blocker, 'none')

  const get = (patch) => ({ get: (k) => (k in patch ? patch[k] : undefined) })
  assert.ok(computeBootFlags({ settings: get({ powerMode: 'saver' }), platform: 'win32' }).includes('--force_low_power_gpu'))
  assert.ok(computeBootFlags({ settings: get({ powerMode: 'performance' }), platform: 'win32' }).includes('--force_high_performance_gpu'))
  const flags = computeBootFlags({ settings: get({ powerMode: 'saver', disableGpu: true }), platform: 'win32' })
  assert.ok(!flags.includes('--force_low_power_gpu') && flags.includes('--disable-gpu'))
  assert.equal(shouldFallbackShaders([{ frames: 120, drops: 1 }, { frames: 120, drops: 2 }]), false)
  assert.equal(shouldFallbackShaders([{ frames: 120, drops: 1 }, { frames: 120, drops: 8 }]), true)
  assert.equal(shouldFallbackShaders([{ frames: 5, drops: 5 }, { frames: 5, drops: 5 }]), false)
})

check('深链解析与平台归属：jukan://open?url=...（仅 http/https）', () => {
  const url = 'https://v.qq.com/x/cover/abc123/def456.html'
  const link = parseDeepLink('jukan://open?url=' + encodeURIComponent(url))
  assert.deepEqual(link, { action: 'open', platform: '', url })
  assert.equal(parseDeepLink('jukan://open?url=' + encodeURIComponent(url) + '&platform=iqiyi').platform, 'iqiyi')
  assert.equal(parseDeepLink('jukan://open?url=file:///C:/a.mp4'), null)
  assert.equal(parseDeepLink('jukan://other?url=' + encodeURIComponent(url)), null)
  assert.equal(parseDeepLink('https://v.qq.com/x/cover/a/b.html'), null)
  assert.equal(parseDeepLink('jukan://open?url=javascript:alert(1)'), null)
  assert.equal(findDeepLink(['electron.exe', '--flag', 'jukan://open?url=' + encodeURIComponent(url)]).url, url)
  assert.equal(findDeepLink(['electron.exe', '--flag']), null)
  assert.deepEqual(resolveDeepLink(link), { platform: 'tencent', url })
  assert.equal(resolveDeepLink(parseDeepLink('jukan://open?url=' + encodeURIComponent('https://www.yangshipin.cn/video/home?vid=abc123'))).platform, 'ysp')
  assert.equal(resolveDeepLink(parseDeepLink('jukan://open?url=' + encodeURIComponent('https://v.youku.com/v_show/id_XNTIz.html'))).platform, 'youku')
  assert.equal(resolveDeepLink(parseDeepLink('jukan://open?url=' + encodeURIComponent('https://example.com/x'))), null)
  // 显式 platform 与 URL 域名不符：不采信 platform 参数，改走域名归属 → example 无归属 → null
  assert.equal(resolveDeepLink({ action: 'open', platform: 'tencent', url: 'https://evil.example/x' }), null)
  assert.equal(resolveDeepLink({ action: 'open', platform: 'tencent', url: 'https://m.v.qq.com/x/cover/a/b.html' }).platform, 'tencent')
})

check('热键表覆盖：合并 / 冲突拒绝 / 非法键位拒绝 / 未知动作拒绝', () => {
  assert.equal(DEFAULT_HOTKEYS.length, 12)
  const table = hk.applyHotkeyOverrides(DEFAULT_HOTKEYS, { mute: ['n'], zoomIn: ['Ctrl+Shift+='], bogusAction: ['X'] })
  assert.deepEqual(table.find((h) => h.action === 'mute').keys, ['N'])
  assert.deepEqual(table.find((h) => h.action === 'zoomIn').keys, ['Ctrl+Shift+='])
  assert.deepEqual(table.find((h) => h.action === 'playPause').keys, ['Space'])
  assert.equal(hk.findConflicts(table).length, 0)
  const next = hk.setHotkeyKeys(DEFAULT_HOTKEYS, 'mute', ['N'])
  assert.deepEqual(next.find((h) => h.action === 'mute').keys, ['N'])
  assert.deepEqual(DEFAULT_HOTKEYS.find((h) => h.action === 'mute').keys, ['M'], '不修改原表')
  assert.throws(() => hk.setHotkeyKeys(DEFAULT_HOTKEYS, 'mute', ['Space']), (e) => e.code === 'EINVAL' && /冲突/.test(e.message))
  assert.throws(() => hk.setHotkeyKeys(DEFAULT_HOTKEYS, 'mute', ['   ']), (e) => e.code === 'EINVAL')
  assert.throws(() => hk.setHotkeyKeys(DEFAULT_HOTKEYS, 'nope', ['N']), (e) => e.code === 'EINVAL')
})

check('续播规则：只对视频 key、进度 ≥10 秒且未快看完的旧记录提示', () => {
  const st = { key: 'iqiyi:abc', hasVideo: true, duration: 600 }
  assert.equal(shouldOfferResume({ t: 120, d: 600 }, st), true)
  assert.equal(shouldOfferResume({ t: 5, d: 600 }, st), false)
  assert.equal(shouldOfferResume({ t: 598, d: 600 }, st), false)
  assert.equal(shouldOfferResume({ t: 120, d: 600 }, { ...st, key: '' }), false)
  assert.equal(shouldOfferResume({ t: 30, d: 0 }, { key: 'k', hasVideo: true, duration: 0 }), false, '直播/时长未知不提示续播')
  assert.equal(shouldOfferResume(null, st), false)
  assert.equal(fmtClock(75), '01:15')
  assert.equal(fmtClock(3725), '1:02:05')
})

{
  const { bus } = await imp('src/main/kernel/bus.mjs')
  const { TOPICS } = await imp('src/shared/topics.mjs')
  const { createResumePrompt } = await imp('src/main/player/resume.mjs')
  const calls = []
  const sessions = { command: async (tid, cmd, arg) => (calls.push([tid, cmd, arg]), { ok: true }) }
  const media = { find: (k) => (k === 'k1' ? { t: 42, d: 600, title: '片名' } : null) }
  let offers = 0
  const off = bus.on(TOPICS.RESUME_OFFER, () => {
    offers += 1
  })
  const prompt = createResumePrompt({ media, sessions, logger: null })
  const st = (loadId) => ({ targetId: 'view:x', platform: 'x', key: 'k1', hasVideo: true, loadId, duration: 600 })
  bus.emit(TOPICS.MEDIA_STATE, st('L1'))
  assert.equal(offers, 1)
  assert.equal(prompt.pending().t, 42)
  bus.emit(TOPICS.MEDIA_STATE, st('L1'))
  assert.equal(offers, 1, '同一轮加载同一视频只提示一次')
  bus.emit(TOPICS.MEDIA_STATE, { ...st('L1'), key: '' })
  assert.equal(offers, 1, '无视频 key 的状态不提示')
  prompt.dismiss()
  assert.deepEqual(await prompt.decide(true), { accepted: false, t: 0 })
  assert.equal(calls.length, 0, '无待决提示时不产生播放命令')
  bus.emit(TOPICS.MEDIA_STATE, st('L2'))
  assert.equal(offers, 2, '重新加载后再次提示')
  assert.deepEqual(await prompt.decide(false), { accepted: true, t: 0 })
  assert.deepEqual(calls, [['view:x', 'seekTo', 0], ['view:x', 'play', undefined]])
  calls.length = 0
  bus.emit(TOPICS.MEDIA_STATE, st('L3'))
  assert.deepEqual(await prompt.decide(true), { accepted: true, t: 42 })
  assert.deepEqual(calls, [['view:x', 'seekTo', 42], ['view:x', 'play', undefined]])
  off()
  passed += 1
  console.log('  ok', '续播提示流程：同轮去重 / 重新加载再提示 / 继续与从头分支 / 无待决不产生播放')
}

{
  const { bus } = await imp('src/main/kernel/bus.mjs')
  const { TOPICS } = await imp('src/shared/topics.mjs')
  const { createResumePrompt } = await imp('src/main/player/resume.mjs')
  let offers = 0
  const off = bus.on(TOPICS.RESUME_OFFER, () => {
    offers += 1
  })
  const prompt = createResumePrompt({
    media: { find: (k) => (k === 'live:1' ? { t: 30, d: 0, title: '直播' } : null) },
    sessions: { command: async () => ({ ok: true }) },
    logger: null,
  })
  const base = { targetId: 'view:live', platform: 'x', key: 'live:1', hasVideo: true, loadId: 'L1' }
  bus.emit(TOPICS.MEDIA_STATE, { ...base, duration: 0 })
  bus.emit(TOPICS.MEDIA_STATE, { ...base, duration: 0 })
  assert.equal(offers, 0, '直播（时长 0 / 未知）不提示续播')
  bus.emit(TOPICS.MEDIA_STATE, { ...base, duration: 600 })
  assert.equal(offers, 1, '带出有限时长后仍能提示（未知态不占去重名额）')
  prompt.dismiss()
  off()
  passed += 1
  console.log('  ok', '续播直播边界：时长未知不提示也不占去重名额，带出时长后照常提示')
}

{
  const { createStore } = await imp('src/main/kernel/stores.mjs')
  const bad = path.join(tmp, 'corrupt-me.json')
  fs.writeFileSync(bad, '{not json')
  assert.deepEqual(createStore(bad, { create: () => ({ schemaVersion: 2, items: {} }) }).read(), { schemaVersion: 2, items: {} })
  assert.ok(fs.readdirSync(tmp).some((f) => f.startsWith('corrupt-me.json.corrupt-')), '损坏文件应留备份')
  const arr = path.join(tmp, 'array.json')
  fs.writeFileSync(arr, '[1,2,3]')
  assert.deepEqual(createStore(arr, { create: () => ({ schemaVersion: 2, ok: true }) }).read(), { schemaVersion: 2, ok: true })
  passed += 1
  console.log('  ok', '仓储容错：损坏 JSON / 非对象内容回退默认值并留 .corrupt-* 备份')
}

{
  const hs = await imp('src/main/windows/hotkey-store.mjs')
  const next = hk.setHotkeyKeys(hs.loadHotkeyTable(), 'mute', ['N'])
  hs.saveHotkeyTable(next)
  const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'hotkeys.json'), 'utf8'))
  assert.equal(disk.schemaVersion, 2)
  assert.deepEqual(disk.overrides, { mute: ['N'] })
  assert.deepEqual(hs.loadHotkeyTable().find((h) => h.action === 'mute').keys, ['N'])
  assert.deepEqual(hs.loadHotkeyTable().find((h) => h.action === 'playPause').keys, ['Space'])
  hs.resetHotkeyTable()
  const disk2 = JSON.parse(fs.readFileSync(path.join(tmp, 'hotkeys.json'), 'utf8'))
  assert.deepEqual(disk2.overrides, {})
  assert.deepEqual(hs.loadHotkeyTable().find((h) => h.action === 'mute').keys, ['M'])
  passed += 1
  console.log('  ok', '热键表持久化：只写与默认表的差异项 / 合并读回 / 重置清空')
}

{
  const { clampBounds, cascadeRect } = await imp('src/shared/window-bounds.mjs')
  const single = [{ x: 0, y: 0, width: 1920, height: 1080 }]
  // 离屏窗口夹回工作区，标题栏可见
  assert.deepEqual(clampBounds({ x: 5000, y: 5000, width: 1200, height: 800 }, single), { x: 720, y: 280, width: 1200, height: 800 })
  // 多屏：左侧副屏（负坐标）上的窗口保持原位
  const dual = [
    { x: -1920, y: 0, width: 1920, height: 1080 },
    { x: 0, y: 0, width: 1920, height: 1080 },
  ]
  assert.deepEqual(clampBounds({ x: -1800, y: 100, width: 1000, height: 700 }, dual), { x: -1800, y: 100, width: 1000, height: 700 })
  // 副屏被拔掉后：落到现存的屏并夹回
  assert.deepEqual(clampBounds({ x: -1800, y: 100, width: 1000, height: 700 }, single), { x: 0, y: 100, width: 1000, height: 700 })
  // 损坏数据 / 超大尺寸 / 空工作区列表都不抛错
  assert.deepEqual(clampBounds({ x: 'abc', y: null, width: undefined, height: NaN }, single), { x: 0, y: 0, width: 1180, height: 760 })
  assert.equal(clampBounds({ x: 0, y: 0, width: 5000, height: 4000 }, single).width, 1920)
  assert.deepEqual(clampBounds({ x: 10, y: 20, width: 800, height: 600 }, []), { x: 10, y: 20, width: 800, height: 600 })
  assert.deepEqual(clampBounds(null, null), { x: 0, y: 0, width: 1180, height: 760 })
  // 多视频窗级联：位置重合才错开，不重合保持原样
  const r0 = { x: 100, y: 100, width: 1000, height: 700 }
  assert.deepEqual(cascadeRect(r0, []), r0)
  assert.deepEqual(cascadeRect(r0, [{ x: 300, y: 300 }]), r0)
  const r1 = cascadeRect(r0, [r0])
  assert.deepEqual({ x: r1.x, y: r1.y }, { x: 132, y: 132 })
  const r2 = cascadeRect(r0, [r0, { x: 132, y: 132 }])
  assert.deepEqual({ x: r2.x, y: r2.y }, { x: 164, y: 164 })
  assert.deepEqual(cascadeRect(r0, null), r0)
  passed += 1
  console.log('  ok', '窗口几何：夹回可见工作区（离屏/多屏/拔屏/损坏数据）+ 多视频窗级联错开')
}

{
  // 窗口热键匹配规则（含壳层/输入框聚焦时的让位逻辑）：空格在输入框让位、F11 与 Ctrl+= 照常生效
  const map = new Map(hk.flattenHotkeys(DEFAULT_HOTKEYS).filter((e) => e.scope !== 'global').map((e) => [e.accel, e]))
  const key = (k, extra = {}) => ({ type: 'keyDown', key: k, control: false, alt: false, meta: false, shift: false, isAutoRepeat: false, ...extra })
  assert.equal(hk.matchHotkey(map, key(' ')).action, 'playPause')
  assert.equal(hk.matchHotkey(map, key(' '), { editable: true }), null, '输入框聚焦时空格应让位')
  assert.equal(hk.matchHotkey(map, key('m'), { editable: true }), null, '输入框聚焦时字母单键应让位')
  assert.equal(hk.matchHotkey(map, key('ArrowLeft'), { editable: true }), null, '输入框聚焦时方向键应让位')
  assert.equal(hk.matchHotkey(map, key('F11'), { editable: true }).action, 'toggleFullscreen', '输入框聚焦时 F11 仍全屏')
  assert.equal(hk.matchHotkey(map, key('=', { control: true }), { editable: true }).action, 'zoomIn', '输入框聚焦时 Ctrl+= 仍缩放')
  assert.equal(hk.matchHotkey(map, key(' ', { isAutoRepeat: true })), null, '按住自动重复不重复触发')
  assert.equal(hk.matchHotkey(map, { type: 'keyUp', key: ' ' }), null, 'keyUp 不触发')
  assert.equal(hk.matchHotkey(map, key('z')), null, '未绑定键返回 null')
  assert.equal(hk.matchHotkey(map, key('h', { control: true, alt: true })), null, 'global 作用域不进窗口热键表')
  passed += 1
  console.log('  ok', '窗口热键匹配：输入框聚焦时单键让位 / F11 与 Ctrl+= 照常 / 自动重复与 keyUp 忽略')
}


{
  // 会话恢复仓储：只接受 http(s) 页面、字段裁剪、清空、损坏文件回退
  const ss = await imp('src/main/data/session-store.mjs')
  ss.saveSession({
    activeId: 'a',
    pages: {
      a: { url: 'https://a.example/watch/1', title: 'x'.repeat(500) },
      b: { url: 'javascript:alert(1)', title: 'bad' },
      c: { url: 'file:///etc/passwd' },
      d: null,
    },
  })
  const got = ss.loadSession()
  assert.equal(got.activeId, 'a')
  assert.deepEqual(Object.keys(got.pages).sort(), ['a'])
  assert.equal(got.pages.a.url, 'https://a.example/watch/1')
  assert.equal(got.pages.a.title.length, 200, '标题应裁剪到 200 字符')
  assert.ok(got.savedAt > 0)
  const raw = JSON.parse(fs.readFileSync(path.join(tmp, 'session.json'), 'utf8'))
  assert.equal(raw.schemaVersion, 2)
  fs.writeFileSync(path.join(tmp, 'session.json'), '{broken json')
  // 新进程/清缓存后的回退需要重新读盘：直接重写后新建模块实例不易，这里验证损坏文件不抛异常（同实例缓存仍为旧值）
  assert.doesNotThrow(() => ss.loadSession())
  ss.clearSession()
  const cleared = ss.loadSession()
  assert.deepEqual({ activeId: cleared.activeId, pages: cleared.pages }, { activeId: '', pages: {} })
  fs.writeFileSync(path.join(tmp, 'session.json'), JSON.stringify({ schemaVersion: 2, activeId: '', savedAt: 0, pages: {} }))
  passed += 1
  console.log('  ok', '会话恢复仓储：只保留 http(s) 页面 / 标题截断 / 清空 / 损坏不崩')
}


// 品牌图标套件 + 主进程/壳层头部高度同步
{
  const layout = await imp('src/shared/layout.mjs')
  const css = fs.readFileSync(path.join(ROOT, 'src/renderer/shell/shell.css'), 'utf8')
  const pxOf = (name) => Number(css.split('\n').find((l) => l.includes(name + ':')).replace(/[^0-9]/g, ''))
  assert.equal(pxOf('--topbar-h'), layout.TOPBAR_H)
  assert.equal(layout.HEADER_H, layout.TOPBAR_H)
  assert.ok(!css.includes('channelbar'), '壳层 CSS 不应再有频道条')
  const shellHtml = fs.readFileSync(path.join(ROOT, 'src/renderer/shell/index.html'), 'utf8')
  for (const dead of ['channelbar', 'channels', 'dropdown', 'btnGallery', 'btnBack', 'btnReload', 'btnHome', 'mediaStatus']) {
    assert.ok(!shellHtml.includes(`id="${dead}"`), `壳层 HTML 不应再有 #${dead}`)
  }

  const ico = fs.readFileSync(path.join(ROOT, 'assets/icons/jukan.ico'))
  assert.equal(ico.readUInt16LE(0), 0)
  assert.equal(ico.readUInt16LE(2), 1)
  const count = ico.readUInt16LE(4)
  assert.ok(count >= 7, 'ICO 应包含多分辨率条目')
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16
    const sz = ico.readUInt32LE(o + 8)
    const off = ico.readUInt32LE(o + 12)
    assert.ok(off + sz <= ico.length, 'ICO 条目不得越界')
    assert.equal(ico[off], 0x89)
    assert.equal(ico[off + 1], 0x50)
  }
  const icns = fs.readFileSync(path.join(ROOT, 'assets/icons/jukan.icns'))
  assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns')
  for (const rel of ['assets/icons/jukan-tray.png', 'assets/icons/icon-512.png', 'src/renderer/shell/brand/logo.svg', 'src/renderer/shell/brand/glyph.svg']) {
    assert.ok(fs.statSync(path.join(ROOT, rel)).size > 200, `${rel} 不应为空`)
  }
  passed += 1
  console.log('  ok', '品牌图标套件（多分辨率 ICO / ICNS / 托盘图标 / 母版）与壳层头部高度同步')
}

// 用户脚本元数据解析 / 匹配 / 版本比较
{
  const um = await imp('src/shared/userscript-meta.mjs')
  const src = [
    '// ==UserScript==',
    '// @name 测试脚本',
    '// @namespace e2e',
    '// @version 1.2.3',
    '// @description 描述文字',
    '// @match https://www.douyin.com/*',
    '// @include https://*.example.com/page*',
    '// @exclude *://ads.example.com/*',
    '// @grant GM_setValue',
    '// @run-at document-start',
    '// @updateURL https://example.com/u.user.js',
    '// ==/UserScript==',
    'console.log(1)',
  ].join('\n')
  const meta = um.parseUserScript(src)
  assert.equal(meta.name, '测试脚本')
  assert.equal(meta.version, '1.2.3')
  assert.equal(meta.runAt, 'document-start')
  assert.equal(meta.updateUrl, 'https://example.com/u.user.js')
  assert.deepEqual(meta.match, ['https://www.douyin.com/*'])
  assert.deepEqual(meta.include, ['https://*.example.com/page*'])
  assert.deepEqual(meta.exclude, ['*://ads.example.com/*'])
  assert.equal(um.parseUserScript('console.log(1)'), null, '无元数据头应拒绝')
  assert.equal(um.parseUserScript('// ==UserScript==\n// @match https://a.com/*\n// ==/UserScript=='), null, '缺 @name 应拒绝')

  assert.equal(um.matchUserScript(meta, 'https://www.douyin.com/video/1'), true)
  assert.equal(um.matchUserScript(meta, 'http://www.douyin.com/video/1'), false, '协议不符不匹配')
  assert.equal(um.matchUserScript(meta, 'https://evil.com/?u=https://www.douyin.com/'), false, '不得被子串误匹配')
  assert.equal(um.matchUserScript(meta, 'https://a.example.com/page/2'), true)
  assert.equal(um.matchUserScript(meta, 'https://a.example.com/other'), false)
  assert.equal(um.matchUserScript(meta, 'https://badexample.com/page'), false)
  assert.equal(um.matchUserScript(meta, 'https://ads.example.com/x'), false, '命中 @exclude 不注入')
  assert.equal(um.matchesPattern('*://*/*', 'http://127.0.0.1:8080/player.html?id=1'), true)
  assert.equal(um.matchesPattern('http://127.0.0.1:*/player.html*', 'http://127.0.0.1:51234/player.html?x=1'), true)
  assert.equal(um.matchesPattern('/^https:\\/\\/foo\\.test\\/v\\d+/i', 'https://foo.test/v12'), true)
  assert.equal(um.matchesPattern('/^https:\\/\\/foo\\.test\\//i', 'https://bar.test/'), false)
  assert.equal(um.matchUserScript(um.parseUserScript('// ==UserScript==\n// @name X\n// @include *://*/*\n// ==/UserScript=='), 'https://any.site/a'), true)

  assert.equal(um.compareVersions('1.10', '1.9'), 1)
  assert.equal(um.compareVersions('2.0', '1.9.9'), 1)
  assert.equal(um.compareVersions('1.0', '1.0.0'), 0)
  assert.equal(um.compareVersions('1.2', '1.3'), -1)
  assert.equal(um.hostOf('https://www.douyin.com/video/1'), 'www.douyin.com')
  assert.equal(um.hostOf('not a url'), '')
  passed += 1
  console.log('  ok', '用户脚本元数据：解析 @match/@include/@exclude/@updateURL、通配/正则匹配、版本比较')
}

// 图文原图下载纯函数：链接过滤（拒绝水印/非 http）、魔数嗅探、Windows 文件名清理、作品目录名
{
  const g = await imp('src/shared/gallery.mjs')
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)])
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(8)])
  assert.equal(g.sniffImageExt(jpg, '', ''), 'jpg')
  assert.equal(g.sniffImageExt(png, 'application/octet-stream', 'https://x.test/a.webp'), 'png', '魔数优先于 URL 后缀')
  assert.equal(g.sniffImageExt(webp, '', ''), 'webp')
  assert.equal(g.sniffImageExt(Buffer.from('<html>blocked</html>'), 'image/jpeg', 'https://x.test/a.jpg'), '', 'HTML 错误页不算图片')
  assert.equal(g.sniffImageExt(Buffer.alloc(0), 'image/jpeg', 'https://x.test/a.jpg'), 'jpg', '空响应时才看 Content-Type')
  assert.equal(g.sniffImageExt(Buffer.alloc(0), 'text/html', 'https://x.test/a.jpg'), '', 'text/html 即使后缀是 jpg 也拒绝')
  assert.equal(g.sniffImageExt(Buffer.alloc(0), 'application/octet-stream', 'https://x.test/pic.webp?x=1'), 'webp')

  assert.equal(g.isWatermarkedUrl('https://p3.douyinpic.com/x~tplv-dy-water-v2:q75.webp'), true)
  assert.equal(g.isWatermarkedUrl('https://p3.douyinpic.com/x~tplv-dy-aweme-images:q75.webp'), false)

  const norm = g.normalizeGallery({
    ok: true,
    id: '7001',
    title: '  标题\n带换行  ',
    author: '作者',
    images: [
      'https://p3.douyinpic.com/a~tplv-dy-aweme-images:q75.jpeg',
      'https://p3.douyinpic.com/a~tplv-dy-aweme-images:q75.jpeg',
      'https://p3.douyinpic.com/b~tplv-dy-water-v2:q75.webp',
      'javascript:alert(1)',
      'ftp://x/a.jpg',
      'https://p3.douyinpic.com/c~tplv-dy-aweme-images:q75.webp',
    ],
  })
  assert.equal(norm.ok, true)
  assert.equal(norm.title, '标题 带换行')
  assert.deepEqual(norm.images, ['https://p3.douyinpic.com/a~tplv-dy-aweme-images:q75.jpeg', 'https://p3.douyinpic.com/c~tplv-dy-aweme-images:q75.webp'])
  assert.equal(g.normalizeGallery({ ok: false, error: '未截获' }).ok, false)
  assert.equal(g.normalizeGallery({ images: [] }).ok, false)
  assert.equal(g.normalizeGallery({ images: ['https://x.test/a~tplv-dy-water-v2:1.webp'] }).ok, false, '全是水印链接应视为无可用原图')
  assert.equal(g.normalizeGallery({ images: Array.from({ length: 120 }, (_, i) => `https://x.test/${i}.jpg`) }).images.length, 80, '最多 80 张')
  assert.equal(g.normalizeGallery({ ok: false, error: 'x'.repeat(500) }).error.length, 200)

  assert.equal(g.sanitizeSegment('  a:b*c?d"e<f>g|h/i\\j. . '), 'a b c d e f g h i j')
  assert.equal(g.sanitizeSegment('CON'), '_CON')
  assert.equal(g.sanitizeSegment('nul'), '_nul')
  assert.equal(g.sanitizeSegment('   '), '未命名')
  assert.equal(g.sanitizeSegment('', { fallback: '' }), '')
  assert.ok(g.sanitizeSegment('标'.repeat(100), { max: 40 }).length <= 40)
  const folder = g.galleryFolderName({ author: '夹具作者', title: '标题: 带/斜杠', id: '7001' })
  assert.equal(folder, '夹具作者 - 标题 带 斜杠 (7001)')
  assert.equal(g.galleryFolderName({ author: '', title: '', id: '7002' }), '7002')
  assert.equal(g.galleryFolderName({ author: '', title: '', id: '' }), '聚看原图')
  assert.equal(g.galleryFileName(0, 'jpg'), '001.jpg')
  assert.equal(g.galleryFileName(11, 'webp'), '012.webp')
  assert.equal(g.galleryFileName(2, 'JPEG'), '003.jpg')
  assert.equal(g.galleryFileName(-1, '../x'), '001.x')
  passed += 1
  console.log('  ok', '图文原图工具：水印/非法链接过滤、魔数优先嗅探、Windows 文件名清理、作品目录与序号命名')
}

check('播放状态机：11 状态纯函数转移 / 快照差分 / 开播条件', () => {
  const { PLAY_STATES: S, PLAY_EVENTS: E, nextPlayState, applyPlayEvents, derivePlayEvents, startCondition, isActiveStatus } = playState
  assert.equal(nextPlayState('idle', E.ATTACH), S.ATTACHING)
  assert.equal(nextPlayState('attaching', E.LOAD_START), S.LOADING)
  assert.equal(nextPlayState('loading', E.LOADED), S.PAUSED)
  assert.equal(nextPlayState('paused', E.PLAY), S.PLAYING)
  assert.equal(nextPlayState('playing', E.PAUSE), S.PAUSED)
  assert.equal(nextPlayState('playing', E.BUFFERING), S.BUFFERING)
  assert.equal(nextPlayState('buffering', E.BUFFERED), S.PLAYING)
  assert.equal(nextPlayState('playing', E.SEEK), S.BUFFERING)
  assert.equal(nextPlayState('playing', E.AD_START), S.AD)
  assert.equal(nextPlayState('ad', E.AD_END), S.LOADING)
  assert.equal(nextPlayState('loading', E.AUTH_REQUIRED), S.AUTH)
  assert.equal(nextPlayState('auth', E.AUTH_OK), S.LOADING)
  assert.equal(nextPlayState('playing', E.BACKGROUND), S.PAUSED)
  assert.equal(nextPlayState('playing', E.ENDED), S.ENDED)
  assert.equal(nextPlayState('ended', E.LOAD_START), S.LOADING)
  assert.equal(nextPlayState('playing', E.ERROR), S.ERROR)
  assert.equal(nextPlayState('error', E.PLAY), S.ERROR, '出错后不能直接播放，需重新 load_start')
  assert.equal(nextPlayState('error', E.LOAD_START), S.LOADING)
  assert.equal(nextPlayState('playing', E.RELEASE), S.RELEASED)
  assert.equal(nextPlayState('released', E.ATTACH), S.ATTACHING)
  assert.equal(nextPlayState('idle', E.PLAY), S.IDLE, '未挂载时忽略播放事件')
  assert.equal(nextPlayState('bogus', E.ATTACH), S.ATTACHING, '非法状态按 idle 处理')

  const fresh = { hasVideo: true, playing: true, ended: false }
  assert.deepEqual(derivePlayEvents(null, fresh), ['attach', 'load_start', 'play'])
  assert.equal(applyPlayEvents('idle', derivePlayEvents(null, fresh)), S.PLAYING)
  assert.equal(applyPlayEvents('idle', derivePlayEvents(null, { hasVideo: true, playing: false })), S.PAUSED)
  assert.equal(applyPlayEvents('idle', derivePlayEvents(null, { hasVideo: false })), S.ATTACHING)
  assert.deepEqual(derivePlayEvents(fresh, { ...fresh, playing: false }), ['pause'])
  assert.deepEqual(derivePlayEvents({ ...fresh, playing: false }, fresh), ['play'])
  assert.deepEqual(derivePlayEvents(fresh, { ...fresh, ended: true }), ['ended'])
  assert.deepEqual(derivePlayEvents({ ...fresh, ended: true }, fresh), ['load_start', 'play'], '重播：结束态重新加载并起播')
  assert.deepEqual(derivePlayEvents(fresh, { hasVideo: false }), ['release'])
  assert.deepEqual(derivePlayEvents(fresh, null), ['release'])
  assert.deepEqual(derivePlayEvents(null, null), [])
  assert.equal(isActiveStatus('paused'), true)
  assert.equal(isActiveStatus('ended'), false)

  assert.equal(startCondition({ hasVideo: true }).canPlay, true)
  assert.equal(startCondition({ hasVideo: true }, { intent: false }).canPlay, false)
  assert.equal(startCondition({ hasVideo: true, ad: true }).adClear, false)
  assert.equal(startCondition({ hasVideo: true, ad: true }).canPlay, false)
  assert.equal(startCondition({ hasVideo: false }).content, false)
})

check('深链动作表：open / search / settings / resume + 协议版本 + 去抖指纹', () => {
  assert.deepEqual(parseDeepLink('jukan://search?q= 庆余年 &platform=iqiyi'), { action: 'search', platform: 'iqiyi', query: '庆余年' })
  assert.deepEqual(parseDeepLink('jukan://search?q=' + encodeURIComponent('测试')) , { action: 'search', platform: '', query: '测试' })
  assert.equal(parseDeepLink('jukan://search?q='), null)
  assert.equal(parseDeepLink('jukan://search?q=' + 'x'.repeat(101)), null)
  assert.deepEqual(parseDeepLink('jukan://settings'), { action: 'settings', section: '' })
  assert.deepEqual(parseDeepLink('jukan://settings?section=hotkeys'), { action: 'settings', section: 'hotkeys' })
  assert.deepEqual(parseDeepLink('jukan://settings/hotkeys'), { action: 'settings', section: 'hotkeys' })
  assert.equal(parseDeepLink('jukan://settings?section=../x'), null)
  assert.deepEqual(parseDeepLink('jukan://resume'), { action: 'resume' })
  const u = encodeURIComponent('https://v.qq.com/x/cover/a/b.html')
  assert.deepEqual(parseDeepLink('jukan://open?url=' + u + '&v=1'), { action: 'open', platform: '', url: 'https://v.qq.com/x/cover/a/b.html' })
  assert.deepEqual(parseDeepLink('jukan://open?url=' + u + '&v=2'), { action: 'unsupported', version: '2' })
  assert.deepEqual(findDeepLink(['app.exe', '--x', 'jukan://resume']), { action: 'resume' })

  const k = linkKey({ action: 'search', platform: 'iqiyi', query: '庆余年' })
  assert.equal(k, linkKey({ action: 'search', platform: 'iqiyi', query: '庆余年' }))
  assert.notEqual(k, linkKey({ action: 'search', platform: 'tencent', query: '庆余年' }))
  assert.equal(isDuplicateLink({ key: k, at: 1000 }, k, 1500, 1200), true)
  assert.equal(isDuplicateLink({ key: k, at: 1000 }, k, 2300, 1200), false)
  assert.equal(isDuplicateLink({ key: k, at: 1000 }, 'other', 1100, 1200), false)
  assert.equal(isDuplicateLink(null, k, 1100), false)
})

{
  const { bus } = await imp('src/main/kernel/bus.mjs')
  const { TOPICS } = await imp('src/shared/topics.mjs')
  const calls = []
  const openVideoCalls = []
  let active = 'tencent'
  const hosts = {
    activate: (id) => { active = id; calls.push(['activate', id]) },
    openUrl: (u) => calls.push(['openUrl', u]),
    search: (q) => calls.push(['search', q]),
    state: () => ({ activeId: active }),
  }
  const media = { list: () => [{ platform: 'tencent', url: 'https://v.qq.com/x/cover/a/b.html', title: '片' }] }
  const panels = []
  const off = bus.on(TOPICS.UI_PANEL, (p) => panels.push(p))
  const router = createLinkRouter({
    hosts, windows: {}, media, registry, openVideo: (p, url) => openVideoCalls.push([p, url]),
    settings: { get: () => false, setInternal: () => {} }, toast: () => {}, log: { info() {}, warn() {} }, debounceMs: 1200,
  })
  assert.equal(router.handle(null).ok, false)
  const s1 = router.handle({ action: 'search', platform: 'iqiyi', query: '庆余年' })
  assert.deepEqual(s1, { ok: true, action: 'search', platform: 'iqiyi', query: '庆余年' })
  assert.deepEqual(calls, [['activate', 'iqiyi'], ['search', '庆余年']], 'search 先切平台再搜索')
  assert.equal(router.handle({ action: 'search', platform: 'iqiyi', query: '庆余年' }).code, 'EDUP', '窗口期内同一链接被去重')
  calls.length = 0
  const s2 = router.handle({ action: 'settings', section: 'hotkeys' })
  assert.equal(s2.ok, true)
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(panels, [{ name: 'settings', section: 'hotkeys' }], 'settings 经 ui.panel 通知壳层开面板')
  const s3 = router.handle({ action: 'resume' })
  assert.equal(s3.ok, true)
  assert.deepEqual(calls, [['activate', 'tencent'], ['openUrl', 'https://v.qq.com/x/cover/a/b.html']])
  const s4 = router.handle({ action: 'unsupported', version: '9' })
  assert.deepEqual(s4, { ok: false, code: 'EVERSION' })
  assert.equal(router.handle({ action: 'nope' }).code, 'ENOTSUP')
  off()
  passed += 1
  console.log('  ok', '深链分发：search 切平台后搜索 / settings 通知壳层 / resume 打开最近记录 / 版本与去重门禁')
}

{
  const { createTaskStore } = await imp('src/main/downloads/task-store.mjs')
  const file = path.join(tmp, 'downloads.json')
  const st = createTaskStore({ file })
  const now = Date.now()
  st.add({ id: 't1', platform: 'x', title: 'A', total: 3, done: 0, state: 'queued', images: ['https://a/1.jpg', 'https://a/2.jpg'], createdAt: now })
  st.add({ id: 't2', platform: 'x', title: 'B', total: 1, state: 'done', done: 1, createdAt: now + 1 })
  assert.equal(st.list().length, 2)
  assert.equal(st.list()[0].id, 't2', '任务列表按创建时间倒序')
  assert.equal('images' in st.list()[1], false, '列表视图不暴露原图地址')
  assert.equal(st.patch('t1', { state: 'running', done: 1 }).done, 1)
  assert.equal(st.interruptPending(), 1, '启动时把遗留的未完成任务标为失败')
  assert.equal(st.raw('t1').state, 'failed')
  assert.match(st.raw('t1').error, /未完成/)
  assert.equal(st.raw('t1').images.length, 2, '任务保留原图地址以便重试')
  const st2 = createTaskStore({ file })
  assert.equal(st2.list().length, 2, '重启后从文件恢复')
  assert.equal(st2.clearFinished(), 2)
  assert.equal(st2.list().length, 0)
  passed += 1
  console.log('  ok', '下载任务表：落盘恢复 / 列表视图隐藏地址 / 重启把未完成任务标记失败 / 清空已结束')
}

{
  const { createScheduler } = await imp('src/main/downloads/scheduler.mjs')
  const seen = []
  const gates = {}
  const s = createScheduler({
    limit: 2,
    worker: async (id) => {
      seen.push(id)
      if (gates[id]) await gates[id]
      return id.toUpperCase()
    },
  })
  gates.a = new Promise((r) => { gates.releaseA = r })
  gates.b = new Promise((r) => { gates.releaseB = r })
  const pa = s.add('a')
  const pb = s.add('b')
  const pc = s.add('c')
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(seen, ['a', 'b'], '并发上限 2：第三个任务应排队')
  assert.deepEqual(s.stats(), { queued: 1, running: 2, limit: 2 })
  assert.equal(s.cancel('c'), true, '排队中的任务可取消')
  await assert.rejects(pc, (e) => e && e.code === 'ECANCEL')
  assert.equal(s.cancel('a'), false, '已开始的任务不能取消')
  gates.releaseA()
  gates.releaseB()
  assert.equal(await pa, 'A')
  assert.equal(await pb, 'B')
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(s.stats(), { queued: 0, running: 0, limit: 2 })
  passed += 1
  console.log('  ok', '下载调度器：并发上限 2 / 先进先出排队 / 取消排队任务 / 已开始不可取消')
}

{
  const { ensureManifest, loadManifest, planCleanup, applyFileCleanup, manifestPath, isAllowedRegistryEntry } = await imp('src/main/uninstall/manifest.mjs')
  const dataDir = path.join(tmp, 'u-home')
  const userData = path.join(tmp, 'u-profile')
  const installDir = path.join(tmp, 'u-app')
  const logs = path.join(dataDir, 'logs')
  const cache = path.join(dataDir, 'asset-cache')
  fs.mkdirSync(logs, { recursive: true })
  fs.mkdirSync(cache, { recursive: true })
  fs.mkdirSync(path.join(userData, 'Cache'), { recursive: true })
  fs.writeFileSync(path.join(logs, 'a.log'), 'x')
  fs.writeFileSync(path.join(path.join(userData, 'Cache'), 'c.bin'), 'x')
  fs.writeFileSync(path.join(dataDir, 'settings.json'), '{}')
  const outside = path.join(tmp, 'outside-keep.txt')
  fs.writeFileSync(outside, 'keep')

  const man = ensureManifest({
    homeDir: dataDir, version: '9.9.9', packaged: true, installDir, exePath: path.join(installDir, 'Jukan.exe'),
    userDataDir: userData, dataDir, logsDir: logs, cacheDir: cache, recordProtocol: true,
    now: new Date('2026-01-01T00:00:00Z'),
  })
  assert.equal(man.schema, 1)
  assert.equal(man.install.packaged, true)
  assert.equal(man.install.dir, installDir)
  assert.deepEqual(man.registry, [{ hive: 'HKCU', key: 'Software\\Classes\\jukan', name: '' }])
  assert.ok(man.entries.some((e) => e.kind === 'program' && e.path === installDir))
  assert.ok(man.entries.some((e) => e.kind === 'user' && e.path === dataDir))
  assert.ok(man.entries.some((e) => e.kind === 'cache' && e.path === logs))
  assert.ok(man.entries.some((e) => e.kind === 'cache' && e.path === path.join(userData, 'Cache')))
  const man2 = ensureManifest({
    homeDir: dataDir, version: '9.9.9', packaged: true, installDir, exePath: path.join(installDir, 'Jukan.exe'),
    userDataDir: userData, dataDir, logsDir: logs, cacheDir: cache, recordProtocol: true,
    now: new Date('2026-01-02T00:00:00Z'),
  })
  assert.equal(man2.createdAt, '2026-01-01T00:00:00.000Z', '重复启动保留首次登记时间')
  assert.equal(man2.entries.length, man.entries.length, '重复登记不产生重复条目')
  assert.equal(loadManifest(dataDir).version, '9.9.9')
  // 清单被改坏：越界路径与不在白名单的注册表项都要被挡掉
  man2.entries.push({ kind: 'cache', path: outside })
  man2.registry.push({ hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', name: 'x' })
  assert.equal(isAllowedRegistryEntry({ hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Jukan' }), true)
  assert.equal(isAllowedRegistryEntry({ hive: 'HKCR', key: 'Software\\Classes\\jukan' }), false)
  fs.writeFileSync(manifestPath(dataDir), JSON.stringify(man2, null, 2))

  const plan = planCleanup(loadManifest(dataDir), { purgeUser: false, roots: [dataDir, userData] })
  assert.equal(plan.remove.some((e) => e.path === outside), false, '白名单根目录之外的路径不删')
  assert.equal(plan.skipped.some((e) => e.reason === 'outside-roots'), true)
  assert.equal(plan.remove.some((e) => e.kind === 'user'), false, '默认保留用户数据')
  assert.equal(plan.remove.some((e) => e.kind === 'program'), false, '安装目录交给 NSIS 卸载器')
  assert.deepEqual(plan.registry, [{ hive: 'HKCU', key: 'Software\\Classes\\jukan', name: '' }])
  const r1 = applyFileCleanup(plan)
  assert.equal(r1.failed.length, 0)
  assert.equal(fs.existsSync(logs), false, '缓存/日志被清理')
  assert.equal(fs.existsSync(path.join(userData, 'Cache')), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), true, '用户数据保留')
  assert.equal(fs.existsSync(outside), true, '越界文件原样保留')
  assert.equal(applyFileCleanup(plan).removed.length, 0, '重复执行幂等')

  const purge = planCleanup(loadManifest(dataDir), { purgeUser: true, roots: [dataDir, userData] })
  assert.ok(purge.remove.some((e) => e.kind === 'user' && e.path === dataDir))
  applyFileCleanup(purge)
  assert.equal(fs.existsSync(dataDir), false, '选择删除用户数据后数据目录被整体移除')
  assert.equal(fs.existsSync(outside), true)
  assert.equal(loadManifest(path.join(tmp, 'u-missing')), null)
  fs.mkdirSync(path.join(tmp, 'u-bad'), { recursive: true })
  fs.writeFileSync(manifestPath(path.join(tmp, 'u-bad')), '{not json')
  assert.equal(loadManifest(path.join(tmp, 'u-bad')), null, '损坏清单按无清单处理')
  passed += 2
  console.log('  ok', '安装清单：登记路径/注册表/安装目录、保留首次登记时间、重复启动不重复登记')
  console.log('  ok', '清单式卸载计划：默认保留用户数据、cache 必清、越界路径与非法注册表项拦截、重复执行幂等、purge 全清')
}

const { CATEGORIES, normalizeCategory, groupFavorites, HISTORY_TTL_MS } = await imp('src/shared/favorites.mjs')
const { createFavorites } = await imp('src/main/data/favorites.mjs')

check('收藏分类归一：频道/地址/标题识别、手动覆盖、按固定顺序分组', () => {
  assert.deepEqual(CATEGORIES, ['动漫', '电视剧', '综艺', '电影', '纪录片', '其他'])
  assert.equal(normalizeCategory({ channel: '番剧', title: '某动画', url: 'https://www.bilibili.com/video/BV1xx411c7mD' }), '动漫')
  assert.equal(normalizeCategory({ url: 'https://www.bilibili.com/bangumi/play/ep123' }), '动漫')
  assert.equal(normalizeCategory({ channel: '电视剧', title: '都市剧' }), '电视剧')
  assert.equal(normalizeCategory({ title: '快乐再出发 综艺' }), '综艺')
  assert.equal(normalizeCategory({ channel: '电影', title: '星际穿越' }), '电影')
  assert.equal(normalizeCategory({ channel: '纪录片', title: '舌尖上的中国' }), '纪录片')
  assert.equal(normalizeCategory({ title: '日常视频', url: 'https://www.douyin.com/video/7123456789012345678' }), '其他')
  assert.equal(normalizeCategory({ category: '综艺', channel: '动漫', title: '动画' }), '综艺')
  const groups = groupFavorites([
    { key: 'a', category: '综艺' },
    { key: 'b', category: '动漫' },
    { key: 'c', category: '动漫' },
    { key: 'd', category: '不存在的分类' },
  ])
  assert.deepEqual(groups.map((g) => g.name), ['动漫', '综艺', '其他'])
  assert.equal(groups[0].items.length, 2)
  assert.equal(groups[2].items[0].key, 'd')
})

check('全局收藏：自动分类、重复收藏不重复、手改分类、取消收藏与持久化', () => {
  const fav = createFavorites({
    canonical: nav.canonicalKey,
    looksLikeVideo: nav.looksLikeVideo,
    channelOf: (p, u) => (/bilibili/.test(u) ? '番剧' : ''),
  })
  assert.equal(fav.list().length, 0)
  const r1 = fav.add({ platform: 'bili', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '某番剧第一集' })
  assert.equal(r1.added, true)
  assert.equal(r1.category, '动漫')
  assert.equal(r1.item.key, 'bili:BV1xx411c7mD')
  const r2 = fav.add({ platform: 'bili', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '某番剧第一集' })
  assert.equal(r2.added, false)
  assert.equal(r2.item.createdAt, r1.item.createdAt)
  assert.equal(fav.list().length, 1)
  assert.equal(fav.setCategory('bili:BV1xx411c7mD', '电视剧').item.category, '电视剧')
  assert.throws(() => fav.setCategory('bili:BV1xx411c7mD', '随便'), (e) => e.code === 'EINVAL')
  fav.add({ platform: 'tencent', url: 'https://v.qq.com/x/cover/abc123/def456.html', title: '某剧', category: '电视剧' })
  assert.deepEqual(fav.groups().map((g) => g.name), ['电视剧'])
  assert.equal(fav.groups()[0].items.length, 2)
  assert.throws(() => fav.add({ platform: 'tencent', url: 'https://v.qq.com/channel/choice', title: '非视频' }), (e) => e.code === 'ENOTARGET')
  const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'favorites.json'), 'utf8'))
  assert.equal(Object.keys(disk.items).length, 2)
  assert.equal(disk.items['bili:BV1xx411c7mD'].category, '电视剧')
  assert.equal(fav.remove('bili:BV1xx411c7mD').removed, true)
  assert.equal(fav.list().length, 1)
  fav.clear()
  assert.equal(fav.list().length, 0)
})

check('播放进度 7 天为界限清理，收藏条目永久保留', () => {
  const fav = createFavorites({ canonical: nav.canonicalKey, looksLikeVideo: nav.looksLikeVideo })
  fav.add({ platform: 'bili', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '老番', category: '动漫' })
  const store = JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf8'))
  store.items['bili:old'] = { key: 'bili:old', platform: 'bili', url: 'https://www.bilibili.com/video/BV1old411c7mD', title: '7天前', t: 30, d: 100, updatedAt: Date.now() - HISTORY_TTL_MS - 60000 }
  store.items['bili:fresh'] = { key: 'bili:fresh', platform: 'bili', url: 'https://www.bilibili.com/video/BV1new411c7mD', title: '1天前', t: 20, d: 100, updatedAt: Date.now() - 86400000 }
  fs.writeFileSync(path.join(tmp, 'history.json'), JSON.stringify(store))
  const media2 = createMediaCenter({ canonical: nav.canonicalKey, looksLikeVideo: nav.looksLikeVideo })
  assert.deepEqual(media2.list().map((x) => x.key), ['bili:fresh'], '过期进度不显示')
  assert.equal(media2.pruneExpired(), 1)
  assert.deepEqual(media2.list().map((x) => x.key), ['bili:fresh'])
  const disk = JSON.parse(fs.readFileSync(path.join(tmp, 'history.json'), 'utf8'))
  assert.equal(disk.items['bili:old'], undefined, '超过 7 天的进度落盘清除')
  assert.equal(fav.list().length, 1, '收藏不受 7 天清理影响')
})

check('画面直通：所有功耗档均不挂载超分/插帧/滤镜（避免覆盖优酷等平台画面）', () => {
  for (const mode of ['saver', 'balanced', 'performance']) {
    const p = POWER_PROFILES[mode]
    assert.equal(p.ffmpeg.vf, '', `${mode} 不应设置视频滤镜`)
    assert.ok(!p.hints.some((h) => /超分|超帧|插帧|滤镜/.test(h.replace('无滤镜', ''))), `${mode} 提示词不应再提超分/插帧`)
  }
})

check('无画面滤镜：画质增强脚本已删除，源码不再有任何 clarity / 滤镜注入链路', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'preload', 'video-clarity.js')), false, 'video-clarity.js 应已删除')
  const paths2 = ['src/main/app.mjs', 'src/main/kernel/paths.mjs', 'src/preload/media-agent-preload.js', 'src/shared/settings-schema.mjs']
  for (const rel of paths2) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    for (const forbidden of ['clarityBoost', 'claritySource', 'video-clarity', '__jukan_play_cfg']) assert.ok(!src.includes(forbidden), `${rel} 不应包含 ${forbidden}`)
  }
})

check('页内自绘收藏按钮：独立 shadow、全屏挂载、自动隐现、隔离世界零 Node 依赖', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'quick-favorite.js'), 'utf8')
  for (const k of ['attachShadow', 'fullscreenchange', 'data-jukan-fav', 'setTimeout', 'data-jukan-fav-res', 'fullscreenElement']) assert.ok(src.includes(k), `缺少 ${k}`)
  for (const k of ['ipcRenderer', 'require(']) assert.ok(!src.includes(k), `隔离世界脚本不应含 ${k}`)
  const router = fs.readFileSync(path.join(ROOT, 'src', 'main', 'library', 'router.mjs'), 'utf8')
  assert.ok(router.includes("'agent:favorite-toggle'") && router.includes("'agent:favorite-state'"), '主进程应处理页面收藏 IPC')
  assert.ok(router.includes('event.sender.getURL()'), '收藏目标必须取发送者自身 URL，不能信页面参数')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`unit: ${passed} 项通过`)
