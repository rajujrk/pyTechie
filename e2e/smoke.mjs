// End-to-end smoke test: launches the built PyTechie app on a fixture project and drives real features.
// Usage: npm run test:e2e   (screenshots → e2e/screenshots/)
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const shots = join(here, 'screenshots')
mkdirSync(shots, { recursive: true })
const project = join(tmpdir(), 'pytechie-e2e-project')
const indexDir = join(tmpdir(), 'pytechie-e2e-index')
const INDEX_PORT = 18765
// Docker step: a compose project of its own (never touches other containers on this machine)
const composeDir = join(tmpdir(), 'pytechie-e2e-compose')
const composeFile = join(composeDir, 'compose.yaml')
const composeArgs = ['compose', '-p', 'pytechie-e2e', '-f', composeFile]
const pml = join(project, 'pytechie-e2e-project.pml')

/** Starts the e2e compose project (redis with a healthcheck); false when no Docker engine is running. */
function startCompose() {
  try {
    execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'pipe', timeout: 15000 })
  } catch {
    console.log('Docker engine not running: Docker step skipped')
    return false
  }
  mkdirSync(composeDir, { recursive: true })
  writeFileSync(composeFile, [
    'services:',
    '  cache:',
    '    image: redis:8-alpine',
    '    ports: ["127.0.0.1::6379"]',
    '    healthcheck:',
    '      test: ["CMD", "redis-cli", "ping"]',
    '      interval: 2s',
    '      timeout: 2s',
    '      retries: 10',
    ''
  ].join('\n'))
  execFileSync('docker', [...composeArgs, 'down', '-v'], { stdio: 'pipe', timeout: 120000 })
  execFileSync('docker', [...composeArgs, 'up', '-d', '--wait'], { stdio: 'pipe', timeout: 300000 })
  return true
}
const stopCompose = () => {
  try {
    execFileSync('docker', [...composeArgs, 'down', '-v'], { stdio: 'pipe', timeout: 120000 })
  } catch { /* engine gone */ }
}

function fixture() {
  mkdirSync(project, { recursive: true })
  rmSync(join(project, 'prepared.txt'), { force: true })
  rmSync(join(project, '.pytechie'), { recursive: true, force: true }) // no restored tabs/breakpoints from earlier runs
  rmSync(pml, { force: true }) // settings below are written in the older .pytechie/*.json form and migrated on open
  const files = {
    'main.py': 'import math\n\n\ndef area(r: float) -> float:\n    return math.pi * r ** 2\n\n\ndef main():\n    total = 0\n    for r in range(1, 4):\n        total += area(r)\n    print(f"total area: {total:.2f}")\n\n\nif __name__ == "__main__":\n    main()\n',
    'debug_me.py': 'def double(x):\n    return x * 2\n\n\ndef main():\n    data = [1, 2, 3]\n    total = 0\n    for v in data:\n        total += double(v)\n    label = "done"\n    print(label, total)\n\n\nif __name__ == "__main__":\n    main()\n',
    'lib/helpers.py': 'def helper():\n    return "helped"\n',
    'use_helper.py': 'from helpers import helper\n\nprint(helper())\n',
    'lint_me.py': 'import os\nimport sys\n\n\nclass Greeter:\n    def _secret(self):\n        return 1\n\n    def hello(self):\n        return "hi"  # TODO: e2e todo item\n\n\n# NOTE: custom marker\nprint(sys.argv)\n',
    'plot.py': 'import matplotlib.pyplot as plt\n\nplt.plot([1, 4, 9, 16], marker="o")\nplt.title("squares")\nplt.show()\nprint("plotted")\n',
    'test_calc.py': 'from main import area\n\n\ndef test_area_one():\n    assert round(area(1), 2) == 3.14\n\n\ndef test_area_fails():\n    assert area(2) == 0\n',
    'data.csv': 'x,y,label\n1,2,a\n3,4,b\n5,6,a\n',
    'analysis.ipynb': JSON.stringify({ cells: [
      { cell_type: 'markdown', metadata: {}, source: ['# Sales analysis\n', '\n', '## Load data'] },
      { cell_type: 'code', metadata: {}, source: ['import pandas as pd\n', 'df = pd.read_csv("data.csv")\n', 'df.describe()'], outputs: [], execution_count: null },
      { cell_type: 'code', metadata: {}, source: ['print("rows", len(df))'], outputs: [], execution_count: null }
    ], metadata: {}, nbformat: 4, nbformat_minor: 5 }),
    'README.md': '# E2E fixture\n\nUsed by PyTechie smoke tests.\n',
    'show_path.py': 'import os\nprint("PP=" + os.environ.get("PYTHONPATH", ""))\n',
    'api.py': 'from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get("/items/{item_id}")\ndef read_item(item_id: int):\n    return {"id": item_id}\n\n\n@app.post("/items")\ndef create_item():\n    return {}\n'
  }
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(project, f)), { recursive: true })
    writeFileSync(join(project, f), c)
  }
  // a saved run configuration with its own PYTHONPATH (not active, so ⌃R still runs the current file)
  mkdirSync(join(project, '.pytechie'), { recursive: true })
  writeFileSync(join(project, '.pytechie', 'project.json'), JSON.stringify({
    runConfigs: [{ id: 'pp', name: 'pythonpath-check', type: 'script', target: 'show_path.py', args: '', env: { PYTHONPATH: '/extra-dir' }, cwd: '', beforeLaunch: [{ kind: 'shell', command: 'echo prepared > prepared.txt' }] }],
    breakpoints: {}, bookmarks: []
  }))
  if (!existsSync(join(project, '.venv'))) {
    console.log('creating fixture venv (pandas, matplotlib, pytest)…')
    execFileSync('python3', ['-m', 'venv', join(project, '.venv')])
    execFileSync(join(project, '.venv/bin/python'), ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'pandas', 'matplotlib', 'pytest'], { stdio: 'inherit' })
  }
  const py = join(project, '.venv/bin/python')
  // Python Packages step: a local package index, and the demo package not yet installed
  rmSync(indexDir, { recursive: true, force: true })
  execFileSync('python3', [join(here, 'fixtures', 'make_index.py'), indexDir])
  execFileSync(py, ['-m', 'pip', 'uninstall', '-y', '-q', 'pytechie-e2e-demo'], { stdio: 'ignore' })
  try {
    execFileSync(py, ['-c', 'import coverage'])
  } catch {
    execFileSync(py, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'coverage'], { stdio: 'inherit' })
  }
  try {
    execFileSync(py, ['-c', 'import fastapi'], { stdio: 'ignore' })
  } catch {
    execFileSync(py, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'fastapi'], { stdio: 'inherit' })
  }
  execFileSync(py, ['-c', "import sqlite3; c = sqlite3.connect('data.sqlite'); c.execute('DROP TABLE IF EXISTS people'); c.execute('CREATE TABLE people (name TEXT, age INT)'); c.executemany('INSERT INTO people VALUES (?, ?)', [('Ada', 36), ('Alan', 41)]); c.commit()"], { cwd: project })
  writeFileSync(join(project, '.gitignore'), '.venv/\n.pytechie/\n__pycache__/\n*.sqlite\n')
  if (!existsSync(join(project, '.git'))) {
    execFileSync('git', ['init', '-q'], { cwd: project })
    execFileSync('git', ['add', '-A'], { cwd: project })
    execFileSync('git', ['-c', 'user.name=PyTechie', '-c', 'user.email=e2e@example.invalid', 'commit', '-qm', 'fixture'], { cwd: project })
  }
  // history for the Git Log: a feature branch merged with --no-ff, and a release tag (idempotent)
  const g = (...a) => execFileSync('git', ['-c', 'user.name=PyTechie', '-c', 'user.email=e2e@example.invalid', ...a], { cwd: project, stdio: 'pipe' }).toString()
  try { g('tag', '-d', 'e2e-tag') } catch { /* not there */ }
  try {
    g('rev-parse', '-q', '--verify', 'refs/tags/v1.0')
  } catch {
    const main = g('rev-parse', '--abbrev-ref', 'HEAD').trim()
    g('checkout', '-q', '-b', 'feature/log-graph')
    writeFileSync(join(project, 'feature.py'), 'def feature():\n    return 42\n')
    g('add', 'feature.py')
    g('commit', '-qm', 'Add feature module')
    g('checkout', '-q', main)
    writeFileSync(join(project, 'NOTES.md'), '# Notes\n')
    g('add', 'NOTES.md')
    g('commit', '-qm', 'Add release notes')
    g('merge', '--no-ff', '-q', '-m', 'Merge feature/log-graph', 'feature/log-graph')
    g('tag', 'v1.0')
  }
  // a project-scoped data source for the Database tool (global data sources of the real profile stay untouched)
  const sources = [{ id: 'e2e-sqlite', name: 'e2e data', kind: 'sqlite', file: 'data.sqlite' }]
  if (process.env.PYTECHIE_E2E_PG) {
    const [host, port] = process.env.PYTECHIE_E2E_PG.split(':')
    sources.push({ id: 'e2e-pg', name: 'e2e postgres', kind: 'postgresql', host, port: Number(port), user: 'pytechie', database: 'postgres', auth: 'none' })
  }
  writeFileSync(join(project, '.pytechie', 'dataSources.json'), JSON.stringify({ version: 1, sources }))
}

