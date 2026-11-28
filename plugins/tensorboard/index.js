// TensorBoard — run `python -m tensorboard.main` and embed the dashboard.
const { h } = pytechie.lib
let proc = null
let url = ''
const listeners = new Set()
const notifyAll = () => listeners.forEach((f) => f())

function start(logdir, port) {
  const python = pytechie.python.interpreter()
  if (!python) return pytechie.ui.notify('warning', 'TensorBoard', 'Configure a Python interpreter first.')
  url = ''
  proc = pytechie.process.spawn(python, ['-m', 'tensorboard.main', '--logdir', logdir, '--port', String(port), '--host', '127.0.0.1'])
  proc.log = ''
  proc.onOutput((s) => {
    proc.log = (proc.log + s).slice(-6000)
    if (!url && /http:\/\/(localhost|127\.0\.0\.1):\d+/.test(s)) url = `http://127.0.0.1:${port}/`
    if (/No module named ['"]?tensorboard/.test(s)) proc.missing = true
    notifyAll()
  })
  proc.onExit(() => {
    proc = proc && { ...proc, exited: true }
    url = ''
    notifyAll()
  })
  notifyAll()
}

pytechie.registerToolWindow({
  id: 'board',
  title: 'TensorBoard',
  icon: 'Activity',
  side: 'bottom',
  render(el) {
    const logdir = h('input', { className: 'input', value: pytechie.storage.get('logdir', 'logs'), style: { width: '220px', height: '24px' } })
    const port = h('input', { className: 'input', value: pytechie.storage.get('port', '6006'), style: { width: '70px', height: '24px' } })
    const btn = h('button', { className: 'btn small primary' })
    const status = h('span', { className: 'faint', style: { fontSize: '12px' } })
    const body = h('div', { className: 'grow', style: { position: 'relative', minHeight: '0' } })
    btn.addEventListener('click', () => {
      if (proc && !proc.exited) return proc.kill()
      pytechie.storage.set('logdir', logdir.value)
      pytechie.storage.set('port', port.value)
      start(logdir.value, Number(port.value) || 6006)
    })
    const draw = () => {
      const running = proc && !proc.exited
      btn.textContent = running ? 'Stop' : 'Start'
      status.textContent = running ? (url ? `Serving ${url}` : 'Starting…') : proc?.exited ? 'Stopped' : 'Not running'
      if (url && running) {
        if (!body.querySelector('iframe')) body.replaceChildren(h('iframe', { src: url, style: { border: '0', width: '100%', height: '100%', position: 'absolute', inset: '0', background: '#fff' } }))
      } else if (proc?.missing) {
        body.replaceChildren(h('div', { className: 'empty' }, 'TensorBoard is not installed in the project interpreter.', h('button', { className: 'btn small primary', onClick: () => pytechie.python.install(['tensorboard']) }, 'Install tensorboard')))
      } else {
        body.replaceChildren(h('pre', { className: 'output', style: { margin: '0' } }, proc?.log || 'Point the log directory at your SummaryWriter / Keras TensorBoard callback output (e.g. "runs" or "logs") and press Start.'))
      }
    }
    listeners.add(draw)
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head', style: { gap: '8px' } }, h('span', { className: 'title' }, 'TensorBoard'), h('span', { className: 'faint' }, 'logdir'), logdir, h('span', { className: 'faint' }, 'port'), port, btn, status),
      body))
    draw()
    return () => listeners.delete(draw)
  }
})

pytechie.registerCommand('open', 'TensorBoard: Open', () => pytechie.showToolWindow('board'))
