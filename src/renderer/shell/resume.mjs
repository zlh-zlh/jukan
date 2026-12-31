/* 续播提示条：只经 window.hub 契约回主进程。 */
const hub = window.hub
const q = new URLSearchParams(location.search)
const t = Number(q.get('t')) || 0
const title = q.get('title') || ''

function fmt(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const hh = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`
}

document.getElementById('rTime').textContent = `上次看到 ${fmt(t)}`
document.getElementById('rTitle').textContent = title || '继续观看'

let busy = false
async function decide(accept) {
  if (busy) return
  busy = true
  try {
    await hub.invoke('resume:decide', { accept })
  } catch (_) {}
  busy = false
}

document.getElementById('btnResume').addEventListener('click', () => decide(true))
document.getElementById('btnRestart').addEventListener('click', () => decide(false))
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') decide(true)
})