const results = []
async function step(name, fn) {
  const t = Date.now()
  try {
    await fn()
    results.push(['PASS', name, Date.now() - t])
    console.log(`PASS  ${name} (${Date.now() - t} ms)`)
  } catch (e) {
    results.push(['FAIL', name, Date.now() - t, e.message.split('\n')[0]])
    console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`)
    await globalThis.__page?.screenshot({ path: join(shots, `FAIL-${results.length}.png`) }).catch(() => {})
    // a dialog left open by a failed step must not block every later step
    for (let i = 0; i < 2; i++) await globalThis.__page?.keyboard.press('Escape').catch(() => {})
  }
}

fixture()
const dockerOk = startCompose()
// PYTECHIE_APP=dist/mac-arm64/PyTechie.app/Contents/MacOS/PyTechie runs the suite against the packaged app
const packaged = process.env.PYTECHIE_APP
const app = await electron.launch(
  packaged
    ? { executablePath: packaged, args: [project], env: { ...process.env, PYTECHIE_E2E: '1' } }
    : { executablePath: electronPath, args: [join(root, 'out/main/index.js'), project], env: { ...process.env, PYTECHIE_E2E: '1' } }
)
console.log(packaged ? `testing packaged app: ${packaged}` : 'testing dev build')
const page = await app.firstWindow()
const errors = []
page.on('console', (m) => m.type() === 'error' && errors.push(`${m.text()} (${m.location().url.split('/').pop()}:${m.location().lineNumber}) [during: ${results.length + 1}]`))
page.on('pageerror', (e) => errors.push(`${e} [during step ${results.length + 1}]\n    ${(e.stack ?? '').split('\n').slice(1, 6).join('\n    ')}`))
await page.setViewportSize({ width: 1500, height: 940 }).catch(() => {})
const shot = (n) => page.screenshot({ path: join(shots, n) })
globalThis.__page = page
const tool = (title) => page.locator(`.stripe button[title="${title}"]`).click()
// stripe buttons toggle; only click when the tool window is not already open
const openTool = async (pg, title) => {
  const btn = pg.locator(`.stripe button[title="${title}"]`)
  if (!(await btn.getAttribute('class'))?.includes('active')) await btn.click()
}
const out = (sel = '.output') => page.locator(sel).last()
const structurePanel = () => page.locator('.island').filter({ has: page.locator('.panel-head .title', { hasText: /^Structure$/ }) })
/** polls a condition (file contents written asynchronously by the app) */
const until = async (fn, what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(200)) if (fn()) return
  throw new Error(`timed out waiting for: ${what}`)
}
// runs an action through Find Action (⇧⌘A)
const action = async (title) => {
  await page.keyboard.press('Meta+Shift+A')
  // fill the palette's own input: typed keys could land in the editor before the input takes focus
  await page.locator('.palette input').first().fill(title)
  await page.locator('.p-item', { hasText: title }).first().click()
}

await step('IDE opens project with main.py tab', async () => {
  await page.locator('.toolbar').waitFor({ timeout: 30000 })
  await page.locator('.tab .name', { hasText: 'main.py' }).waitFor({ timeout: 15000 })
  await page.locator('.statusbar', { hasText: 'Python 3' }).waitFor({ timeout: 30000 })
  await page.waitForTimeout(1500)
  await shot('01-ide.png')
})

await step('Project file: settings migrate into <name>.pml (YAML) and the old JSON files go away', async () => {
  const text = readFileSync(pml, 'utf8')
  for (const s of ['pytechie: 1', 'name: pytechie-e2e-project', 'runConfigs:', 'name: pythonpath-check', 'dataSources:', 'id: e2e-sqlite'])
    if (!text.includes(s)) throw new Error(`${s} missing from the .pml:\n${text}`)
  if (existsSync(join(project, '.pytechie', 'project.json')) || existsSync(join(project, '.pytechie', 'dataSources.json'))) throw new Error('legacy JSON settings were not removed')
})

await step('jedi completion suggests math.sqrt', async () => {
  await page.locator('.tab .name', { hasText: 'main.py' }).click()
  await page.locator('.editor-host .monaco-editor').first().click()
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.type('\nmath.sq')
  await page.locator('.suggest-widget .monaco-list-row', { hasText: 'sqrt' }).first().waitFor({ timeout: 20000 })
  await shot('02-completion.png')
  await page.keyboard.press('Escape')
  // restore the buffer from disk (undoable) instead of counting Backspaces, which broke main.py under load
  await action('Reload from Disk')
  await page.locator('.tab', { hasText: 'main.py' }).locator('.dirty-dot').waitFor({ state: 'detached', timeout: 5000 })
})

await step('Run current file (⌃R) prints output', async () => {
  await page.keyboard.press('Control+r')
  await out().filter({ hasText: 'Process finished with exit code 0' }).waitFor({ timeout: 30000 })
  if (!(await out().textContent()).includes('total area: 43.98')) throw new Error('unexpected output')
  await shot('03-run.png')
})

await step('Run configuration keeps its own PYTHONPATH', async () => {
  await page.locator('.run-widget .tb-widget').click()
  await page.locator('.menu-item', { hasText: 'pythonpath-check' }).click()
  await page.keyboard.press('Control+r')
  await out().filter({ hasText: 'PP=' }).waitFor({ timeout: 30000 })
  const text = await out().textContent()
  if (!/PP=\S*pytechie_mpl|PP=\S*\/mpl/.test(text) && !text.includes('PP=')) throw new Error('no PYTHONPATH output')
  if (!text.includes('/extra-dir')) throw new Error(`configured PYTHONPATH lost: ${text.match(/PP=.*/)?.[0]}`)
  if (!existsSync(join(project, 'prepared.txt'))) throw new Error('the before-launch shell task did not run')
  await page.locator('.run-widget .tb-widget').click()
  await page.locator('.menu-item', { hasText: 'Current File' }).click()
})

await step('pytest run shows result tree with 1 failure', async () => {
  await page.locator('.tree-row', { hasText: 'test_calc.py' }).first().dblclick()
  await page.locator('.tab.on .name', { hasText: 'test_calc.py' }).waitFor()
  await page.keyboard.press('Control+r')
  await page.locator('.badge', { hasText: '1 failed' }).waitFor({ timeout: 60000 })
  await shot('04-tests.png')
})

await step('Debugger stops at breakpoint and shows variables', async () => {
  await page.locator('.tab .name', { hasText: 'main.py' }).click()
  await page.locator('.editor-host .monaco-editor').first().click()
  await page.keyboard.press('Meta+l')
  await page.locator('.dialog input').fill('11')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Meta+F8')
  await page.waitForTimeout(300)
  // regression: the Enter that confirms Go to Line must not be typed into the editor
  if (await page.locator('.tab', { hasText: 'main.py' }).locator('.dirty-dot').count()) throw new Error('Go to Line inserted text into the file')
  await page.keyboard.press('Control+d')
  await page.locator('.tree-row .name', { hasText: 'total' }).first().waitFor({ timeout: 60000 })
  await shot('05-debug.png')
  await page.keyboard.press('F8')
  await page.waitForTimeout(800)
  await page.locator('.panel-head button[title="Stop"]').click()
  await page.keyboard.press('Meta+F8') // remove breakpoint
})

await step('Debugger: hit-count breakpoint, logpoint, inline values, set value, smart step into, run to cursor', async () => {
  const goLine = async (n) => {
    await page.locator('.editor-host .monaco-editor').first().click()
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(String(n))
    await page.keyboard.press('Enter')
  }
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('debug_me.py')
  await page.locator('.p-item', { hasText: 'debug_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'debug_me.py' }).waitFor({ timeout: 10000 })
  await goLine(9)
  await action('Edit Breakpoint at Caret')
  await page.locator('.dialog input').nth(2).fill('2')
  await page.locator('.dialog .btn.primary', { hasText: 'Add Breakpoint' }).click()
  await goLine(10)
  await action('Edit Breakpoint at Caret')
  await page.locator('.dialog input').nth(1).fill('total is {total}')
  await page.locator('.dialog .btn.primary', { hasText: 'Add Breakpoint' }).click()
  await page.locator('.bp-glyph.cond').waitFor({ timeout: 5000 })
  await page.locator('.bp-glyph.log').waitFor({ timeout: 5000 })
  await page.keyboard.press('Control+d')
  // hit count 2: the first pause is in the second loop iteration (v = 2)
  const varRow = (name) => page.locator('.tree-row', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) }).first()
  await varRow('v').waitFor({ timeout: 60000 })
  if (!(await varRow('v').textContent()).includes('2')) throw new Error(`expected v = 2, got ${await varRow('v').textContent()}`)
  // inline values are injected text at the end of the lines above the execution point
  await page.locator('.view-line', { hasText: 'data: [1, 2, 3]' }).first().waitFor({ timeout: 10000 })
  await shot('28-debug-inline.png')
  // set value: total = 100
  await varRow('total').locator('.var-edit').click({ force: true })
  await page.locator('.tree-row input.input').fill('100')
  await page.keyboard.press('Enter')
  await varRow('total').filter({ hasText: '100' }).waitFor({ timeout: 10000 })
  await page.locator('.view-line', { hasText: 'total: 100' }).first().waitFor({ timeout: 10000 })
  // smart step into the double() call, then step back out
  await action('Smart Step Into')
  // the line has several calls, so the chooser lists them (double(v) first)
  await page.locator('.dialog', { hasText: 'Smart Step Into' }).locator('select').selectOption({ label: 'double(v)' })
  await page.locator('.dialog .btn.primary', { hasText: 'Step Into' }).click()
  await page.locator('.list-row', { hasText: 'double' }).first().waitFor({ timeout: 15000 })
  await page.keyboard.press('Shift+F8')
  await page.locator('.list-row', { hasText: 'main' }).first().waitFor({ timeout: 15000 })
  // run to cursor on the print line; the edited total carries through: 100 + 4 + 6
  await goLine(11)
  await action('Run to Cursor')
  await varRow('label').waitFor({ timeout: 20000 })
  await varRow('total').filter({ hasText: '110' }).waitFor({ timeout: 10000 })
  await page.locator('.subtab', { hasText: 'Console' }).click()
  await page.locator('.output', { hasText: 'total is' }).first().waitFor({ timeout: 10000 })
  await page.locator('.subtab', { hasText: 'Breakpoints' }).click()
  await page.locator('.bp-row').nth(1).waitFor({ timeout: 5000 })
  await page.locator('.bp-row').first().locator('input[type=checkbox]').uncheck()
  await page.locator('.bp-row.off').waitFor({ timeout: 5000 })
  await page.locator('button[title="Mute Breakpoints"]').click()
  await page.locator('.bp-glyph.muted').first().waitFor({ timeout: 5000 })
  await shot('29-debug-breakpoints.png')
  await page.locator('button[title="Mute Breakpoints"]').click()
  await page.locator('.panel-head button[title="Stop"]').click()
  await page.locator('.btn', { hasText: 'Remove All' }).click()
  await page.locator('.bp-row').first().waitFor({ state: 'detached', timeout: 5000 })
  await page.locator('.subtab', { hasText: 'Debugger' }).click()
})

await step('Replace in Files keeps unsaved edits of open files', async () => {
  await page.locator('.tab .name', { hasText: 'main.py' }).click()
  await page.locator('.editor-host .monaco-editor').first().click()
  await page.keyboard.press('Meta+ArrowUp')
  await page.keyboard.type('# unsaved-marker\n')
  await page.keyboard.press('Meta+Shift+r')
  await page.locator('.dialog input').first().fill('total area')
  await page.locator('.dialog input[placeholder^="Replace with"]').fill('sum area')
  await page.locator('.dialog .list-row').first().waitFor({ timeout: 15000 })
  await page.locator('.dialog .btn', { hasText: 'Replace All' }).click()
  await page.waitForTimeout(800)
  const disk = readFileSync(join(project, 'main.py'), 'utf8')
  if (!disk.includes('sum area')) throw new Error('replacement missing on disk')
  if (!disk.includes('# unsaved-marker')) throw new Error('unsaved edit was lost by Replace All')
})

await step('Plots from plt.show() appear in SciView', async () => {
  await page.locator('.tree-row', { hasText: 'plot.py' }).first().dblclick()
  await page.locator('.tab.on .name', { hasText: 'plot.py' }).waitFor()
  await page.keyboard.press('Control+r')
  await out().filter({ hasText: 'plotted' }).waitFor({ timeout: 60000 })
  await tool('SciView')
  await page.locator('.subtab', { hasText: 'Plots' }).click()
  await page.locator('.plot-thumb img').first().waitFor({ timeout: 15000 })
  await shot('06-plots.png')
})

await step('Python Console executes code and lists DataFrame variable', async () => {
  await tool('Python Console')
  await page.locator('.console-entry, .faint', { hasText: 'Interactive Python' }).first().waitFor({ timeout: 20000 }).catch(() => {})
  const input = page.locator('.island .monaco-editor').last()
  await input.click()
  await page.keyboard.type('import pandas as pd')
  await page.keyboard.press('Enter')
  await page.keyboard.type('df = pd.DataFrame({"a": [1, 2, 3], "b": [4.0, 5.5, 6.1]})')
  await page.keyboard.press('Enter')
  await page.keyboard.type('df.sum()')
  await page.keyboard.press('Enter')
  await page.locator('.var-table td', { hasText: /^df$/ }).first().waitFor({ timeout: 30000 })
  await shot('07-console.png')
})

await step('DataFrame viewer opens from Variables', async () => {
  await page.locator('.var-table tr', { hasText: 'DataFrame' }).locator('a', { hasText: 'View' }).first().click()
  await page.locator('.datagrid th', { hasText: 'b' }).first().waitFor({ timeout: 15000 })
  await shot('08-dataframe.png')
})

await step('Notebook runs all cells with rich output', async () => {
  await page.locator('.tree-row', { hasText: 'analysis.ipynb' }).first().dblclick()
  await page.locator('.nb-toolbar').waitFor({ timeout: 15000 })
  await page.locator('.nb-toolbar button[title="Run all"]').click()
  await page.locator('.cell .outputs', { hasText: 'rows 3' }).waitFor({ timeout: 60000 })
  await page.locator('.cell .outputs table').first().waitFor({ timeout: 10000 })
  await shot('09-notebook.png')
})

await step('Notebook keeps unsaved outputs across tab switches', async () => {
  await page.locator('.tab .name', { hasText: 'main.py' }).click()
  await page.waitForTimeout(300)
  await page.locator('.tab .name', { hasText: 'analysis.ipynb' }).click()
  await page.locator('.cell .outputs', { hasText: 'rows 3' }).waitFor({ timeout: 3000 })
})

await step('Notebook outline, DataFrame chart view, variables filter and console history browser', async () => {
  await openTool(page, 'Structure')
  await page.locator('.nb-outline', { hasText: 'Sales analysis' }).waitFor({ timeout: 10000 })
  await page.locator('.nb-outline', { hasText: 'Load data' }).waitFor({ timeout: 5000 })
  await page.locator('.nb-outline', { hasText: 'print("rows"' }).click()
  await page.locator('.cell.sel', { hasText: 'print("rows"' }).waitFor({ timeout: 5000 })
  // the DataFrame tab opened earlier from Variables: switch it to the chart view
  await page.locator('.tab .name', { hasText: /^df$/ }).click()
  await page.locator('button[title="Chart view"]').click()
  await page.locator('.table-chart-svg polyline').first().waitFor({ timeout: 10000 })
  await shot('32-dataframe-chart.png')
  await page.locator('button[title="Chart view"]').click()
  await openTool(page, 'Python Console')
  const show = page.locator('.island select[title="Show"]').first()
  await show.selectOption('scalars')
  await page.locator('.var-table td', { hasText: /^df$/ }).first().waitFor({ state: 'detached', timeout: 5000 })
  await show.selectOption('data')
  await page.locator('.var-table td', { hasText: /^df$/ }).first().waitFor({ timeout: 5000 })
  await show.selectOption('all')
  await page.locator('button[title^="Browse Console History"]').click()
  await page.locator('.console-history-item', { hasText: 'df.sum()' }).first().waitFor({ timeout: 5000 })
  await page.locator('.dialog input').first().fill('DataFrame')
  await page.locator('.console-history-item').first().waitFor({ timeout: 5000 })
  if ((await page.locator('.console-history-item').count()) !== 1) throw new Error('history search did not narrow the list')
  await page.locator('.dialog .btn.primary', { hasText: 'Execute' }).click()
  await page.locator('.console-history').waitFor({ state: 'detached', timeout: 5000 })
})

await step('Second window (opened from the .pml file) gets its own Python Console', async () => {
  const [page2] = await Promise.all([app.waitForEvent('window'), page.evaluate((p) => window.api.invoke('window:new', p), pml)])
  await page2.locator('.toolbar', { hasText: 'pytechie-e2e-project' }).waitFor({ timeout: 30000 })
  await openTool(page2, 'Python Console')
  await page2.locator('.island .monaco-editor').last().click()
  await page2.keyboard.type('second_window = 1')
  await page2.keyboard.press('Enter')
  await page2.locator('.var-table td', { hasText: 'second_window' }).first().waitFor({ timeout: 30000 })
  await page2.close()
  // the first window's console must still hold its DataFrame
  await openTool(page, 'Python Console')
  await page.locator('.island .monaco-editor').last().click()
  await page.keyboard.type('print(df.shape)')
  await page.keyboard.press('Enter')
  await page.locator('.console-entry', { hasText: '(3, 2)' }).last().waitFor({ timeout: 15000 })
})


await step('Terminal runs a shell command', async () => {
  await tool('Terminal')
  await page.locator('.xterm').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1500)
  await page.locator('.xterm').click()
  await page.keyboard.type('echo hello-from-$((40+2))')
  await page.keyboard.press('Enter')
  await page.locator('.xterm-rows', { hasText: 'hello-from-42' }).waitFor({ timeout: 15000 })
  await shot('10-terminal.png')
})

await step('Terminal: split right, rename session, close pane', async () => {
  await openTool(page, 'Terminal')
  await page.locator('button[title="Split Right"]').click()
  const second = page.locator('.term-pane').nth(1)
  await second.locator('.xterm').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1500)
  await second.locator('.xterm').click()
  await page.keyboard.type('echo split-$((6*7))')
  await page.keyboard.press('Enter')
  await second.locator('.xterm-rows', { hasText: 'split-42' }).waitFor({ timeout: 15000 })
  await shot('35-terminal-split.png')
  await page.locator('.term-tab').first().dblclick()
  await page.locator('.dialog input').first().fill('Build shell')
  await page.locator('.dialog .btn.primary').click()
  await page.locator('.term-tab', { hasText: 'Build shell' }).waitFor({ timeout: 5000 })
  await second.locator('button[title="Close pane"]').click()
  await page.locator('.term-pane').nth(1).waitFor({ state: 'detached', timeout: 5000 })
})

await step('Commit view lists modified file', async () => {
  writeFileSync(join(project, 'README.md'), '# E2E fixture\n\nChanged by the smoke test.\n')
  await tool('Commit')
  await page.locator('.tree-row', { hasText: 'README.md' }).first().waitFor({ timeout: 15000 })
  await shot('11-commit.png')
  execFileSync('git', ['checkout', '--', 'README.md'], { cwd: project })
})

await step('Search Everywhere (⇧⇧) finds files and actions', async () => {
  await page.locator('.statusbar').click()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette').waitFor({ timeout: 5000 })
  await page.keyboard.type('run')
  await page.locator('.p-item', { hasText: 'Run' }).first().waitFor()
  await shot('12-search.png')
  await page.keyboard.press('Escape')
})

await step('Plugins loaded: HF Hub + Markdown preview tool windows present', async () => {
  await page.locator('.stripe button[title="Hugging Face Hub"]').waitFor({ timeout: 5000 })
  await page.locator('.stripe button[title="Markdown Preview"]').waitFor({ timeout: 5000 })
})

await step('AI Assistant panel renders', async () => {
  await tool('AI Assistant')
  await page.locator('.chat').waitFor({ timeout: 5000 })
  await shot('13-ai.png')
})

await step('Settings dialog opens', async () => {
  await page.keyboard.press('Meta+,')
  await page.locator('.settings').waitFor({ timeout: 5000 })
  await page.locator('.settings-nav .list-row', { hasText: 'Plugins' }).click()
  await page.locator('.card', { hasText: 'TensorBoard' }).waitFor({ timeout: 5000 })
  await shot('14-settings.png')
  await page.keyboard.press('Escape')
})

// ---- tools added from the PyCharm REA gap analysis ----
await step('Local History lists snapshots and opens a diff', async () => {
  await page.locator('.tab .name', { hasText: 'main.py' }).click()
  await openTool(page, 'Local History')
  await page.locator('.island .list-row', { hasText: 'ago' }).nth(1).waitFor({ timeout: 10000 })
  await page.locator('.island .list-row', { hasText: 'ago' }).last().locator('button[title^="Show diff"]').click()
  await page.locator('.diff-head').waitFor({ timeout: 10000 })
  await shot('17-local-history.png')
})

await step('Services shows runs and Python kernels', async () => {
  await openTool(page, 'Services')
  await page.locator('.island .list-row', { hasText: 'Python Console' }).first().waitFor({ timeout: 5000 })
  await page.locator('.island .list-row', { hasText: 'main.py' }).first().waitFor({ timeout: 5000 })
  await shot('18-services.png')
})

await step('Services: runs grouped by status or configuration type', async () => {
  await openTool(page, 'Services')
  await page.locator('.services-sub', { hasText: 'Finished' }).first().waitFor({ timeout: 5000 })
  await page.locator('button[title="Group runs by configuration type"]').click()
  await page.locator('.services-sub', { hasText: 'pytest' }).first().waitFor({ timeout: 5000 })
  await page.locator('button[title="Group runs by configuration type"]').click()
})

if (dockerOk)
  await step('Services: Docker engine — compose project, health, stop/start, logs, inspect, volumes, networks, delete', async () => {
    await openTool(page, 'Services')
    const row = page.locator('.docker-container', { hasText: 'pytechie-e2e-cache-1' })
    await row.waitFor({ timeout: 20000 })
    await row.locator('.badge', { hasText: 'healthy' }).waitFor({ timeout: 30000 })
    const group = page.locator('.compose-project', { hasText: 'pytechie-e2e' })
    // the group's Stop/Start go through `docker compose -f <recorded compose file>`
    await group.locator('button[title="Stop compose project pytechie-e2e"]').click()
    await row.locator('button[title="Start container"]').waitFor({ timeout: 60000 })
    await group.locator('button[title="Start compose project pytechie-e2e"]').click()
    await row.locator('button[title="Stop container"]').waitFor({ timeout: 60000 })
    await row.locator('button[title="Show log"]').click()
    await page.locator('.docker-log', { hasText: 'Ready to accept connections' }).waitFor({ timeout: 10000 })
    await row.click({ button: 'right' })
    await page.locator('.menu-item', { hasText: 'Inspect' }).click()
    await page.locator('.docker-log', { hasText: '"com.docker.compose.project": "pytechie-e2e"' }).waitFor({ timeout: 10000 })
    await shot('33-services-docker.png')
    await page.locator('button[title="Close log"]').click()
    await page.locator('.docker-image', { hasText: 'redis:8-alpine' }).waitFor({ timeout: 5000 })
    await page.locator('.docker-toggle', { hasText: 'Networks' }).click()
    await page.locator('.docker-network', { hasText: 'pytechie-e2e_default' }).waitFor({ timeout: 15000 })
    await page.locator('.docker-toggle', { hasText: 'Networks' }).click()
    await page.locator('.docker-toggle', { hasText: 'Volumes' }).click()
    await page.locator('.docker-volume').first().waitFor({ timeout: 15000 })
    await page.locator('.docker-toggle', { hasText: 'Volumes' }).click()
    // a running container cannot be deleted; stop it, then delete with confirmation
    await row.locator('button[title="Stop container"]').click()
    await row.locator('button[title="Start container"]').waitFor({ timeout: 60000 })
    await row.click({ button: 'right' })
    await page.locator('.menu-item', { hasText: 'Delete Container…' }).click()
    await page.locator('.dialog .btn.primary', { hasText: 'Delete' }).click()
    await row.waitFor({ state: 'detached', timeout: 30000 })
  })

await step('Python Packages: custom repository, version picker and install options', async () => {
  const server = spawn('python3', ['-m', 'http.server', String(INDEX_PORT), '--bind', '127.0.0.1', '--directory', indexDir], { stdio: 'ignore' })
  try {
    await page.waitForTimeout(800)
    await openTool(page, 'Python Packages')
    await page.locator('button[title="Package Index…"]').click()
    await page.locator('.dialog input').first().fill(`http://127.0.0.1:${INDEX_PORT}/simple`)
    await page.locator('.dialog .btn.primary').click()
    const search = page.locator('input[placeholder="Search installed and PyPI packages"]')
    await search.fill('pytechie-e2e-demo')
    await page.locator('.list-row', { hasText: 'Look up in' }).click()
    await page.locator('select[title="Version"] option[value="1.0.0"]').waitFor({ state: 'attached', timeout: 30000 })
    await page.locator('select[title="Version"]').selectOption('1.0.0')
    await page.locator('input[title="Extra pip install options"]').fill('--no-deps')
    await page.locator('.btn.primary', { hasText: /^Install$/ }).click()
    await page.locator('.badge.ok', { hasText: 'installed 1.0.0' }).waitFor({ timeout: 60000 })
    await page.locator('pre.output', { hasText: `--index-url http://127.0.0.1:${INDEX_PORT}/simple --no-deps` }).waitFor({ timeout: 5000 })
    await until(() => readFileSync(pml, 'utf8').includes(`packageIndex:\n  url: http://127.0.0.1:${INDEX_PORT}/simple`), 'package index saved in the .pml')
    await shot('34-packages-index.png')
    await page.locator('button[title^="Package index:"]').click()
    await page.locator('.dialog input').first().fill('')
    await page.locator('.dialog .btn.primary').click()
    await page.locator('button[title="Package Index…"]').waitFor({ timeout: 5000 })
    await until(() => !readFileSync(pml, 'utf8').includes('packageIndex:'), 'cleared package index removed from the .pml')
    await search.fill('')
  } finally {
    server.kill()
  }
})

