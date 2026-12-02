// Requirements Tools — freeze / install / verify requirements.txt.
const reqPath = () => `${pytechie.workspace.root()}/requirements.txt`
const norm = (n) => n.toLowerCase().replace(/[-_.]+/g, '-')

async function pip(args) {
  const py = pytechie.python.interpreter()
  if (!py) throw new Error('Configure a Python interpreter first')
  return pytechie.exec(py, ['-m', 'pip', ...args, '--disable-pip-version-check'], { timeout: 300000 })
}

pytechie.registerCommand('freeze', 'Requirements: Freeze installed packages to requirements.txt', async () => {
  try {
    const r = await pip(['freeze', '--exclude-editable'])
    if (r.code !== 0) throw new Error(r.stderr)
    if (!(await pytechie.ui.confirm('Overwrite requirements.txt with the installed packages?', `${r.stdout.split('\n').filter(Boolean).length} packages`))) return
    await pytechie.workspace.writeFile(reqPath(), r.stdout)
    await pytechie.workspace.openFile(reqPath())
    pytechie.ui.notify('success', 'requirements.txt updated')
  } catch (e) {
    pytechie.ui.notify('error', 'Freeze failed', e.message)
  }
})

pytechie.registerCommand('install', 'Requirements: Install requirements.txt', () => pytechie.python.install(['-r', reqPath()]))

pytechie.registerCommand('check', 'Requirements: Check for missing packages', async () => {
  try {
    const text = await pytechie.workspace.readFile(reqPath())
    const wanted = text.split('\n').map((l) => l.split('#')[0].trim()).filter((l) => l && !l.startsWith('-')).map((l) => l.split(/[<>=!~;\[ ]/)[0])
    const r = await pip(['list', '--format', 'json'])
    const have = new Set(JSON.parse(r.stdout).map((p) => norm(p.name)))
    const missing = wanted.filter((w) => !have.has(norm(w)))
    if (!missing.length) pytechie.ui.notify('success', 'All requirements are installed', `${wanted.length} packages checked`)
    else pytechie.ui.notify('warning', `${missing.length} requirement${missing.length > 1 ? 's are' : ' is'} missing`, missing.join(', '))
  } catch (e) {
    pytechie.ui.notify('error', 'Check failed', e.message)
  }
})
