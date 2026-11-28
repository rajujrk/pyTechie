// Time Tracking — counts time while the window is focused and the user was active in the last 2 minutes.
const { h, basename } = pytechie.lib
const TICK = 15 // seconds
let lastInput = Date.now()
const onInput = () => { lastInput = Date.now() }
window.addEventListener('keydown', onInput, true)
window.addEventListener('mousedown', onInput, true)

const today = () => new Date().toISOString().slice(0, 10)
const fmt = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m`)
const load = () => pytechie.storage.get('log', {})
// tasks per project: [{ id, name, created, time, closed? }]; the active task collects the tracked time
const tasksOf = (root) => pytechie.storage.get('tasks', {})[root] ?? []
const saveTasks = (root, list) => pytechie.storage.set('tasks', { ...pytechie.storage.get('tasks', {}), [root]: list })
const activeOf = (root) => pytechie.storage.get('active', {})[root] ?? null
const setActive = (root, id) => pytechie.storage.set('active', { ...pytechie.storage.get('active', {}), [root]: id })
const statusText = (root, total) => {
  const task = tasksOf(root).find((x) => x.id === activeOf(root))
  return `⏱ ${fmt(total)}${task ? ` · ${task.name}` : ''}`
}

const item = pytechie.registerStatusBarItem({ id: 'today', text: '⏱ 0m', tooltip: 'Active time on this project today', onClick: () => pytechie.showToolWindow('log') })
const listeners = new Set()

const timer = setInterval(() => {
  const root = pytechie.workspace.root()
  if (!root || !document.hasFocus() || Date.now() - lastInput > 120000) return
  const log = load()
  const day = ((log[root] ??= {})[today()] ??= { total: 0, files: {} })
  day.total += TICK
  const f = pytechie.workspace.currentFile()
  if (f) day.files[f] = (day.files[f] ?? 0) + TICK
  pytechie.storage.set('log', log)
  const tasks = tasksOf(root)
  const task = tasks.find((x) => x.id === activeOf(root) && !x.closed)
  if (task) {
    task.time += TICK
    saveTasks(root, tasks)
  }
  item.update(statusText(root, day.total))
  listeners.forEach((l) => l())
}, TICK * 1000)

pytechie.registerToolWindow({
  id: 'log',
  title: 'Time Tracking',
  icon: 'Timer',
  side: 'right',
  render(el) {
    const body = h('div', { className: 'panel-body' })
    const tasksEl = h('div', { style: { borderBottom: '1px solid var(--border)' } })
    const newTask = h('input', { className: 'input grow', placeholder: 'New task (e.g. Fix login bug)', style: { height: '24px' } })
    let showClosed = false
    const refreshStatus = (root) => item.update(statusText(root, (load()[root] ?? {})[today()]?.total ?? 0))
    const addTask = () => {
      const root = pytechie.workspace.root()
      const name = newTask.value.trim()
      if (!root || !name) return
      const task = { id: Math.random().toString(36).slice(2), name, created: Date.now(), time: 0 }
      saveTasks(root, [task, ...tasksOf(root)])
      setActive(root, task.id)
      newTask.value = ''
      refreshStatus(root)
      draw()
    }
    newTask.addEventListener('keydown', (e) => e.key === 'Enter' && addTask())
    const drawTasks = (root) => {
      const active = activeOf(root)
      const list = tasksOf(root).filter((x) => showClosed || !x.closed)
      const update = (id, patch) => {
        saveTasks(root, tasksOf(root).map((x) => (x.id === id ? { ...x, ...patch } : x)))
        if (patch.closed && active === id) setActive(root, null)
        refreshStatus(root)
        draw()
      }
      tasksEl.replaceChildren(
        h('div', { className: 'row', style: { padding: '6px 10px', gap: '6px' } }, newTask, h('button', { className: 'btn small primary', onClick: addTask }, 'Add Task')),
        ...list.map((x) => h('div', { className: `list-row tt-task${x.id === active ? ' active' : ''}${x.closed ? ' closed' : ''}`, title: x.closed ? 'Closed task' : x.id === active ? 'Active task: tracked time goes here' : 'Click to make this the active task',
          onClick: () => { if (!x.closed) { setActive(root, x.id === active ? null : x.id); refreshStatus(root); draw() } } },
          h('span', { style: { width: '10px', color: x.id === active ? 'var(--ok)' : 'var(--text-faint)' } }, x.id === active ? '●' : '○'),
          h('span', { className: 'grow ellipsis', style: x.closed ? { textDecoration: 'line-through', opacity: '0.6' } : {} }, x.name),
          h('span', { className: 'badge' }, fmt(x.time)),
          h('button', { className: 'icon-btn sm', title: x.closed ? 'Reopen task' : 'Close task', onClick: (e) => { e.stopPropagation(); update(x.id, { closed: !x.closed }) } }, x.closed ? '↺' : '✓'),
          h('button', { className: 'icon-btn sm', title: 'Delete task', onClick: (e) => { e.stopPropagation(); saveTasks(root, tasksOf(root).filter((y) => y.id !== x.id)); if (active === x.id) setActive(root, null); refreshStatus(root); draw() } }, '×'))),
        ...(tasksOf(root).some((x) => x.closed) ? [h('label', { className: 'check faint', style: { padding: '4px 12px', fontSize: '12px' } }, h('input', { type: 'checkbox', checked: showClosed, onChange: (e) => { showClosed = e.target.checked; draw() } }), 'Show closed tasks')] : []))
    }
    const draw = () => {
      const root = pytechie.workspace.root()
      drawTasks(root)
      const days = Object.entries(load()[root] ?? {}).sort((a, b) => b[0].localeCompare(a[0]))
      if (!days.length) return body.replaceChildren(h('div', { className: 'empty' }, 'No time recorded yet. Time counts while you work in this window.'))
      body.replaceChildren(...days.slice(0, 30).map(([d, v], i) => h('div', { style: { padding: '8px 12px', borderBottom: '1px solid var(--border)' } },
        h('div', { className: 'row' }, h('b', { className: 'grow' }, d === today() ? 'Today' : d), h('span', { className: 'badge accent' }, fmt(v.total))),
        i < 3 ? Object.entries(v.files).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([f, s]) =>
          h('div', { className: 'row faint', style: { fontSize: '12px', marginTop: '3px', cursor: 'pointer' }, onClick: () => pytechie.workspace.openFile(f) }, h('span', { className: 'grow ellipsis' }, basename(f)), fmt(s))) : null)))
    }
    listeners.add(draw)
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } }, h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Time Tracking')), tasksEl, body))
    draw()
    return () => listeners.delete(draw)
  }
})

pytechie.registerCommand('reset', 'Time Tracking: Reset Today', () => {
  const log = load()
  const root = pytechie.workspace.root()
  if (log[root]) delete log[root][today()]
  pytechie.storage.set('log', log)
  item.update('⏱ 0m')
  listeners.forEach((l) => l())
})
pytechie.workspace.onDidSave(() => onInput())

// stop counting and remove the global listeners when the plugin is disabled or uninstalled
pytechie.onDispose(() => {
  clearInterval(timer)
  window.removeEventListener('keydown', onInput, true)
  window.removeEventListener('mousedown', onInput, true)
})