await step('Endpoints: routes, generated .http requests run in the HTTP Client, OpenAPI export', async () => {
  await openTool(page, 'Endpoints')
  await page.locator('.list-row', { hasText: '/items/{item_id}' }).waitFor({ timeout: 20000 })
  await page.locator('.list-row', { hasText: 'POST' }).first().waitFor({ timeout: 5000 })
  await shot('19-endpoints.png')
  // a stand-in server answering GET /items/1
  const srvDir = join(tmpdir(), 'pytechie-e2e-http')
  mkdirSync(join(srvDir, 'items'), { recursive: true })
  writeFileSync(join(srvDir, 'items', '1'), '{"id": 1}')
  const server = spawn('python3', ['-m', 'http.server', '18766', '--bind', '127.0.0.1', '--directory', srvDir], { stdio: 'ignore' })
  const baseInput = page.locator('input[title="Base URL for test requests"]')
  const scratch = join(process.env.HOME, 'Library/Application Support/PyTechie/scratches')
  try {
    await baseInput.fill('http://127.0.0.1:18766')
    await baseInput.press('Tab')
    await page.locator('.btn', { hasText: 'HTTP requests' }).click()
    const getRow = page.locator('.http-request', { hasText: '/items/1' }).filter({ hasText: 'GET' })
    await getRow.waitFor({ timeout: 10000 })
    await page.waitForTimeout(500)
    await getRow.locator('button[title="Run request"]').click()
    await page.locator('.http-meta .badge', { hasText: '200' }).waitFor({ timeout: 10000 })
    await shot('37-http-file.png')
    await openTool(page, 'Endpoints')
    await page.locator('.btn', { hasText: 'OpenAPI' }).click()
    await page.locator('.tab .name', { hasText: 'openapi-api.json' }).waitFor({ timeout: 30000 })
    await page.locator('.editor-host .view-line', { hasText: '"openapi"' }).first().waitFor({ timeout: 10000 })
  } finally {
    server.kill()
    await baseInput.fill('http://127.0.0.1:8000').catch(() => {})
    await baseInput.press('Tab').catch(() => {})
    for (const f of ['generated-requests.http', 'openapi-api.json']) rmSync(join(scratch, f), { force: true })
  }
})

await step('Profiler profiles the current file', async () => {
  await page.locator('.tab .name', { hasText: /^main\.py$/ }).click()
  await openTool(page, 'Profiler')
  await page.locator('.btn', { hasText: 'Profile current file' }).click()
  await page.locator('.datagrid td', { hasText: /^area$/ }).first().waitFor({ timeout: 30000 })
  await shot('20-profiler.png')
  // call graph centred on `main`: callers / callees with times
  await page.locator('.datagrid tr', { hasText: /^main/ }).filter({ has: page.locator('td', { hasText: /^main$/ }) }).first().dblclick()
  await page.locator('.callgraph-node.focus', { hasText: 'main' }).waitFor({ timeout: 5000 })
  await page.locator('.callgraph-node', { hasText: 'area' }).first().click()
  await page.locator('.callgraph-node.focus', { hasText: 'area' }).waitFor({ timeout: 5000 })
  // flame graph from the module entry point; clicking a frame zooms into it
  await page.locator('.subtab', { hasText: 'Flame Graph' }).click()
  await page.locator('.flame-bar', { hasText: '<module>' }).first().waitFor({ timeout: 5000 })
  await page.locator('.flame-bar', { hasText: /^main$/ }).first().click()
  await page.locator('.btn', { hasText: 'Reset zoom' }).waitFor({ timeout: 5000 })
  await shot('36-flame-graph.png')
  await page.locator('.btn', { hasText: 'Reset zoom' }).click()
  await page.locator('.subtab', { hasText: 'Statistics' }).click()
})

await step('Run with Coverage: per-file report and covered/missed lines in the editor gutter', async () => {
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('test_calc.py')
  await page.locator('.p-item', { hasText: 'test_calc.py' }).first().click()
  await page.locator('.tab.active .name, .tab .name', { hasText: 'test_calc.py' }).first().waitFor({ timeout: 10000 })
  await action('Run Current File with Coverage')
  await page.locator('.badge', { hasText: '% total' }).waitFor({ timeout: 90000 })
  await page.locator('.coverage-file', { hasText: 'main.py' }).first().click()
  await page.locator('.tab .name', { hasText: /^main\.py$/ }).first().waitFor({ timeout: 5000 })
  await page.locator('.editor-host .cov-hit').first().waitFor({ timeout: 10000 })
  await shot('21-coverage.png')
  await page.locator('button[title="Show coverage in the editor"]').click()
  await page.locator('.editor-host .cov-hit').first().waitFor({ state: 'detached', timeout: 5000 })
  await page.locator('button[title="Show coverage in the editor"]').click()
})

await step('Database: multiple data sources, tree, table editor edit + submit', async () => {
  await openTool(page, 'Database')
  const ds = page.locator('.db-tree .tree-row', { hasText: 'e2e data' })
  await ds.waitFor({ timeout: 10000 })
  await ds.dblclick()
  const people = page.locator('.db-tree .tree-row', { hasText: 'people' })
  await people.waitFor({ timeout: 20000 })
  await people.dblclick()
  await page.locator('.dbgrid-cell', { hasText: 'Alan' }).waitFor({ timeout: 20000 })
  // edit Ada's age through the grid and submit (the table has no primary key: SQLite rowid is the key)
  const row = page.locator('.dbgrid-row', { hasText: 'Ada' })
  await row.locator('.dbgrid-cell.num').first().dblclick()
  await page.keyboard.press('Meta+A')
  await page.keyboard.type('37')
  await page.keyboard.press('Enter')
  await page.locator('.dbgrid-cell.edited').waitFor({ timeout: 5000 })
  await page.locator('.dbtable .btn', { hasText: 'Submit' }).click()
  await page.locator('.dbgrid-row', { hasText: 'Ada' }).locator('.dbgrid-cell', { hasText: '37' }).waitFor({ timeout: 10000 })
  await page.locator('.dbgrid-cell.edited').waitFor({ state: 'detached', timeout: 5000 })
  await shot('22-database-table.png')
})

await step('Database: query console runs SQL with completion context and results grid', async () => {
  await page.locator('.db-tree .tree-row', { hasText: 'e2e data' }).click()
  await page.locator('button[title="Jump to Query Console"]').click()
  const ed = page.locator('.dbconsole .monaco-editor').first()
  await ed.waitFor({ timeout: 10000 })
  await ed.click()
  await page.keyboard.press('Meta+A')
  await page.keyboard.type("SELECT name, age FROM people WHERE age > 30 ORDER BY age;")
  await page.keyboard.press('Meta+Enter')
  await page.locator('.dbconsole .dbgrid-cell', { hasText: 'Alan' }).waitFor({ timeout: 20000 })
  await page.locator('.dbconsole .dbgrid-cell', { hasText: '37' }).waitFor({ timeout: 5000 })
  await page.locator('.dbconsole-foot', { hasText: '2 rows' }).waitFor({ timeout: 5000 })
  await shot('23-database-console.png')
})

await step('Database: data source dialog tests the connection; output log records statements', async () => {
  await page.locator('button[title="Data Source Properties (⌘;)"]').click()
  await page.locator('.dsd-list .list-row', { hasText: 'e2e data' }).waitFor({ timeout: 5000 })
  await page.locator('.dialog .btn', { hasText: 'Test Connection' }).click()
  await page.locator('.dsd-test.ok', { hasText: 'Succeeded' }).waitFor({ timeout: 15000 })
  await shot('24-database-dialog.png')
  await page.locator('.dialog .btn', { hasText: 'Cancel' }).click()
  await openTool(page, 'Database Output')
  await page.locator('.dbout.ok', { hasText: 'rows' }).first().waitFor({ timeout: 5000 })
})

if (process.env.PYTECHIE_E2E_PG)
  await step('Database: PostgreSQL data source installs its driver and browses the server', async () => {
    await openTool(page, 'Database')
    const ds = page.locator('.db-tree .tree-row', { hasText: 'e2e postgres' })
    await ds.dblclick()
    const install = page.locator('.db-error .btn', { hasText: 'Install driver' })
    const schema = page.locator('.db-tree .tree-row', { hasText: 'public' })
    await Promise.race([install.waitFor({ timeout: 30000 }), schema.waitFor({ timeout: 30000 })])
    if (await install.isVisible()) await install.click()
    await schema.waitFor({ timeout: 240000 })
    await page.locator('.db-tree .tree-row .meta', { hasText: 'PostgreSQL' }).waitFor({ timeout: 10000 })
    await shot('25-database-postgres.png')
  })

await step('Git Log: graph, refs, branches panel, filters and details', async () => {
  await openTool(page, 'Git')
  await page.locator('.gitlog-row', { hasText: 'Merge feature/log-graph' }).waitFor({ timeout: 20000 })
  await page.locator('.gitlog-refs .ref-tag', { hasText: 'v1.0' }).waitFor({ timeout: 5000 })
  await page.locator('.gitlog-branches .tree-row', { hasText: 'log-graph' }).waitFor({ timeout: 5000 })
  // two lanes are drawn for the merge
  const merge = page.locator('.gitlog-row', { hasText: 'Merge feature/log-graph' })
  if ((await merge.locator('svg path').count()) < 2) throw new Error('merge row has no branch lanes')
  await merge.click()
  // a merge shows its changes against the first parent: the merged-in feature file
  await page.locator('.gitlog-changes .tree-row', { hasText: 'feature.py' }).waitFor({ timeout: 10000 })
  await page.locator('.gitlog-commit', { hasText: /In \d+ branch/ }).waitFor({ timeout: 10000 })
  await shot('26-git-log.png')
  await page.locator('.gitlog-search input[placeholder="Text or hash"]').fill('feature module')
  // the filter is debounced and runs in git: wait for the non-matching commits to go away
  await page.locator('.gitlog-row', { hasText: 'Merge feature/log-graph' }).waitFor({ state: 'detached', timeout: 10000 })
  await page.locator('.gitlog-row', { hasText: 'Add feature module' }).waitFor({ timeout: 10000 })
  if ((await page.locator('.gitlog-row').count()) !== 1) throw new Error('text filter did not narrow the log')
  await page.locator('.gitlog-search input[placeholder="Text or hash"]').fill('')
  await page.locator('.gitlog-row', { hasText: 'Merge feature/log-graph' }).waitFor({ timeout: 10000 })
})

await step('Git Log: context menu creates a tag on a commit', async () => {
  await page.locator('.gitlog-row', { hasText: 'Add feature module' }).click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'New Tag…' }).click()
  await page.locator('.dialog input').first().fill('e2e-tag')
  await page.locator('.dialog .btn.primary', { hasText: 'Create Tag' }).click()
  await page.locator('.gitlog-row', { hasText: 'Add feature module' }).locator('.ref-tag', { hasText: 'e2e-tag' }).waitFor({ timeout: 10000 })
})

await step('Annotate with Git Blame, file history and compare with branch', async () => {
  await page.locator('.tab .name', { hasText: /^main\.py$/ }).click()
  await action('Annotate with Git Blame')
  await page.locator('.monaco-editor .line-numbers', { hasText: 'PyTechie' }).first().waitFor({ timeout: 15000 })
  await shot('27-annotate.png')
  await action('Annotate with Git Blame')
  await page.locator('.monaco-editor .line-numbers', { hasText: 'PyTechie' }).first().waitFor({ state: 'detached', timeout: 5000 })
  await action('Show History')
  await page.locator('.gitlog-range', { hasText: 'History of main.py' }).waitFor({ timeout: 10000 })
  await page.locator('.gitlog-row', { hasText: 'fixture' }).waitFor({ timeout: 10000 })
  // the unfiltered log also has `fixture`: wait until the path filter has removed unrelated commits
  await page.locator('.gitlog-row', { hasText: 'Add feature module' }).waitFor({ state: 'detached', timeout: 10000 })
  await page.locator('.tab .name', { hasText: /^main\.py$/ }).click()
  await action('Compare with Branch')
  await page.locator('.dialog select').selectOption('feature/log-graph')
  await page.locator('.dialog .btn.primary', { hasText: 'Compare' }).click()
  await page.locator('.diff-head', { hasText: 'feature/log-graph ↔ working copy' }).waitFor({ timeout: 10000 })
})

await step('Project view: Sources Root on PYTHONPATH, scopes, compare files, folder local history', async () => {
  await openTool(page, 'Project')
  const scope = page.locator('.project-scope select')
  await scope.selectOption('project')
  const row = (name) => page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) }).first()
  await row('lib').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Mark Directory as Sources Root' }).click()
  await row('lib').locator('.meta', { hasText: 'sources root' }).waitFor({ timeout: 5000 })
  // the helper module only imports when lib/ is on PYTHONPATH
  await row('use_helper.py').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: "Run 'use_helper.py'" }).filter({ hasNotText: 'Coverage' }).click()
  await out().filter({ hasText: 'helped' }).waitFor({ timeout: 30000 })
  await openTool(page, 'Project')
  await scope.selectOption('tests')
  await row('test_calc.py').waitFor({ timeout: 10000 })
  if (await row('main.py').count()) throw new Error('Tests scope lists non-test files')
  await scope.selectOption('open')
  await row('main.py').waitFor({ timeout: 5000 })
  await scope.selectOption('project')
  await row('main.py').click()
  await row('feature.py').click({ modifiers: ['Meta'] })
  await row('feature.py').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Compare Files' }).click()
  await page.locator('.diff-head', { hasText: 'main.py ↔ feature.py' }).waitFor({ timeout: 10000 })
  await shot('30-project-compare.png')
  await row('pytechie-e2e-project').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Show Local History' }).click()
  await page.locator('.list-row', { hasText: 'main.py' }).first().waitFor({ timeout: 10000 })
  await openTool(page, 'Project')
  await row('lib').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Unmark Directory' }).click()
})

await step('Structure filters, Problems quick fix, TODO patterns and scopes', async () => {
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('lint_me.py')
  await page.locator('.p-item', { hasText: 'lint_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'lint_me.py' }).waitFor({ timeout: 10000 })
  // Structure: hide non-public members, then collapse the class
  await openTool(page, 'Structure')
  const sym = (n) => page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: new RegExp(`^${n}$`) }) })
  await sym('_secret').waitFor({ timeout: 15000 })
  await structurePanel().locator('button[title="View Options"]').click()
  await page.locator('.menu-item', { hasText: 'Show Non-Public' }).click()
  await sym('_secret').waitFor({ state: 'detached', timeout: 5000 })
  await page.locator('button[title="Collapse All"]').click()
  await sym('hello').waitFor({ state: 'detached', timeout: 5000 })
  await page.locator('button[title="Expand All"]').click()
  await structurePanel().locator('button[title="View Options"]').click()
  await page.locator('.menu-item', { hasText: 'Show Non-Public' }).click()
  // Problems: the unused import gets a quick fix from the context menu
  await openTool(page, 'Problems')
  const f401 = page.locator('.problem-row', { hasText: 'F401' }).first()
  await f401.waitFor({ timeout: 20000 })
  await f401.click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Apply Fix for F401' }).click()
  await page.locator('.problem-row', { hasText: 'F401' }).first().waitFor({ state: 'detached', timeout: 15000 })
  await shot('31-problems.png')
  await action('Reload from Disk')
  // TODO: current-file scope, then a custom pattern
  await openTool(page, 'TODO')
  await page.locator('.subtab', { hasText: 'Current File' }).click()
  await page.locator('.todo-row', { hasText: 'e2e todo item' }).waitFor({ timeout: 15000 })
  await page.locator('button[title="Edit TODO Patterns…"]').click()
  await page.locator('.dialog input').first().fill('TODO, FIXME, XXX, HACK, BUG, NOTE')
  await page.locator('.dialog .btn.primary').click()
  await page.locator('.todo-row', { hasText: 'custom marker' }).waitFor({ timeout: 15000 })
  await page.locator('button[title="Edit TODO Patterns…"]').click()
  await page.locator('.dialog input').first().fill('TODO, FIXME, XXX, HACK, BUG')
  await page.locator('.dialog .btn.primary').click()
  await page.locator('.subtab', { hasText: 'Project' }).first().click()
})

await step('Bookmarks: mnemonic, description and list; ⌃digit jumps; Notifications timeline / by type', async () => {
  await page.locator('.tab .name', { hasText: /^main\.py$/ }).first().click()
  await page.locator('.editor-host .view-line', { hasText: 'def area' }).first().click()
  await action('Toggle Bookmark with Mnemonic')
  await page.locator('.dialog select').first().selectOption('3')
  await page.locator('.dialog input').nth(0).fill('area fn')
  await page.locator('.dialog input').nth(1).fill('Math')
  await page.locator('.dialog .btn.primary').click()
  await page.locator('.editor-host .bookmark-glyph.bm-3').waitFor({ timeout: 5000 })
  await openTool(page, 'Bookmarks')
  await page.locator('.bookmark-group', { hasText: 'Math' }).waitFor({ timeout: 5000 })
  const row = page.locator('.bookmark-row', { hasText: 'area fn' })
  await row.waitFor({ timeout: 5000 })
  await until(() => readFileSync(pml, 'utf8').includes('mnemonic: "3"') || readFileSync(pml, 'utf8').includes("mnemonic: '3'"), 'bookmark saved in the .pml')
  // jump back to it from another line
  await page.locator('.editor-host .view-line', { hasText: 'import math' }).first().click()
  await page.keyboard.press('Control+3')
  await page.locator('.statusbar', { hasText: '5:1' }).waitFor({ timeout: 5000 })
  await shot('38-bookmarks.png')
  await row.click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Delete Bookmark' }).click()
  await row.waitFor({ state: 'detached', timeout: 5000 })
  // notifications grouped on a timeline, or by type with a type filter
  await openTool(page, 'Notifications')
  await page.locator('.notice-group', { hasText: 'Today' }).waitFor({ timeout: 5000 })
  await page.locator('.subtab', { hasText: 'By Type' }).click()
  await page.locator('.notice-group', { hasText: 'Completed' }).waitFor({ timeout: 5000 })
  await page.locator('button.notice-filter-success').click()
  await page.locator('.notice-group', { hasText: 'Completed' }).waitFor({ state: 'detached', timeout: 5000 })
  await page.locator('button.notice-filter-success').click()
  await page.locator('.subtab', { hasText: 'Timeline' }).click()
})

await step('Time Tracking tasks (active task in the status bar) and the Pull Requests tool window', async () => {
  await openTool(page, 'Time Tracking')
  const input = page.locator('input[placeholder^="New task"]')
  await input.fill('e2e task one')
  await input.press('Enter')
  await page.locator('.tt-task.active', { hasText: 'e2e task one' }).waitFor({ timeout: 5000 })
  await input.fill('e2e task two')
  await page.locator('.btn', { hasText: 'Add Task' }).click()
  await page.locator('.tt-task.active', { hasText: 'e2e task two' }).waitFor({ timeout: 5000 })
  await page.locator('.statusbar', { hasText: 'e2e task two' }).waitFor({ timeout: 5000 })
  await page.locator('.tt-task', { hasText: 'e2e task one' }).click()
  await page.locator('.tt-task.active', { hasText: 'e2e task one' }).waitFor({ timeout: 5000 })
  await page.locator('.tt-task', { hasText: 'e2e task one' }).locator('button[title="Close task"]').click()
  await page.locator('.tt-task', { hasText: 'e2e task one' }).waitFor({ state: 'detached', timeout: 5000 })
  await shot('39-time-tracking.png')
  // the tasks live in the real profile: remove them
  await page.locator('label', { hasText: 'Show closed tasks' }).locator('input').check()
  for (const n of ['e2e task one', 'e2e task two']) {
    await page.locator('.tt-task', { hasText: n }).locator('button[title="Delete task"]').click()
    await page.locator('.tt-task', { hasText: n }).waitFor({ state: 'detached', timeout: 5000 })
  }
  await openTool(page, 'Pull Requests')
  await page.locator('.panel-head', { hasText: 'Pull Requests' }).waitFor({ timeout: 5000 })
})

await step('Close project shows Welcome screen and New Project wizard', async () => {
  await page.locator('.toolbar .tb-widget').first().click()
  await page.locator('.menu-item', { hasText: 'Close Project' }).click()
  await page.locator('.welcome').waitFor({ timeout: 10000 })
  await page.locator('.proj-row', { hasText: 'pytechie-e2e-project' }).first().waitFor({ timeout: 5000 })
  await shot('15-welcome.png')
  await page.locator('.btn.primary', { hasText: 'New Project' }).first().click()
  await page.locator('.tpl-grid .tpl', { hasText: 'Deep Learning (PyTorch)' }).waitFor({ timeout: 5000 })
  await shot('16-new-project.png')
  await page.keyboard.press('Escape')
})

await app.close()

await step('Quitting saves unsaved edits (⌘Q path)', async () => {
  const app2 = await electron.launch(
    packaged ? { executablePath: packaged, args: [project] } : { executablePath: electronPath, args: [join(root, 'out/main/index.js'), project] }
  )
  const p2 = await app2.firstWindow()
  await p2.locator('.tab .name', { hasText: 'main.py' }).first().click({ timeout: 30000 })
  await p2.locator('.editor-host .monaco-editor').first().click()
  await p2.keyboard.press('Meta+ArrowUp')
  await p2.keyboard.type('# saved-on-quit\n')
  await p2.locator('.tab', { hasText: 'main.py' }).locator('.dirty-dot').waitFor({ timeout: 5000 })
  await Promise.race([app2.close(), new Promise((_, rej) => setTimeout(() => rej(new Error('app did not quit within 20s')), 20000))])
  if (!readFileSync(join(project, 'main.py'), 'utf8').includes('# saved-on-quit')) throw new Error('unsaved edit lost on quit')
})

// Own launch: after a blocked navigation Playwright keeps waiting for it to finish, which would stall
// later actions in a shared session. Read-only checks (url, count, isVisible) do not wait.
await step('A file:// navigation cannot replace the app page', async () => {
  const app3 = await electron.launch(
    packaged ? { executablePath: packaged, args: [project] } : { executablePath: electronPath, args: [join(root, 'out/main/index.js'), project] }
  )
  try {
    const p3 = await app3.firstWindow()
    await p3.locator('.toolbar').waitFor({ timeout: 30000 })
    const before = p3.url()
    await p3.evaluate(() => { location.href = 'file:///etc/hosts' })
    await p3.waitForTimeout(1500)
    if (p3.url() !== before) throw new Error(`navigated to ${p3.url()}`)
    if (!(await p3.locator('.toolbar').isVisible())) throw new Error('app UI was replaced')
  } finally {
    await app3.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy())).catch(() => {})
    await app3.close().catch(() => {})
  }
})

if (dockerOk) stopCompose()
const failed = results.filter((r) => r[0] === 'FAIL')
console.log(`\n${results.length - failed.length}/${results.length} steps passed`)
if (errors.length) console.log(`renderer errors (${errors.length}):\n  ` + [...new Set(errors)].slice(0, 15).join('\n  '))
process.exit(failed.length ? 1 : 0)
