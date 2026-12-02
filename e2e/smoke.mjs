// End-to-end smoke test: launches the built PyTechie app on a fixture project and drives real features.
// Usage: npm run test:e2e   (screenshots → e2e/screenshots/)
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
/**
 * PYTECHIE_E2E_GH=1: a private sandbox repo `<login>/pytechie-e2e-pr` (created once) becomes the fixture's
 * `origin`, and a PR branch with one new file is made through the GitHub API (the fixture's working tree
 * is not touched). Without it, the fixture has no remote.
 */
function setupGitHub() {
  const git = (...a) => execFileSync('git', a, { cwd: project, stdio: 'pipe' }).toString().trim()
  try { git('remote', 'remove', 'origin') } catch { /* none */ }
  if (process.env.PYTECHIE_E2E_GH !== '1') return null
  const ghc = (...a) => execFileSync('gh', a, { stdio: 'pipe', timeout: 60000 }).toString().trim()
  const login = ghc('api', 'user', '-q', '.login')
  const repo = `${login}/pytechie-e2e-pr`
  try {
    ghc('repo', 'view', repo, '--json', 'name')
  } catch {
    ghc('repo', 'create', repo, '--private', '--add-readme', '--description', 'PyTechie e2e sandbox for pull request tests (safe to delete)')
  }
  git('remote', 'add', 'origin', `https://github.com/${repo}.git`)
  // pull requests left open by an earlier, failed run
  for (const n of JSON.parse(ghc('pr', 'list', '-R', repo, '--state', 'open', '--json', 'number')).map((p) => p.number))
    ghc('pr', 'close', String(n), '-R', repo, '--delete-branch')
  const base = ghc('api', `repos/${repo}`, '-q', '.default_branch')
  const sha = ghc('api', `repos/${repo}/git/ref/heads/${base}`, '-q', '.object.sha')
  const branch = `e2e-pr-${Date.now()}`
  ghc('api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${sha}`)
  const content = Buffer.from('# E2E notes\nline two of the notes\nline three\n').toString('base64')
  ghc('api', '-X', 'PUT', `repos/${repo}/contents/notes/${branch}.md`, '-f', 'message=Add e2e notes', '-f', `content=${content}`, '-f', `branch=${branch}`)
  return { repo, base, branch }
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
    'pkg/sub/deep/mod.py': 'VALUE = 1\n',
    'stubbed.py': 'def shout(s):\n    return s.upper()\n',
    'stubbed.pyi': 'def shout(s: str) -> str: ...\n',
    '.env': '# loaded by the env-check run configuration\nNAME=dotenv\nGREETING="hello from ${NAME}"\n',
    'show_env.py': 'import os\n\nprint("GREETING=" + os.environ.get("GREETING", "missing"))\n',
    'diagram.md': '# Diagram\n\n```mermaid\ngraph TD\n  A[Start] --> B[Done]\n```\n',
    'typed.py': 'def double(x: int) -> int:\n    return x * 2\n\n\nprint(double("two"))\n',
    'refactor_me.py': 'def scale(value, factor=2):\n    return value * factor\n\n\ndef report(items):\n    total = 0\n    for i in items:\n        total += scale(i)\n    label = "total"\n    print(label, total)\n',
    'refactor_use.py': 'from refactor_me import scale\n\nprint(scale(3), scale(4, factor=5))\n',
    'templates_me.py': 'items = [3, 1, 2]\n',
    'complete_me.py': 'class Base:\n    def run(self, n: int) -> int:\n        return n\n\n\nclass Child(Base):\n    total_value = 1\n\n\nitems = [1, 2]\n',
    'mv_src.py': 'def greet(name):\n    return "hi " + name\n\n\nprint(greet("x"))\n',
    'mv_use.py': 'from mv_src import greet\n\nprint(greet("y"))\n',
    'inline_me.py': 'def twice(n):\n    return n * 2\n\n\ndef total(xs):\n    return sum(twice(x) for x in xs) + twice(10)\n\n\nprint(total([1, 2]))\n',
    'debug_table.py': 'import json\n\nrows = [[1, "a"], [2, "b"], [3, "c"]]\ntext = json.dumps(rows)\nprint(text)\n',
    'console_run.py': 'answer = 6 * 7\nprint("ran", __name__)\n',
    'convert_me.py': 'from os import sep\n\nVALUE = sep\n',
    'reqs/requirements-dev.txt': '-r ../base.txt\ncoverage>=7.0\ndebugpy  # debugger\nnot-a-real-package==0.1\n',
    'generate_me.py': 'from abc import ABC, abstractmethod\n\n\nclass Base(ABC):\n    @abstractmethod\n    def area(self) -> float:\n        ...\n\n    def describe(self, prefix: str = "shape") -> str:\n        return prefix\n\n\nclass Box(Base):\n    side: float = 1.0\n',
    'intent_me.py': 'import os.path\n\n\ndef check(x, y):\n    if x > 0 and y:\n        return "ok %s" % x\n    return \'no\'\n\n\nprint(os.path.join("a", "b"), check(1, 2))\n',
    'shapes.py': 'class Shape:\n    def area(self):\n        return 0\n\n    def describe(self):\n        return "shape"\n\n\nclass Square(Shape):\n    def area(self):\n        return 4\n',
    'deps.py': 'def work():\n    seen = []\n    total = 0\n    for i in range(3):\n        total += i\n        if i == 1:\n            seen.append(i)\n    return total, seen\n\n\nprint(f"result={work()}")\n',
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
    runConfigs: [{ id: 'envcfg', name: 'env-check', type: 'script', target: 'show_env.py', args: '', env: {}, cwd: '', envFile: '.env' }, { id: 'pp', name: 'pythonpath-check', type: 'script', target: 'show_path.py', args: '', env: { PYTHONPATH: '/extra-dir' }, cwd: '', beforeLaunch: [{ kind: 'shell', command: 'echo prepared > prepared.txt' }] }],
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
    execFileSync(py, ['-c', 'import fastapi, jupyter_server, ipykernel'], { stdio: 'ignore' })
  } catch {
    execFileSync(py, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'fastapi', 'jupyter_server', 'ipykernel'], { stdio: 'inherit' })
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
    // the locator Playwright was waiting for
    const waiting = e.message.split('\n').find((l) => /waiting for/.test(l))
    if (waiting) console.log(`      ${waiting.trim()}`)
    await globalThis.__page?.screenshot({ path: join(shots, `FAIL-${results.length}.png`) }).catch(() => {})
    // a dialog left open by a failed step must not block every later step
    for (let i = 0; i < 2; i++) await globalThis.__page?.keyboard.press('Escape').catch(() => {})
  }
}

fixture()
const dockerOk = startCompose()
const github = setupGitHub()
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
  try {
    // the first answer can come late (code insight starts with the window): ask again while waiting
    const row = page.locator('.suggest-widget .monaco-list-row', { hasText: 'sqrt' }).first()
    for (let i = 0; !(await row.isVisible()); i++) {
      if (i >= 60) throw new Error('no sqrt suggestion')
      await page.waitForTimeout(500)
      if (i % 8 === 7) {
        await page.keyboard.press('Escape')
        await page.keyboard.press('Control+Space')
      }
    }
    await shot('02-completion.png')
    await page.keyboard.press('Escape')
  } finally {
    // restore the buffer from disk (undoable) instead of counting Backspaces, which broke main.py under load
    await action('Reload from Disk')
    await page.locator('.tab', { hasText: 'main.py' }).locator('.dirty-dot').waitFor({ state: 'detached', timeout: 5000 })
  }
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

await step('Debugger: dependent breakpoint, Mark Object (label in expressions), Jump to Cursor', async () => {
  const goLine = async (n) => {
    await page.locator('.editor-host .monaco-editor').first().click()
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(String(n))
    await page.keyboard.press('Enter')
  }
  const varRow = (name) => page.locator('.tree-row', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) }).first()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('deps.py')
  await page.locator('.p-item', { hasText: 'deps.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'deps.py' }).waitFor({ timeout: 10000 })
  await goLine(7)
  await action('Toggle Line Breakpoint')
  await goLine(5)
  await action('Edit Breakpoint at Caret')
  await page.locator('.dialog select').first().selectOption({ label: 'deps.py:7' })
  await page.locator('.dialog .btn.primary', { hasText: 'Add Breakpoint' }).click()
  await page.locator('.bp-glyph.dep').waitFor({ timeout: 5000 })
  await page.keyboard.press('Control+d')
  // line 5 runs twice before the master (line 7) is hit, so the first pause is at the master, i = 1
  await varRow('i').filter({ hasText: /\b1$/ }).waitFor({ timeout: 60000 })
  await action('Resume Program')
  // the dependent breakpoint is live now: next pause at line 5 with i = 2
  await varRow('i').filter({ hasText: /\b2$/ }).waitFor({ timeout: 20000 })
  await varRow('seen').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Mark Object' }).click()
  await page.locator('.dialog input').first().fill('acc')
  await page.locator('.dialog .btn.primary').click()
  await varRow('seen').locator('.var-mark', { hasText: 'acc' }).waitFor({ timeout: 10000 })
  await shot('43-debug-mark-dependent.png')
  await page.locator('.subtab', { hasText: 'Console' }).click()
  const ev = page.locator('input[placeholder^="Evaluate expression"]')
  await ev.fill('len(acc_DebugLabel) + 100')
  await ev.press('Enter')
  await page.locator('.output', { hasText: '101' }).first().waitFor({ timeout: 10000 })
  // jump to the return: `total += i` for i = 2 never runs, so the result keeps total = 1
  await goLine(8)
  await action('Jump to Cursor')
  await page.waitForTimeout(800)
  await action('Resume Program')
  await page.locator('.output', { hasText: 'result=(1, [1])' }).first().waitFor({ timeout: 20000 })
  await page.locator('.subtab', { hasText: 'Breakpoints' }).click()
  await page.locator('.btn', { hasText: 'Remove All' }).click()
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

await step('Notebook on a Jupyter server: connect with a token, run all cells remotely, variables, disconnect', async () => {
  const srv = spawn(join(project, '.venv/bin/python'), ['-m', 'jupyter', 'server', '--no-browser', '--ServerApp.ip=127.0.0.1', '--ServerApp.port=18888', '--ServerApp.token=e2e-token', `--ServerApp.root_dir=${project}`], { cwd: project, stdio: 'ignore' })
  try {
    for (let i = 0; ; i++) {
      const ok = await fetch('http://127.0.0.1:18888/api/status?token=e2e-token').then((r) => r.ok).catch(() => false)
      if (ok) break
      if (i > 60) throw new Error('jupyter server did not start')
      await page.waitForTimeout(500)
    }
    await page.locator('.tab .name', { hasText: 'analysis.ipynb' }).click()
    await page.locator('.nb-kernel').click()
    await page.locator('.menu-item', { hasText: 'Connect to Jupyter Server' }).click()
    await page.locator('.dialog input').first().fill('http://127.0.0.1:18888/lab?token=e2e-token')
    await page.locator('.dialog .btn.primary', { hasText: 'Connect' }).click()
    await page.locator('.nb-kernel', { hasText: 'Jupyter: http://127.0.0.1:18888' }).waitFor({ timeout: 60000 })
    await page.locator('.nb-kernel', { hasText: 'Idle' }).waitFor({ timeout: 60000 })
    await page.locator('.nb-toolbar button[title="Clear all outputs"]').click()
    await page.locator('.cell .outputs', { hasText: 'rows 3' }).waitFor({ state: 'detached', timeout: 5000 })
    await page.locator('.nb-toolbar button[title="Run all"]').click()
    await page.locator('.cell .outputs', { hasText: 'rows 3' }).waitFor({ timeout: 60000 })
    await page.locator('.cell .outputs table').first().waitFor({ timeout: 10000 })
    await shot('46-notebook-jupyter-server.png')
    // the Variables view lists the remote kernel's DataFrame
    await page.locator('.nb-toolbar button[title="Variables"]').click()
    await page.locator('.var-table td', { hasText: /^df$/ }).first().waitFor({ timeout: 20000 })
    await page.locator('.nb-kernel').click()
    await page.locator('.menu-item', { hasText: 'Disconnect from' }).click()
    await page.locator('.nb-kernel', { hasText: 'Jupyter:' }).waitFor({ state: 'detached', timeout: 30000 })
    // the server's kernel was shut down
    const kernels = await fetch('http://127.0.0.1:18888/api/kernels?token=e2e-token').then((r) => r.json())
    if (kernels.length) throw new Error(`remote kernel still running: ${JSON.stringify(kernels)}`)
  } finally {
    srv.kill()
  }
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
  // the filter applies after typing: poll instead of counting the unfiltered list
  for (let i = 0; (await page.locator('.console-history-item').count()) !== 1; i++) {
    if (i > 25) throw new Error(`history search did not narrow the list (${await page.locator('.console-history-item').count()} items)`)
    await page.waitForTimeout(200)
  }
  await page.locator('.dialog .btn.primary', { hasText: 'Execute' }).click()
  await page.locator('.console-history').waitFor({ state: 'detached', timeout: 5000 })
})

await step('Python Console: attach the debugger, pause in project code, detach keeps the console', async () => {
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('debug_me.py')
  await page.locator('.p-item', { hasText: 'debug_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'debug_me.py' }).waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  await page.keyboard.press('Meta+l')
  await page.locator('.dialog input').fill('2')
  await page.keyboard.press('Enter')
  await action('Toggle Line Breakpoint')
  await openTool(page, 'Python Console')
  await page.locator('button[title="Attach Debugger"]').click()
  // attaching opens the Debug window with a "Python Console" session; then go back to the console
  await page.locator('.stripe button[title="Debug"].active').waitFor({ timeout: 30000 })
  await openTool(page, 'Python Console')
  await page.locator('button[title^="Debugger attached"]').waitFor({ timeout: 30000 })
  await page.locator('.island .monaco-editor').last().click()
  await page.keyboard.type('from debug_me import double')
  await page.keyboard.press('Enter')
  await page.keyboard.type('double(21)')
  await page.keyboard.press('Enter')
  // the debugger pauses inside double()
  const varRow = (name) => page.locator('.tree-row', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) }).first()
  await varRow('x').filter({ hasText: '21' }).waitFor({ timeout: 30000 })
  await shot('44-console-debug.png')
  await action('Resume Program')
  await openTool(page, 'Python Console')
  await page.locator('.console-entry', { hasText: '42' }).last().waitFor({ timeout: 15000 })
  // detaching ends the debug session, not the console
  await openTool(page, 'Debug')
  await page.locator('.panel-head button[title="Stop"]').click()
  await openTool(page, 'Python Console')
  await page.locator('button[title="Attach Debugger"]').waitFor({ timeout: 10000 })
  await page.locator('.island .monaco-editor').last().click()
  await page.keyboard.type('print("console-still-alive")')
  await page.keyboard.press('Enter')
  await page.locator('.console-entry', { hasText: 'console-still-alive' }).last().waitFor({ timeout: 15000 })
  await page.locator('.tab .name', { hasText: 'debug_me.py' }).click()
  await page.locator('.editor-host .monaco-editor').first().click()
  await page.keyboard.press('Meta+l')
  await page.locator('.dialog input').fill('2')
  await page.keyboard.press('Enter')
  await action('Toggle Line Breakpoint')
  await page.locator('.bp-glyph').first().waitFor({ state: 'detached', timeout: 5000 })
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

// ---- additional IDE tool windows ----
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

await step('Git Log: Update a branch from its upstream ends the status-bar progress', async () => {
  const bare = join(tmpdir(), 'pytechie-e2e-upstream.git')
  const work = join(tmpdir(), 'pytechie-e2e-upstream-work')
  const G = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=PyTechie', '-c', 'user.email=e2e@example.invalid', ...a], { cwd, stdio: 'pipe' }).toString()
  const before = G(project, 'rev-parse', 'feature/log-graph').trim()
  for (const d of [bare, work]) rmSync(d, { recursive: true, force: true })
  try {
    G(tmpdir(), 'init', '-q', '--bare', bare)
    G(project, 'remote', 'add', 'e2e-up', bare)
    G(project, 'push', '-q', 'e2e-up', 'feature/log-graph')
    G(project, 'branch', '-q', '--set-upstream-to=e2e-up/feature/log-graph', 'feature/log-graph')
    // the remote gets a newer commit, so Update has something to bring in
    G(tmpdir(), 'clone', '-q', '-b', 'feature/log-graph', bare, work)
    writeFileSync(join(work, 'upstream.txt'), 'from the remote\n')
    G(work, 'add', 'upstream.txt')
    G(work, 'commit', '-qm', 'Upstream change')
    G(work, 'push', '-q', 'origin', 'feature/log-graph')
    const row = page.locator('.gitlog-branches .tree-row', { hasText: 'log-graph' }).first()
    await row.waitFor({ timeout: 10000 })
    await row.click()
    await page.locator('.gitlog-branches button[title="Update Selected"]').click()
    await page.locator('.toast', { hasText: /Updated feature\/log-graph|Fetched e2e-up/ }).first().waitFor({ timeout: 30000 })
    // the busy indicator and the last progress line go away once the update is done
    await page.locator('.statusbar .progress-line').waitFor({ state: 'detached', timeout: 5000 })
    if (/From |pytechie-e2e-upstream/.test(await page.locator('.statusbar').innerText())) throw new Error('a git progress line stayed in the status bar')
  } finally {
    try { G(project, 'branch', '-q', '--unset-upstream', 'feature/log-graph') } catch { /* not set */ }
    try { G(project, 'remote', 'remove', 'e2e-up') } catch { /* not added */ }
    G(project, 'branch', '-f', 'feature/log-graph', before)
    for (const d of [bare, work]) rmSync(d, { recursive: true, force: true })
  }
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
  await page.locator('.menu-item', { hasText: "Run 'use_helper.py'" }).filter({ hasNotText: /Coverage|Console/ }).click()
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

await step('Project view: compact middle packages and file nesting', async () => {
  await openTool(page, 'Project')
  await page.locator('.project-scope select').selectOption('project')
  const name = (n) => page.locator('.tree-row .name', { hasText: new RegExp(`^${n.replace(/[./]/g, '\\$&')}$`) })
  await name('pkg/sub/deep').waitFor({ timeout: 10000 })
  const nestToggle = page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: /^stubbed\.py$/ }) }).locator('.nest-toggle')
  await nestToggle.waitFor({ timeout: 5000 })
  // the expansion is kept per project: an earlier run may have left the group open
  if (await name('stubbed.pyi').count()) await nestToggle.click()
  await name('stubbed.pyi').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {
    throw new Error('the nested .pyi is listed at the top level')
  })
  await nestToggle.click()
  await name('stubbed.pyi').waitFor({ timeout: 5000 })
  await shot('42-project-compact-nesting.png')
  await nestToggle.click() // leave the group collapsed for the next run
  await name('stubbed.pyi').waitFor({ state: 'detached', timeout: 5000 })
  const options = page.locator('.island').filter({ has: page.locator('.project-scope') }).locator('button[title="Options"]')
  await options.click()
  await page.locator('.menu-item', { hasText: 'Compact Middle Packages' }).click()
  await name('pkg').waitFor({ timeout: 5000 })
  await options.click()
  await page.locator('.menu-item', { hasText: 'Compact Middle Packages' }).click()
  await name('pkg/sub/deep').waitFor({ timeout: 5000 })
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

await step('Structure: show inherited members of base classes', async () => {
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('shapes.py')
  await page.locator('.p-item', { hasText: 'shapes.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'shapes.py' }).waitFor({ timeout: 10000 })
  await openTool(page, 'Structure')
  await structurePanel().locator('button[title="View Options"]').click()
  await page.locator('.menu-item', { hasText: 'Show Inherited' }).click()
  await page.locator('.inherited-member', { hasText: 'describe' }).waitFor({ timeout: 20000 })
  // area is overridden by Square, so it is not listed as inherited
  if (await page.locator('.inherited-member', { hasText: /^area/ }).count()) throw new Error('overridden member listed as inherited')
  await shot('45-structure-inherited.png')
  await structurePanel().locator('button[title="View Options"]').click()
  await page.locator('.menu-item', { hasText: 'Show Inherited' }).click()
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

if (github)
  await step('Pull Requests (GitHub sandbox): create, comment, line comment, review, approve refused, squash merge', async () => {
    await openTool(page, 'Pull Requests')
    await page.locator('.btn', { hasText: /^New$/ }).click()
    await page.locator('input[placeholder="Head branch (pushed to GitHub)"]').fill(github.branch)
    await page.locator('input[placeholder="Base branch"]').fill(github.base)
    await page.locator('input[placeholder="Title"]').fill(`E2E review ${github.branch}`)
    await page.locator('textarea[placeholder="Description (Markdown)"]').fill('Created by the **PyTechie** e2e suite.')
    await page.locator('.btn', { hasText: 'Create Pull Request' }).click()
    await page.locator('.pr-title', { hasText: `E2E review ${github.branch}` }).waitFor({ timeout: 60000 })
    const number = Number((await page.locator('.pr-head .mono', { hasText: '#' }).first().textContent()).replace('#', ''))
    // conversation comment
    await page.locator('textarea[placeholder^="Leave a comment"]').fill('e2e conversation comment')
    await page.locator('.pr-box .btn', { hasText: /^Comment$/ }).click()
    await page.locator('.pr-comment', { hasText: 'e2e conversation comment' }).waitFor({ timeout: 60000 })
    // a comment on line 2 of the changed file
    await page.locator('.subtab', { hasText: /^Files \(\d+\)$/ }).click()
    await page.locator('.pr-line.add', { hasText: 'line two of the notes' }).click()
    await page.locator('.pr-inline-form textarea').fill('e2e line comment')
    await page.locator('.pr-inline-form .btn', { hasText: 'Add Comment' }).click()
    await page.locator('.pr-review-comment', { hasText: 'e2e line comment' }).waitFor({ timeout: 60000 })
    await shot('40-pr-files.png')
    // reviews: a comment review works; GitHub refuses approving your own pull request
    await page.locator('.subtab', { hasText: /^Overview$/ }).click()
    await page.locator('textarea[placeholder^="Leave a comment"]').fill('e2e review note')
    await page.locator('.pr-box .btn', { hasText: /^Review$/ }).click()
    await page.locator('.pr-review', { hasText: 'e2e review note' }).waitFor({ timeout: 60000 })
    await page.locator('.pr-box .btn', { hasText: /^Approve$/ }).click()
    await page.locator('.pr-error', { hasText: /own pull request/i }).waitFor({ timeout: 60000 })
    await shot('41-pr-overview.png')
    // squash merge and delete the branch
    await page.locator('select[title="Merge method"]').selectOption('squash')
    await page.locator('.pr-box .btn', { hasText: /^Merge$/ }).click()
    await page.locator('.pr-state', { hasText: 'MERGED' }).waitFor({ timeout: 90000 })
    const merged = JSON.parse(execFileSync('gh', ['pr', 'view', String(number), '-R', github.repo, '--json', 'state,comments,reviews'], { stdio: 'pipe' }).toString())
    if (merged.state !== 'MERGED' || !merged.comments.some((c) => c.body === 'e2e conversation comment') || !merged.reviews.some((r) => r.body === 'e2e review note')) throw new Error(`GitHub state differs: ${JSON.stringify(merged).slice(0, 300)}`)
    await page.locator('.btn', { hasText: '← Back' }).click()
  })

await step('Run configuration env file (.env) and Mermaid diagrams in Markdown preview', async () => {
  await page.locator('.run-widget .tb-widget').click()
  await page.locator('.menu-item', { hasText: 'env-check' }).click()
  await page.keyboard.press('Control+r')
  await out().filter({ hasText: 'GREETING=hello from dotenv' }).waitFor({ timeout: 30000 })
  await page.locator('.run-widget .tb-widget').click()
  await page.locator('.menu-item', { hasText: 'Current File' }).click()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('diagram.md')
  await page.locator('.p-item', { hasText: 'diagram.md' }).first().click()
  await page.locator('.tab .name', { hasText: 'diagram.md' }).first().waitFor({ timeout: 10000 })
  // Markdown files open rendered (the default viewer), Mermaid included
  await page.locator('.md-doc h1', { hasText: 'Diagram' }).waitFor({ timeout: 15000 })
  await page.locator('.md-doc .mermaid-diagram svg').first().waitFor({ timeout: 30000 })
  await shot('50a-markdown-viewer.png')
  // Edit opens the source; the side preview renders it live
  await page.locator('.diff-head .btn', { hasText: /^Edit$/ }).click()
  await page.locator('.editor-host .monaco-editor .view-lines', { hasText: 'mermaid' }).first().waitFor({ timeout: 10000 })
  await openTool(page, 'Markdown Preview')
  await page.locator('.mermaid-diagram svg').first().waitFor({ timeout: 30000 })
  await page.locator('.mermaid-diagram', { hasText: 'Start' }).first().waitFor({ timeout: 5000 })
  await shot('50-mermaid.png')
})

if (execFileSync('zsh', ['-lc', 'command -v poetry || true']).toString().trim())
  await step('Environments: a Poetry environment created from the dialog becomes the project interpreter', async () => {
    const proj = join(tmpdir(), 'pytechie-e2e-poetry')
    rmSync(proj, { recursive: true, force: true })
    mkdirSync(proj, { recursive: true })
    writeFileSync(join(proj, 'pyproject.toml'), '[project]\nname = "e2e-poetry"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = []\n\n[tool.poetry]\npackage-mode = false\n')
    writeFileSync(join(proj, 'hello.py'), 'print("hi")\n')
    const [p2] = await Promise.all([app.waitForEvent('window'), page.evaluate((p) => window.api.invoke('window:new', p), proj)])
    try {
      await p2.locator('.toolbar', { hasText: 'pytechie-e2e-poetry' }).waitFor({ timeout: 30000 })
      await p2.keyboard.press('Meta+Shift+A')
      await p2.locator('.palette input').first().fill('Create Virtual Environment')
      await p2.locator('.p-item', { hasText: 'Create Virtual Environment' }).first().click()
      await p2.locator('.seg button', { hasText: 'Poetry' }).click()
      await p2.locator('.dialog .btn.primary', { hasText: 'Create' }).click()
      await p2.locator('.statusbar', { hasText: 'poetry:' }).waitFor({ timeout: 300000 })
      if (!existsSync(join(proj, '.venv', 'bin', 'python'))) throw new Error('the Poetry environment is not in the project (.venv)')
      await p2.screenshot({ path: join(shots, '51-poetry-env.png') })
    } finally {
      await p2.close().catch(() => {})
      rmSync(proj, { recursive: true, force: true })
    }
  })

const hasTool = (t) => !!execFileSync('zsh', ['-lc', `command -v ${t} || true`]).toString().trim()
/** a second window on a throwaway project; `files` are written first (or `files(proj)` prepares the folder) */
const withProject = async (name, files, fn, cleanup) => {
  const proj = join(tmpdir(), name)
  rmSync(proj, { recursive: true, force: true })
  mkdirSync(proj, { recursive: true })
  if (typeof files === 'function') files(proj)
  else for (const [f, text] of Object.entries(files)) writeFileSync(join(proj, f), text)
  const [p2] = await Promise.all([app.waitForEvent('window'), page.evaluate((p) => window.api.invoke('window:new', p), proj)])
  try {
    await p2.locator('.toolbar', { hasText: name }).waitFor({ timeout: 30000 })
    await fn(p2, proj)
  } finally {
    await p2.close().catch(() => {})
    try { cleanup?.(proj) } catch { /* best effort */ }
    rmSync(proj, { recursive: true, force: true })
  }
}
const act = async (pg, title) => {
  await pg.keyboard.press('Meta+Shift+A')
  await pg.locator('.palette input').first().fill(title)
  await pg.locator('.p-item', { hasText: title }).first().click()
}
const createEnv = async (pg, tool) => {
  await act(pg, 'Create Virtual Environment')
  await pg.locator('.seg button', { hasText: tool }).click()
  await pg.locator('.dialog .btn.primary', { hasText: 'Create' }).click()
  await pg.locator('.statusbar', { hasText: `${tool.toLowerCase()}:` }).waitFor({ timeout: 300000 })
}

if (hasTool('pipenv'))
  await step('Pipenv: environment from the dialog, then Lock and Install from Pipfile', async () => {
    const pipfile = '[[source]]\nurl = "https://pypi.org/simple"\nverify_ssl = true\nname = "pypi"\n\n[packages]\n\n[dev-packages]\n'
    await withProject('pytechie-e2e-pipenv', { Pipfile: pipfile, 'hello.py': 'print("hi")\n' }, async (p2, proj) => {
      await createEnv(p2, 'Pipenv')
      if (!existsSync(join(proj, '.venv', 'bin', 'python'))) throw new Error('the Pipenv environment is not in the project (.venv)')
      await act(p2, 'Pipenv: Lock')
      await p2.locator('.toast', { hasText: 'pipenv lock finished' }).waitFor({ timeout: 300000 })
      if (!existsSync(join(proj, 'Pipfile.lock'))) throw new Error('pipenv lock wrote no Pipfile.lock')
      await act(p2, 'Pipenv: Install from Pipfile')
      await p2.locator('.toast', { hasText: 'pipenv install --dev finished' }).waitFor({ timeout: 300000 })
      await p2.screenshot({ path: join(shots, '59-pipenv.png') })
    }, (proj) => execFileSync('zsh', ['-lc', 'pipenv --rm'], { cwd: proj, stdio: 'ignore' }))
  })

if (hasTool('hatch'))
  await step('Hatch: environment from the dialog, then Run Script', async () => {
    const pyproject = '[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n\n[project]\nname = "pytechie-e2e-hatch"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = []\n\n[tool.hatch.envs.default]\nskip-install = true\n\n[tool.hatch.envs.default.scripts]\ngreet = "python -c \\"print(\'hello from hatch\')\\""\n'
    let envPath = ''
    await withProject('pytechie-e2e-hatch', { 'pyproject.toml': pyproject }, async (p2, proj) => {
      await createEnv(p2, 'Hatch')
      envPath = execFileSync('zsh', ['-lc', 'hatch env find default'], { cwd: proj }).toString().trim()
      await act(p2, 'Hatch: Run Script')
      await p2.locator('.dialog input').fill('greet')
      await p2.locator('.dialog .btn.primary').click()
      await p2.locator('.toast', { hasText: 'hatch run greet finished' }).waitFor({ timeout: 300000 })
      await p2.locator('.output', { hasText: 'hello from hatch' }).first().waitFor({ timeout: 10000 })
    }, (proj) => {
      // Hatch keeps environments in its own folder: remove ours and the folders left empty
      execFileSync('zsh', ['-lc', 'hatch env prune'], { cwd: proj, stdio: 'ignore' })
      if (envPath) for (const d of [dirname(envPath), dirname(dirname(envPath))]) try { rmdirSync(d) } catch { /* not there or not empty */ }
    })
  })

if (hasTool('uv'))
  await step('uv: Lock and Sync Environment in a uv project', async () => {
    const pyproject = '[project]\nname = "pytechie-e2e-uv"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = []\n'
    await withProject('pytechie-e2e-uv', { 'pyproject.toml': pyproject }, async (p2, proj) => {
      await act(p2, 'uv: Lock')
      await p2.locator('.toast', { hasText: 'uv lock finished' }).waitFor({ timeout: 300000 })
      if (!existsSync(join(proj, 'uv.lock'))) throw new Error('uv lock wrote no uv.lock')
      await act(p2, 'uv: Sync Environment')
      await p2.locator('.toast', { hasText: 'uv sync finished' }).waitFor({ timeout: 300000 })
      if (!existsSync(join(proj, '.venv', 'bin', 'python'))) throw new Error('uv sync created no .venv')
    })
  })

await step('Type checking (mypy): per file and in Inspect Code, suppression comment', async () => {
  const setChecker = async (label) => {
    await page.keyboard.press('Meta+,')
    await page.locator('.settings').waitFor({ timeout: 5000 })
    await page.locator('.settings-nav .list-row', { hasText: 'Code Quality' }).click()
    await page.locator('select[title="Type checker"]').selectOption(label)
    await page.keyboard.press('Escape')
  }
  await setChecker('mypy')
  try {
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    await page.locator('.palette input').first().fill('typed.py')
    await page.locator('.p-item', { hasText: 'typed.py' }).first().click()
    await page.locator('.tab .name', { hasText: 'typed.py' }).waitFor({ timeout: 10000 })
    // the first run installs mypy into PyTechie's tools environment
    await action('Type Check Current File')
    await openTool(page, 'Problems')
    await page.locator('.subtab', { hasText: 'Current File' }).first().click()
    const problem = page.locator('.problem-row', { hasText: 'arg-type' })
    await problem.waitFor({ timeout: 180000 })
    await shot('48-typecheck.png')
    // Inspect Code includes the type checker's project results
    await page.locator('.btn', { hasText: 'Inspect Code' }).click()
    await page.locator('.problem-row', { hasText: 'arg-type' }).first().waitFor({ timeout: 120000 })
    await page.locator('.subtab', { hasText: 'Current File' }).first().click()
    await problem.click({ button: 'right' })
    await page.locator('.menu-item', { hasText: '# type: ignore[arg-type]' }).click()
    // the suppression is an async edit: save once it is in the buffer
    await page.locator('.editor-host .view-line', { hasText: 'type: ignore[arg-type]' }).first().waitFor({ timeout: 10000 })
    await page.keyboard.press('Meta+s')
    await problem.waitFor({ state: 'detached', timeout: 60000 })
    if (!readFileSync(join(project, 'typed.py'), 'utf8').includes('# type: ignore[arg-type]')) throw new Error('suppression comment not written')
  } finally {
    await setChecker('off').catch(() => {})
  }
})

await step('Notebooks: export as script / HTML, cell-level diff of a changed notebook', async () => {
  const g = (...a) => execFileSync('git', ['-c', 'user.name=PyTechie', '-c', 'user.email=e2e@example.invalid', ...a], { cwd: project, stdio: 'pipe' }).toString().trim()
  const start = g('rev-parse', 'HEAD')
  const nbJson = (cells) => JSON.stringify({ cells: cells.map(([type, src]) => ({ cell_type: type, metadata: {}, source: src, ...(type === 'code' ? { outputs: [], execution_count: null } : {}) })), metadata: {}, nbformat: 4, nbformat_minor: 5 })
  try {
    // export the open analysis notebook
    await page.locator('.tab .name', { hasText: 'analysis.ipynb' }).click()
    await page.locator('.nb-toolbar button[title="Export…"]').click()
    await page.locator('.menu-item', { hasText: 'Python Script' }).click()
    // the file appears before its content is written: wait for the content
    const written = (f, text) => existsSync(join(project, f)) && readFileSync(join(project, f), 'utf8').includes(text)
    await until(() => written('analysis.py', 'pd.read_csv'), 'analysis.py exported')
    const script = readFileSync(join(project, 'analysis.py'), 'utf8')
    if (!script.includes('# %% [markdown]') || !script.includes('pd.read_csv')) throw new Error(`unexpected script:\n${script}`)
    await page.locator('.nb-toolbar button[title="Export…"]').click()
    await page.locator('.menu-item', { hasText: 'HTML' }).click()
    await until(() => written('analysis.html', '</html>'), 'analysis.html exported')
    if (!readFileSync(join(project, 'analysis.html'), 'utf8').includes('<h1>Sales analysis</h1>')) throw new Error('HTML export lacks the rendered heading')
    // a committed notebook, then one cell changed and one added
    writeFileSync(join(project, 'diffme.ipynb'), nbJson([['markdown', '# Diff me'], ['code', 'x = 1\nprint(x)']]))
    g('add', 'diffme.ipynb')
    g('commit', '-q', '-m', 'add diffme.ipynb', '--', 'diffme.ipynb')
    writeFileSync(join(project, 'diffme.ipynb'), nbJson([['markdown', '# Diff me'], ['code', 'x = 2\nprint(x)'], ['code', 'print("new cell")']]))
    await openTool(page, 'Commit')
    await page.locator('.subtab', { hasText: /^Changes$/ }).click()
    const row = page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: /^diffme\.ipynb$/ }) })
    await row.waitFor({ timeout: 15000 })
    await row.click()
    await page.locator('.nbdiff-modified .nbdiff-line.opadd', { hasText: 'x = 2' }).waitFor({ timeout: 10000 })
    await page.locator('.nbdiff-added .nbdiff-line', { hasText: 'new cell' }).waitFor({ timeout: 5000 })
    if (await page.locator('.nbdiff-same').count()) throw new Error('unchanged cells are shown although hidden')
    await shot('49-notebook-diff.png')
    await page.locator('.nbdiff .btn', { hasText: 'Show JSON' }).click()
    await page.locator('.monaco-diff-editor').first().waitFor({ timeout: 10000 })
  } finally {
    for (const f of ['analysis.py', 'analysis.html']) rmSync(join(project, f), { force: true })
    for (const a of [['checkout', '--', 'diffme.ipynb'], ['reset', '-q', '--keep', start]]) try { g(...a) } catch { /* nothing to undo */ }
    rmSync(join(project, 'diffme.ipynb'), { force: true })
  }
})

await step('VCS: changelists, stash only the checked file, merge conflict resolved in the merge tool', async () => {
  const g = (...a) => execFileSync('git', ['-c', 'user.name=PyTechie', '-c', 'user.email=e2e@example.invalid', ...a], { cwd: project, stdio: 'pipe' }).toString().trim()
  const start = g('rev-parse', 'HEAD')
  const wt = join(tmpdir(), 'pytechie-e2e-theirs')
  // stashes this step left behind in an earlier, failed run (highest index first, so refs stay valid)
  const dropOurStashes = () => {
    for (const ref of g('stash', 'list', '--format=%gd%x1f%gs').split('\n').filter((l) => l.endsWith(': e2e stash')).map((l) => l.split('\x1f')[0]).reverse()) g('stash', 'drop', '-q', ref)
  }
  for (const a of [['merge', '--abort'], ['worktree', 'prune'], ['branch', '-D', 'e2e-theirs']]) try { g(...a) } catch { /* not there */ }
  dropOurStashes()
  try {
    // 1) a changelist: NOTES.md goes into a new "Docs" list
    writeFileSync(join(project, 'NOTES.md'), '# Notes\n\ne2e change\n')
    await openTool(page, 'Commit')
    await page.locator('.subtab', { hasText: /^Changes$/ }).click()
    const notes = page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: /^NOTES\.md$/ }) })
    await notes.waitFor({ timeout: 15000 })
    await notes.click({ button: 'right' })
    await page.locator('.menu-item', { hasText: 'Move to Another Changelist' }).click()
    await page.locator('.dialog select').first().selectOption('')
    await page.locator('.dialog input').first().fill('Docs')
    await page.locator('.dialog .btn.primary', { hasText: 'Move' }).click()
    await page.locator('.changelist-head', { hasText: 'Docs' }).waitFor({ timeout: 5000 })
    // only the right-clicked file moves, not every checked one
    await page.locator('.changelist-head', { hasText: 'Docs' }).locator('.badge', { hasText: /^1$/ }).waitFor({ timeout: 5000 })
    // 2) stash only the checked file (the Docs list), look at it, pop it back
    await page.locator('.changelist-head', { hasText: /^Changes/ }).locator('input[type=checkbox]').uncheck()
    await page.locator('button[title="Stash Changes…"]').click()
    await page.locator('.dialog input').first().fill('e2e stash')
    await page.locator('.dialog .btn.primary', { hasText: 'Create Stash' }).click()
    await page.locator('.stash-row', { hasText: 'e2e stash' }).waitFor({ timeout: 15000 })
    if (readFileSync(join(project, 'NOTES.md'), 'utf8').includes('e2e change')) throw new Error('NOTES.md was not stashed')
    await page.locator('.stash-row', { hasText: 'e2e stash' }).locator('.name').click()
    await page.locator('.stash-file', { hasText: 'NOTES.md' }).click()
    await page.locator('.diff-head', { hasText: 'stash@{0}' }).waitFor({ timeout: 10000 })
    await page.locator('.stash-row', { hasText: 'e2e stash' }).locator('.btn', { hasText: 'Pop' }).click()
    await page.locator('.stash-row', { hasText: 'e2e stash' }).waitFor({ state: 'detached', timeout: 15000 })
    if (!readFileSync(join(project, 'NOTES.md'), 'utf8').includes('e2e change')) throw new Error('the stash did not pop back')
    g('checkout', '--', 'NOTES.md')
    // 3) a real merge conflict: their line vs our line in conflict.txt
    writeFileSync(join(project, 'conflict.txt'), 'top\nshared line\nbottom\n')
    g('add', 'conflict.txt')
    g('commit', '-q', '-m', 'add conflict.txt', '--', 'conflict.txt')
    rmSync(wt, { recursive: true, force: true })
    g('worktree', 'add', '-q', '-b', 'e2e-theirs', wt, 'HEAD')
    writeFileSync(join(wt, 'conflict.txt'), 'top\ntheir line\nbottom\n')
    execFileSync('git', ['-c', 'user.name=PyTechie', '-c', 'user.email=e2e@example.invalid', 'commit', '-q', '-am', 'theirs'], { cwd: wt })
    g('worktree', 'remove', '--force', wt)
    writeFileSync(join(project, 'conflict.txt'), 'top\nour line\nbottom\n')
    g('commit', '-q', '-m', 'ours', '--', 'conflict.txt')
    try { g('merge', 'e2e-theirs', '--no-edit') } catch { /* the conflict is the point */ }
    await page.locator('.subtab', { hasText: /^Changes$/ }).click()
    const conflictRow = page.locator('.tree-row.git-conflict', { hasText: 'conflict.txt' })
    await conflictRow.waitFor({ timeout: 15000 })
    await conflictRow.locator('.btn', { hasText: 'Resolve' }).click()
    await page.locator('.merge-count', { hasText: '1 conflict' }).waitFor({ timeout: 15000 })
    await page.locator('.merge-pane-body .view-line', { hasText: 'their line' }).first().waitFor({ timeout: 10000 })
    await shot('47-merge-tool.png')
    await page.locator('.merge-conflict-row .btn', { hasText: 'Accept Theirs' }).click()
    await page.locator('.merge-count', { hasText: 'all conflicts resolved' }).waitFor({ timeout: 5000 })
    await page.locator('.diff-head .btn', { hasText: 'Apply' }).click()
    await conflictRow.waitFor({ state: 'detached', timeout: 15000 })
    if (readFileSync(join(project, 'conflict.txt'), 'utf8') !== 'top\ntheir line\nbottom\n') throw new Error(`unexpected result: ${readFileSync(join(project, 'conflict.txt'), 'utf8')}`)
    g('commit', '-q', '--no-edit')
  } finally {
    // back to the starting commit so later runs see the same history (other local changes are kept)
    for (const a of [['merge', '--abort'], ['checkout', '--', 'NOTES.md'], ['reset', '-q', '--keep', start], ['worktree', 'prune'], ['branch', '-D', 'e2e-theirs']]) try { g(...a) } catch { /* nothing to undo */ }
    try { dropOurStashes() } catch { /* none */ }
    rmSync(wt, { recursive: true, force: true })
  }
})

if (dockerOk)
  await step('Remote Host (SFTP): add server, upload, compare with deployed, download, delete', async () => {
    const box = 'pytechie-e2e-sftp'
    try { execFileSync('docker', ['rm', '-f', box], { stdio: 'ignore' }) } catch { /* not running */ }
    execFileSync('docker', ['run', '-d', '--name', box, '-p', '127.0.0.1:2222:22', 'atmoz/sftp:alpine', 'e2e:e2epass:::upload'], { stdio: 'pipe', timeout: 120000 })
    try {
      // sshd answers with an "SSH-" banner once it is ready
      const { connect } = await import('node:net')
      for (let i = 0; ; i++) {
        const ok = await new Promise((r) => { const c = connect(2222, '127.0.0.1'); c.once('data', (d) => { c.destroy(); r(String(d).startsWith('SSH-')) }); c.once('error', () => r(false)); setTimeout(() => { c.destroy(); r(false) }, 1500) })
        if (ok) break
        if (i > 40) throw new Error('the SFTP container did not start')
        await page.waitForTimeout(500)
      }
      await openTool(page, 'Remote Host')
      await page.locator('button[title="Add SFTP Server…"]').first().click()
      const field = (n) => page.locator('.dialog input').nth(n)
      await field(0).fill('e2e-sftp')
      await field(1).fill('127.0.0.1')
      await field(2).fill('2222')
      await field(3).fill('e2e')
      await field(4).fill('e2epass')
      await field(6).fill('/upload')
      await page.locator('.dialog .btn.primary', { hasText: 'Test and Save' }).click()
      // trust on first use: the fingerprint shown is one of the container's real host keys
      const trust = page.locator('.dialog', { hasText: 'Trust 127.0.0.1?' })
      await trust.waitFor({ timeout: 30000 })
      const shown = /SHA256:[A-Za-z0-9+/]+/.exec(await trust.textContent())?.[0]
      const real = execFileSync('docker', ['exec', box, 'sh', '-c', 'for k in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf $k; done']).toString()
      if (!shown || !real.includes(shown)) throw new Error(`host key ${shown} is not one of the server's keys:\n${real}`)
      await trust.locator('.btn.primary', { hasText: 'Trust and Connect' }).click()
      await page.locator('.remote-crumbs', { hasText: 'upload/' }).waitFor({ timeout: 30000 })
      if (!readFileSync(pml, 'utf8').includes(shown)) throw new Error('the trusted host key was not saved with the server')
      // upload from the Project view
      await openTool(page, 'Project')
      const mainRow = page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: /^main\.py$/ }) }).first()
      await mainRow.click({ button: 'right' })
      await page.locator('.menu-item', { hasText: 'Upload to e2e-sftp' }).click()
      await openTool(page, 'Remote Host')
      const remoteMain = page.locator('.remote-row', { hasText: 'main.py' })
      await remoteMain.waitFor({ timeout: 20000 })
      if (!execFileSync('docker', ['exec', box, 'cat', '/home/e2e/upload/main.py']).toString().includes('def area')) throw new Error('main.py did not reach the server')
      await openTool(page, 'Project')
      await mainRow.click({ button: 'right' })
      await page.locator('.menu-item', { hasText: 'Compare with Deployed Version' }).click()
      await page.locator('.diff-head', { hasText: 'e2e-sftp:/upload/main.py' }).waitFor({ timeout: 15000 })
      // a file made on the server comes down into the project
      execFileSync('docker', ['exec', box, 'sh', '-c', 'echo from-server > /home/e2e/upload/from_server.txt && chown e2e /home/e2e/upload/from_server.txt'])
      await openTool(page, 'Remote Host')
      await page.locator('button[title="Refresh"]').last().click()
      const fromServer = page.locator('.remote-row', { hasText: 'from_server.txt' })
      await fromServer.waitFor({ timeout: 15000 })
      await fromServer.click({ button: 'right' })
      await page.locator('.menu-item', { hasText: 'Download to Project' }).click()
      await until(() => existsSync(join(project, 'from_server.txt')) && readFileSync(join(project, 'from_server.txt'), 'utf8').includes('from-server'), 'from_server.txt downloaded')
      await shot('52-remote-host.png')
      // deleting a symbolic link removes the link, never the folder it points to (outside the mapped folder)
      execFileSync('docker', ['exec', box, 'sh', '-c', 'mkdir -p /home/e2e/keep && echo keep > /home/e2e/keep/important.txt && chown -R e2e /home/e2e/keep && ln -s /keep /home/e2e/upload/linked && chown -h e2e /home/e2e/upload/linked'])
      await page.locator('button[title="Refresh"]').last().click()
      const linked = page.locator('.remote-row', { hasText: 'linked' })
      await linked.waitFor({ timeout: 15000 })
      await linked.click({ button: 'right' })
      await page.locator('.menu-item', { hasText: 'Delete…' }).click()
      await page.locator('.dialog .btn.primary', { hasText: 'Delete' }).click()
      await linked.waitFor({ state: 'detached', timeout: 15000 })
      try {
        execFileSync('docker', ['exec', box, 'test', '-f', '/home/e2e/keep/important.txt'])
      } catch {
        throw new Error('deleting the symbolic link deleted the files it points to')
      }
      await remoteMain.click({ button: 'right' })
      await page.locator('.menu-item', { hasText: 'Delete…' }).click()
      await page.locator('.dialog .btn.primary', { hasText: 'Delete' }).click()
      await remoteMain.waitFor({ state: 'detached', timeout: 15000 })
      await page.locator('button[title="Remove Server…"]').click()
      await page.locator('.dialog .btn.primary', { hasText: 'Remove' }).click()
      await page.locator('button[title="Add SFTP Server…"]').first().waitFor({ timeout: 10000 })
    } finally {
      try { execFileSync('docker', ['rm', '-f', box], { stdio: 'ignore' }) } catch { /* gone */ }
      rmSync(join(project, 'from_server.txt'), { force: true })
    }
  })

await step('Refactor: extract variable, inline, extract method, change signature (calls in other files follow)', async () => {
  const gotoPos = async (pos) => {
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(pos)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
  }
  const line = (text) => page.locator('.editor-host .view-line', { hasText: text }).first()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('refactor_me.py')
  await page.locator('.p-item', { hasText: 'refactor_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'refactor_me.py' }).waitFor({ timeout: 10000 })
  await line('def scale').waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  // Extract Variable with no selection: pick the expression around the caret
  await gotoPos('2:22')
  await page.keyboard.press('Meta+Alt+v')
  await page.locator('.menu-item', { hasText: 'value * factor' }).click()
  await page.locator('.dialog input').fill('product')
  await page.locator('.dialog .btn.primary').click()
  await line('product = value * factor').waitFor({ timeout: 15000 })
  await line('return product').waitFor({ timeout: 5000 })
  // Inline Variable
  await gotoPos('10:6')
  await page.keyboard.press('Meta+Alt+n')
  await line('print("total", total)').waitFor({ timeout: 15000 })
  // Extract Method from a selection
  await gotoPos('7:5')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Meta+Alt+m')
  await page.locator('.dialog input').fill('compute_total')
  await page.locator('.dialog .btn.primary').click()
  await line('def compute_total(items):').waitFor({ timeout: 15000 })
  // Refactor This lists the refactorings at the caret
  await gotoPos('1:6')
  await page.keyboard.press('Control+t')
  await page.locator('.menu-item', { hasText: 'Change Signature…' }).click()
  // Change Signature: rename, add a parameter with a value for existing calls
  const dlg = page.locator('.dialog', { hasText: 'Change Signature of scale()' })
  await dlg.waitFor({ timeout: 15000 })
  await dlg.locator('input[title="Function name"]').fill('resize')
  await dlg.locator('input[title="Parameter name"]').first().click()
  await dlg.locator('button[title="Add Parameter"]').click()
  await dlg.locator('input[title="Parameter name"]').nth(1).fill('offset')
  await dlg.locator('input[title="Value in existing calls"]').nth(1).fill('0')
  await dlg.locator('.sig-preview', { hasText: 'def resize(value, offset, factor=2)' }).waitFor({ timeout: 5000 })
  await shot('53-change-signature.png')
  await dlg.locator('.btn.primary', { hasText: 'Refactor' }).click()
  await dlg.waitFor({ state: 'detached', timeout: 15000 })
  await line('def resize(value, offset, factor=2):').waitFor({ timeout: 10000 })
  await line('resize(i, 0)').waitFor({ timeout: 5000 })
  const use = join(project, 'refactor_use.py')
  await until(() => readFileSync(use, 'utf8').includes('print(resize(3, 0), resize(4, 0, factor=5))'), `calls in refactor_use.py updated (got: ${readFileSync(use, 'utf8')})`, 15000)
  if (!readFileSync(use, 'utf8').includes('from refactor_me import resize')) throw new Error('import of the renamed function not updated')
  // one undo step reverts the whole signature change in the open file
  await page.keyboard.press('Meta+z')
  await line('def scale(value, factor=2):').waitFor({ timeout: 5000 })
  await page.keyboard.press('Meta+Shift+z')
  await line('def resize(value, offset, factor=2):').waitFor({ timeout: 5000 })
  await page.keyboard.press('Meta+s')
})

await step('Inline Function: every call replaced by the body, the function removed', async () => {
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('inline_me.py')
  await page.locator('.p-item', { hasText: 'inline_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'inline_me.py' }).waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  await page.keyboard.press('Meta+l')
  await page.locator('.dialog input').fill('1:6')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  await page.keyboard.press('Meta+Alt+n')
  const dlg = page.locator('.dialog', { hasText: 'Inline twice()' })
  await dlg.waitFor({ timeout: 15000 })
  await dlg.locator('.btn.primary', { hasText: 'Inline' }).click()
  await page.locator('.editor-host .view-line', { hasText: 'return sum((x * 2) for x in xs) + (10 * 2)' }).first().waitFor({ timeout: 15000 })
  await page.keyboard.press('Meta+s')
  const file = join(project, 'inline_me.py')
  await until(() => readFileSync(file, 'utf8') === 'def total(xs):\n    return sum((x * 2) for x in xs) + (10 * 2)\n\n\nprint(total([1, 2]))\n', `inline_me.py is ${JSON.stringify(readFileSync(file, 'utf8'))}`)
})

await step('Move (F6): a function goes to a new module, imports across the project follow', async () => {
  const dest = join(project, 'mv_dest.py')
  rmSync(dest, { force: true })
  try {
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    await page.locator('.palette input').first().fill('mv_src.py')
    await page.locator('.p-item', { hasText: 'mv_src.py' }).first().click()
    await page.locator('.tab .name', { hasText: 'mv_src.py' }).waitFor({ timeout: 10000 })
    await page.locator('.editor-host .monaco-editor').first().click()
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill('1:6')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
    await page.keyboard.press('F6')
    const dlg = page.locator('.dialog', { hasText: 'Move from mv_src.py' })
    await dlg.waitFor({ timeout: 15000 })
    await dlg.locator('input').first().fill('mv_dest.py')
    await dlg.locator('.btn.primary', { hasText: 'Refactor' }).click()
    await until(() => existsSync(dest) && readFileSync(dest, 'utf8') === 'def greet(name):\n    return "hi " + name\n', 'greet() is in mv_dest.py', 15000)
    await until(() => readFileSync(join(project, 'mv_use.py'), 'utf8') === 'from mv_dest import greet\n\nprint(greet("y"))\n', 'mv_use.py imports from mv_dest')
    await page.locator('.editor-host .view-line', { hasText: 'from mv_dest import greet' }).first().waitFor({ timeout: 10000 })
    await page.keyboard.press('Meta+s')
    await until(() => readFileSync(join(project, 'mv_src.py'), 'utf8') === 'from mv_dest import greet\n\nprint(greet("x"))\n', `mv_src.py is ${JSON.stringify(readFileSync(join(project, 'mv_src.py'), 'utf8'))}`)
  } finally {
    rmSync(dest, { force: true })
  }
})

await step('Code completion: auto-import, override method, Complete Current Statement, cyclic word expansion', async () => {
  const gotoPos = async (pos) => {
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(pos)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
  }
  const line = (text) => page.locator('.editor-host .view-line', { hasText: text }).first()
  /** waits for a suggestion row (re-asking, since the library index is built in the background the first time) */
  const pick = async (...texts) => {
    for (let i = 0; i < 40; i++) {
      let row = page.locator('.suggest-widget .monaco-list-row')
      for (const t of texts) row = row.filter({ hasText: t })
      if (await row.count()) return row.first().click()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(500)
      await page.keyboard.press('Control+Space')
      await page.waitForTimeout(700)
    }
    throw new Error(`no suggestion ${texts.join(' / ')}`)
  }
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('complete_me.py')
  await page.locator('.p-item', { hasText: 'complete_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'complete_me.py' }).waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  // a name from the standard library that is not imported yet: the import is added
  await gotoPos('11:1')
  await page.keyboard.type('x = OrderedD')
  await pick('OrderedDict', 'from collections')
  await line('from collections import OrderedDict').waitFor({ timeout: 10000 })
  // after `def ` in a subclass: the inherited method with its signature and a super() call
  await gotoPos('9:20')
  await page.keyboard.press('Enter')
  await page.keyboard.type('def ru')
  await pick('run', 'override')
  await line('return super().run(n)').waitFor({ timeout: 10000 })
  await page.keyboard.press('Escape')
  // Complete Current Statement adds the colon and starts the indented line; then ⌥/ expands a word
  await page.keyboard.press('Meta+ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.type('if len(items')
  await page.keyboard.press('Meta+Shift+Enter')
  await page.keyboard.type('total_v')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+/')
  await shot('60-code-completion.png')
  await page.keyboard.press('Meta+s')
  const file = join(project, 'complete_me.py')
  const want = 'from collections import OrderedDict\n\nclass Base:\n    def run(self, n: int) -> int:\n        return n\n\n\nclass Child(Base):\n    total_value = 1\n    def run(self, n: int) -> int:\n        return super().run(n)\n\n\nitems = [1, 2]\nx = OrderedDict\nif len(items):\n    total_value'
  await until(() => readFileSync(file, 'utf8') === want, `complete_me.py is ${JSON.stringify(readFileSync(file, 'utf8'))}`)
})

await step('Context actions (Alt+Enter): import style, f-string, split if, docstring stub', async () => {
  const gotoPos = async (pos) => {
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(pos)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
  }
  const line = (text) => page.locator('.editor-host .view-line', { hasText: text }).first()
  const contextAction = async (pos, title) => {
    await gotoPos(pos)
    await page.keyboard.press('Alt+Enter')
    const item = page.locator('.action-widget .monaco-list-row', { hasText: title }).first()
    await item.waitFor({ timeout: 15000 })
    await item.click()
  }
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('intent_me.py')
  await page.locator('.p-item', { hasText: 'intent_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'intent_me.py' }).waitFor({ timeout: 10000 })
  await line('def check').waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  await contextAction('1:9', "Convert to 'from os.path import …'")
  await line('from os.path import join').waitFor({ timeout: 10000 })
  await line('print(join("a", "b"), check(1, 2))').waitFor({ timeout: 5000 })
  await contextAction('6:18', 'Convert to f-string')
  await line('return f"ok {x}"').waitFor({ timeout: 10000 })
  await contextAction('5:10', "Split into 2 'if' statements")
  await line('if y:').waitFor({ timeout: 10000 })
  await contextAction('4:6', 'Insert documentation string stub')
  await line(':param x:').waitFor({ timeout: 10000 })
  await shot('54-context-actions.png')
  await page.keyboard.press('Meta+s')
})

await step('Live templates (Tab), postfix templates, Surround With, Live Templates settings', async () => {
  const gotoPos = async (pos) => {
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(pos)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
  }
  const line = (text) => page.locator('.editor-host .view-line', { hasText: text }).first()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('templates_me.py')
  await page.locator('.p-item', { hasText: 'templates_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'templates_me.py' }).waitFor({ timeout: 10000 })
  await line('items = [3, 1, 2]').waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  // live template: abbreviation + Tab
  await gotoPos('2:1')
  await page.keyboard.type('main')
  await page.waitForTimeout(400)
  await page.keyboard.press('Tab')
  await line('if __name__ == "__main__":').waitFor({ timeout: 10000 })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // postfix template: expr.for + Tab
  await gotoPos('1:18')
  await page.keyboard.press('Enter')
  await page.keyboard.type('items.for')
  await page.waitForTimeout(400)
  await page.keyboard.press('Tab')
  await line('for item in items:').waitFor({ timeout: 10000 })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // Surround With: wrap the first line in an if
  await gotoPos('1:1')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Meta+Alt+t')
  await page.locator('.menu-item', { hasText: /^if$/ }).click()
  await line('if condition:').waitFor({ timeout: 10000 })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+s')
  const file = join(project, 'templates_me.py')
  // `main` was typed on the empty last line, so the file now ends with main()
  const want = 'if condition:\n    items = [3, 1, 2]\nfor item in items:\n    pass\nif __name__ == "__main__":\n    main()'
  await until(() => readFileSync(file, 'utf8') === want, `templates_me.py is ${JSON.stringify(readFileSync(file, 'utf8'))}`)
  // the templates are listed and previewed in Settings
  await page.keyboard.press('Meta+,')
  await page.locator('.dialog .list-row', { hasText: 'Live Templates' }).click()
  await page.locator('.lt-row', { hasText: 'itere' }).click()
  await page.locator('.lt-preview', { hasText: 'for i, item in enumerate(iterable):' }).waitFor({ timeout: 5000 })
  await shot('55-live-templates.png')
  await page.keyboard.press('Escape')
})

await step('Generate: Implement Methods (Ctrl+I), Override Methods (Ctrl+O), Cmd+N __repr__', async () => {
  const gotoPos = async (pos) => {
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(pos)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
  }
  const line = (text) => page.locator('.editor-host .view-line', { hasText: text }).first()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  await page.locator('.palette input').first().fill('generate_me.py')
  await page.locator('.p-item', { hasText: 'generate_me.py' }).first().click()
  await page.locator('.tab .name', { hasText: 'generate_me.py' }).waitFor({ timeout: 10000 })
  await line('class Box(Base):').waitFor({ timeout: 10000 })
  await page.locator('.editor-host .monaco-editor').first().click()
  await gotoPos('14:5')
  await page.keyboard.press('Control+i')
  const implement = page.locator('.dialog', { hasText: 'Implement Members of Box' })
  await implement.waitFor({ timeout: 15000 })
  await implement.locator('.btn.primary', { hasText: 'OK' }).click()
  await line('def area(self) -> float:').waitFor({ timeout: 10000 })
  await gotoPos('14:5')
  await page.keyboard.press('Control+o')
  const override = page.locator('.dialog', { hasText: 'Override Members of Box' })
  await override.waitFor({ timeout: 15000 })
  await override.locator('.members-row', { hasText: 'describe' }).locator('input').check()
  await shot('56-override-members.png')
  await override.locator('.btn.primary', { hasText: 'OK' }).click()
  await line('return super().describe(prefix)').waitFor({ timeout: 10000 })
  await gotoPos('14:5')
  await page.keyboard.press('Meta+n')
  await page.locator('.menu-item', { hasText: /^__repr__$/ }).click()
  await line('return f"{type(self).__name__}(side={self.side!r})"').waitFor({ timeout: 10000 })
  await page.keyboard.press('Meta+s')
  const file = join(project, 'generate_me.py')
  await until(() => readFileSync(file, 'utf8').includes('class Box(Base):\n    side: float = 1.0\n\n    def area(self) -> float:\n        pass\n'), `generate_me.py is ${JSON.stringify(readFileSync(file, 'utf8'))}`)
})

await step('Hierarchy: type hierarchy (Ctrl+H) and call hierarchy (Ctrl+Alt+H) with lazy callers', async () => {
  const gotoPos = async (pos) => {
    await page.keyboard.press('Meta+l')
    await page.locator('.dialog input').fill(pos)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(150)
  }
  const open = async (name) => {
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    await page.locator('.palette input').first().fill(name)
    await page.locator('.p-item', { hasText: name }).first().click()
    await page.locator('.tab .name', { hasText: name }).waitFor({ timeout: 10000 })
    await page.locator('.editor-host .monaco-editor').first().click()
  }
  const hrow = (text) => page.locator('.h-row', { hasText: text }).first()
  await open('shapes.py')
  await gotoPos('1:8')
  await page.keyboard.press('Control+h')
  await page.locator('.h-section', { hasText: 'Subtypes' }).waitFor({ timeout: 20000 })
  await hrow('Square').waitFor({ timeout: 20000 })
  await open('debug_me.py')
  await gotoPos('1:6')
  await page.keyboard.press('Control+Alt+h')
  const caller = hrow('main')
  await caller.waitFor({ timeout: 20000 })
  await caller.click() // loads main's own callers
  await page.locator('.h-row.h-module', { hasText: 'debug_me' }).waitFor({ timeout: 20000 })
  await shot('57-call-hierarchy.png')
  await page.locator('.subtab', { hasText: 'Callees' }).click()
  await page.locator('.h-note', { hasText: 'No calls' }).waitFor({ timeout: 20000 })
})

await step('Python packaging: Sync Python Requirements, uv action checks for pyproject.toml', async () => {
  await action('Sync Python Requirements')
  const dlg = page.locator('.dialog', { hasText: 'Sync Python Requirements' })
  await dlg.waitFor({ timeout: 10000 })
  await dlg.locator('input').first().fill('reqs/requirements-dev.txt')
  await dlg.locator('input[type="checkbox"]').uncheck()
  await dlg.locator('.btn.primary', { hasText: 'Sync' }).click()
  const file = join(project, 'reqs', 'requirements-dev.txt')
  const want = /^-r \.\.\/base\.txt\ncoverage==\d[\w.]*\ndebugpy==\d[\w.]*  # debugger\nnot-a-real-package==0\.1\n$/
  await until(() => want.test(readFileSync(file, 'utf8')), `requirements-dev.txt is ${JSON.stringify(readFileSync(file, 'utf8'))}`, 30000)
  await page.locator('.toast', { hasText: 'Synced reqs/requirements-dev.txt' }).waitFor({ timeout: 10000 })
  await page.locator('.tab .name', { hasText: 'requirements-dev.txt' }).waitFor({ timeout: 10000 })
  await action('uv: Lock')
  await page.locator('.toast', { hasText: 'No pyproject.toml in the project' }).waitFor({ timeout: 10000 })
})

await step('Project actions: New Python Package, Convert to package / module, Clean Python Compiled Files', async () => {
  await openTool(page, 'Project')
  await page.locator('.project-scope select').selectOption('project')
  const row = (n) => page.locator('.tree-row').filter({ has: page.locator('.name', { hasText: new RegExp(`^${n.replace(/[./]/g, '\\$&')}$`) }) }).first()
  // a dotted name makes nested packages
  await row('lib').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'New Python Package…' }).click()
  await page.locator('.dialog input').fill('tools.extra')
  await page.locator('.dialog .btn.primary').click()
  await until(() => existsSync(join(project, 'lib/tools/__init__.py')) && existsSync(join(project, 'lib/tools/extra/__init__.py')), 'lib/tools/extra package created')
  // module -> package -> module
  await row('convert_me.py').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Convert to Python Package' }).click()
  await until(() => existsSync(join(project, 'convert_me/__init__.py')) && !existsSync(join(project, 'convert_me.py')), 'convert_me.py became a package')
  await row('convert_me').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Convert to Python Module' }).click()
  await until(() => existsSync(join(project, 'convert_me.py')) && !existsSync(join(project, 'convert_me')), 'convert_me became a module again')
  if (!readFileSync(join(project, 'convert_me.py'), 'utf8').includes('VALUE = sep')) throw new Error('convert_me.py lost its content')
  // compiled files go, the virtual environment's stay
  mkdirSync(join(project, '__pycache__'), { recursive: true })
  writeFileSync(join(project, '__pycache__', 'x.cpython-313.pyc'), '')
  mkdirSync(join(project, '.venv', 'e2e_keep', '__pycache__'), { recursive: true })
  writeFileSync(join(project, '.venv', 'e2e_keep', '__pycache__', 'y.pyc'), '')
  await row('pytechie-e2e-project').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'Clean Python Compiled Files' }).click()
  await page.locator('.toast', { hasText: /Removed \d+ __pycache__ folder/ }).waitFor({ timeout: 10000 })
  if (existsSync(join(project, '__pycache__'))) throw new Error('the project __pycache__ is still there')
  if (!existsSync(join(project, '.venv', 'e2e_keep', '__pycache__', 'y.pyc'))) throw new Error('a compiled file inside .venv was removed')
  rmSync(join(project, '.venv', 'e2e_keep'), { recursive: true, force: true })
  rmSync(join(project, 'lib', 'tools'), { recursive: true, force: true })
})

await step('Debugger: View as Array, Force Step Into into library code; Run File in Python Console', async () => {
  const open = async (name) => {
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    await page.locator('.palette input').first().fill(name)
    await page.locator('.p-item', { hasText: name }).first().click()
    await page.locator('.tab .name', { hasText: name }).waitFor({ timeout: 10000 })
    await page.locator('.editor-host .monaco-editor').first().click()
  }
  const varRow = (name) => page.locator('.tree-row', { has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) }).first()
  await open('debug_table.py')
  await page.keyboard.press('Meta+l')
  await page.locator('.dialog input').fill('4:1')
  await page.keyboard.press('Enter')
  await action('Toggle Line Breakpoint')
  await action('Debug Current File')
  await varRow('rows').waitFor({ timeout: 60000 })
  await varRow('rows').click({ button: 'right' })
  await page.locator('.menu-item', { hasText: 'View as Array' }).click()
  await page.locator('.tab .name', { hasText: /^rows$/ }).waitFor({ timeout: 10000 })
  await page.locator('td', { hasText: /^b$/ }).first().waitFor({ timeout: 20000 })
  await shot('58-debug-view-as-array.png')
  await page.keyboard.press('Alt+Shift+F7')
  await openTool(page, 'Debug')
  await page.locator('.list-row', { hasText: 'dumps' }).filter({ hasText: '__init__.py' }).first().waitFor({ timeout: 30000 })
  await page.locator('.panel-head button[title="Stop"]').click()
  await open('console_run.py')
  await action('Run File in Python Console')
  await page.locator('.console-entry', { hasText: 'ran __main__' }).last().waitFor({ timeout: 60000 })
  await page.locator('.island .monaco-editor').last().click()
  await page.keyboard.type('answer * 2')
  await page.keyboard.press('Enter')
  await page.locator('.console-entry', { hasText: '84' }).last().waitFor({ timeout: 15000 })
})

if (hasTool('uv'))
  await step('Django: detection, tool window, run configurations, template / URL navigation and completion, manage.py tasks, New App', async () => {
    const prepare = (proj) => {
      const sh = (cmd) => execFileSync('zsh', ['-lc', cmd], { cwd: proj, stdio: 'pipe' })
      sh('uv venv -q .venv && uv pip install -q --python .venv/bin/python django')
      sh('.venv/bin/django-admin startproject mysite . && .venv/bin/python manage.py startapp shop')
      const edit = (f, from, to) => {
        const t = readFileSync(join(proj, f), 'utf8')
        if (!t.includes(from)) throw new Error(`${f} has no ${from}`)
        writeFileSync(join(proj, f), t.replace(from, to))
      }
      edit('mysite/settings.py', '"django.contrib.staticfiles",\n]', '"django.contrib.staticfiles",\n    "shop",\n]')
      edit('mysite/settings.py', '"DIRS": []', '"DIRS": [BASE_DIR / "templates"]')
      edit('mysite/urls.py', 'from django.urls import path', 'from django.urls import include, path')
      edit('mysite/urls.py', 'path("admin/", admin.site.urls),', 'path("admin/", admin.site.urls),\n    path("shop/", include("shop.urls")),')
      const put = (f, text) => {
        mkdirSync(dirname(join(proj, f)), { recursive: true })
        writeFileSync(join(proj, f), text)
      }
      put('shop/models.py', 'from django.db import models\n\n\nclass Product(models.Model):\n    name = models.CharField(max_length=100)\n')
      put('shop/views.py', 'from django.shortcuts import render\n\nfrom .models import Product\n\n\ndef product_list(request):\n    return render(request, "shop/list.html", {"products": Product.objects.all()})\n')
      put('shop/urls.py', 'from django.urls import path\n\nfrom . import views\n\nurlpatterns = [\n    path("", views.product_list, name="product-list"),\n]\n')
      put('shop/admin.py', 'from django.contrib import admin\n\nfrom .models import Product\n\nadmin.site.register(Product)\n')
      put('templates/base.html', '<html><body>{% block content %}{% endblock %}</body></html>\n')
      put('shop/templates/shop/list.html', '{% extends "base.html" %}\n{% block content %}\n<a href="{% url "product-list" %}">All</a>\n\n{% endblock %}\n')
    }
    await withProject('pytechie-e2e-django', prepare, async (p2, proj) => {
      const gotoPos = async (pos) => {
        await p2.keyboard.press('Meta+l')
        await p2.locator('.dialog input').fill(pos)
        await p2.keyboard.press('Enter')
        await p2.waitForTimeout(150)
      }
      const tab = (name) => p2.locator('.tab .name', { hasText: name })
      const row = (text) => p2.locator('.dj-row', { hasText: text }).first()
      // detection: the run configurations and the Django tool window
      await p2.locator('.toolbar', { hasText: 'Django Server' }).waitFor({ timeout: 60000 })
      const pml = join(proj, 'pytechie-e2e-django.pml')
      for (let i = 0; i < 50 && !(existsSync(pml) && readFileSync(pml, 'utf8').includes('Django Tests')); i++) await p2.waitForTimeout(200)
      if (!readFileSync(pml, 'utf8').includes('runserver')) throw new Error('the Django run configurations were not saved in the .pml')
      await p2.locator('.stripe .icon-btn[title="Django"]').click()
      await row('shop').waitFor({ timeout: 10000 })
      await row('Models').click()
      await row('Product').waitFor({ timeout: 5000 })
      await p2.locator('.dj-row', { hasText: '/shop/' }).filter({ hasText: 'product-list' }).waitFor({ timeout: 5000 })
      await p2.screenshot({ path: join(shots, '62-django-tool.png') })
      // a template from the tool window; ⌘B on a URL name leads to its pattern
      await row('shop/list.html').click()
      await tab('list.html').waitFor({ timeout: 10000 })
      await p2.locator('.editor-host .monaco-editor').first().click()
      await gotoPos('3:22')
      await p2.keyboard.press('Meta+b')
      await tab('urls.py').waitFor({ timeout: 15000 })
      // template names complete after {% extends " in a template
      await tab('list.html').click()
      await p2.locator('.editor-host .monaco-editor').first().click()
      await gotoPos('4:1')
      await p2.keyboard.type('{% include "')
      await p2.locator('.suggest-widget .monaco-list-row', { hasText: 'base.html' }).first().waitFor({ timeout: 15000 })
      await p2.screenshot({ path: join(shots, '63-django-template-completion.png') })
      await p2.keyboard.press('Escape')
      // in Python (opened from the tool window's view): ⌘B on the template name in render(...)
      await row('Views').click()
      await row('product_list').click()
      await tab('views.py').waitFor({ timeout: 10000 })
      await p2.locator('.editor-host .monaco-editor').first().click()
      await gotoPos('7:32')
      await p2.keyboard.press('Meta+b')
      await p2.locator('.tab.on .name', { hasText: 'list.html' }).waitFor({ timeout: 15000 })
      // Run manage.py Task (⌥R)
      await p2.keyboard.press('Alt+r')
      await p2.locator('.dialog', { hasText: 'Run manage.py Task' }).waitFor({ timeout: 5000 })
      await p2.locator('.dialog select').selectOption('check')
      await p2.locator('.dialog .btn.primary').click()
      await p2.locator('.output', { hasText: 'System check identified no issues' }).first().waitFor({ timeout: 60000 })
      // makemigrations from Find Action
      await act(p2, 'Django: makemigrations')
      const migration = join(proj, 'shop', 'migrations', '0001_initial.py')
      for (let i = 0; i < 150 && !existsSync(migration); i++) await p2.waitForTimeout(200)
      if (!existsSync(migration)) throw new Error('makemigrations wrote no 0001_initial.py')
      // New Django App: startapp, INSTALLED_APPS, and the tool window shows it
      await act(p2, 'New Django App')
      await p2.locator('.dialog input').first().fill('blog')
      await p2.locator('.dialog .btn.primary').click()
      await p2.locator('.toast', { hasText: 'App blog created' }).waitFor({ timeout: 60000 })
      if (!readFileSync(join(proj, 'mysite', 'settings.py'), 'utf8').includes('"shop",\n    "blog",\n]')) throw new Error('blog was not added to INSTALLED_APPS')
      await row('blog').waitFor({ timeout: 10000 })
      await p2.screenshot({ path: join(shots, '64-django-new-app.png') })
      // New Model from the app's context menu, then Register in Admin from the model's
      await row('shop').click({ button: 'right' })
      await p2.locator('.menu-item', { hasText: 'New Model' }).click()
      await p2.locator('.dialog input').first().fill('Order')
      await p2.locator('.dialog .btn.primary').click()
      await p2.locator('.toast', { hasText: 'Model Order added' }).waitFor({ timeout: 15000 })
      if (!readFileSync(join(proj, 'shop', 'models.py'), 'utf8').includes('class Order(models.Model):')) throw new Error('New Model wrote no class')
      await row('Order').click({ button: 'right' })
      await p2.locator('.menu-item', { hasText: 'Register in Admin' }).click()
      await p2.locator('.toast', { hasText: 'Order is registered in the admin' }).waitFor({ timeout: 15000 })
      const admin = readFileSync(join(proj, 'shop', 'admin.py'), 'utf8')
      if (!admin.includes('from .models import Product, Order') || !admin.includes('admin.site.register(Order)')) throw new Error(`Register in Admin: ${admin}`)
      // New View from Find Action, with its template
      await act(p2, 'New Django View')
      await p2.locator('.dialog input').first().fill('order_list')
      await p2.locator('.dialog .btn.primary').click()
      await p2.locator('.toast', { hasText: 'View order_list added' }).waitFor({ timeout: 15000 })
      if (!existsSync(join(proj, 'shop', 'templates', 'shop', 'order_list.html'))) throw new Error('New View created no template')
      if (!readFileSync(join(proj, 'shop', 'views.py'), 'utf8').includes('return render(request, "shop/order_list.html")')) throw new Error('New View wrote no view')
    })
  })

const dockerUp = (() => {
  try {
    execFileSync('zsh', ['-lc', 'docker info'], { stdio: 'ignore', timeout: 20000 })
    return true
  } catch {
    return false
  }
})()
// the interpreter steps use python:3.12-slim; it is removed again afterwards when they had to pull it
const hadPythonImage = dockerUp && (() => {
  try {
    execFileSync('docker', ['image', 'inspect', 'python:3.12-slim'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
if (dockerUp)
  await step('Docker interpreter: added from an image; run, debug and packages in a container', async () => {
    const files = { 'app.py': 'import os\nimport sys\n\nanswer = 41 + 1\nprint("container", os.path.exists("/.dockerenv"), sys.version.split()[0], answer)\n' }
    let id = ''
    await withProject('pytechie-e2e-docker', files, async (p2, proj) => {
      const gotoPos = async (pos) => {
        await p2.keyboard.press('Meta+l')
        await p2.locator('.dialog input').fill(pos)
        await p2.keyboard.press('Enter')
        await p2.waitForTimeout(150)
      }
      await act(p2, 'Python Interpreter')
      await p2.locator('.dialog .btn', { hasText: 'Docker…' }).click()
      await p2.locator('.dialog', { hasText: 'Docker Interpreter' }).waitFor({ timeout: 5000 })
      await p2.locator('.dialog input').first().fill('python:3.12-slim')
      await p2.locator('.dialog .btn.primary', { hasText: 'Add' }).click()
      await p2.locator('.toast', { hasText: 'Docker interpreter added' }).waitFor({ timeout: 300000 })
      await p2.locator('.statusbar', { hasText: 'Docker: python:3.12-slim' }).waitFor({ timeout: 10000 })
      const pml = readFileSync(join(proj, 'pytechie-e2e-docker.pml'), 'utf8')
      id = /\bid: ([A-Za-z0-9_-]+)/.exec(pml.slice(pml.indexOf('remoteInterpreters:')))?.[1] ?? ''
      if (!id || !pml.includes('image: python:3.12-slim')) throw new Error(`the interpreter was not saved in the .pml:\n${pml}`)
      // Run: the program runs in the container, with the project at the same path
      await p2.keyboard.press('Shift')
      await p2.keyboard.press('Shift')
      await p2.locator('.palette input').first().fill('app.py')
      await p2.locator('.p-item', { hasText: 'app.py' }).first().click()
      await p2.locator('.tab .name', { hasText: 'app.py' }).waitFor({ timeout: 10000 })
      await p2.locator('.editor-host .monaco-editor').first().click()
      await act(p2, 'Run Current File')
      await p2.locator('.output', { hasText: 'container True 3.12' }).first().waitFor({ timeout: 120000 })
      // Debug: stops at a breakpoint inside the container and shows the variables
      await gotoPos('5:1')
      await act(p2, 'Toggle Line Breakpoint')
      await act(p2, 'Debug Current File')
      const answer = p2.locator('.tree-row', { has: p2.locator('.name', { hasText: /^answer$/ }) }).first()
      await answer.waitFor({ timeout: 120000 })
      if (!(await answer.textContent()).includes('42')) throw new Error(`answer: ${await answer.textContent()}`)
      await p2.screenshot({ path: join(shots, '65-docker-debug.png') })
      await p2.locator('.panel-head button[title="Stop"]').click()
      // Packages: listed from the image
      await openTool(p2, 'Python Packages')
      await p2.locator('.list-row', { has: p2.locator('.grow', { hasText: /^pip$/ }) }).first().waitFor({ timeout: 120000 })
      await p2.screenshot({ path: join(shots, '66-docker-packages.png') })
      // External Libraries shows the libraries copied out of the image
      await openTool(p2, 'Project')
      await p2.locator('.tree-row', { hasText: 'External Libraries' }).first().click()
      await p2.locator('.tree-row .name', { hasText: /^pip$/ }).first().waitFor({ timeout: 10000 })
    }, () => {
      if (!id) return
      rmSync(join(process.env.HOME, 'Library', 'Application Support', 'PyTechie', 'remote-interpreters', id), { recursive: true, force: true })
      rmSync(join(process.env.HOME, 'Library', 'Caches', 'PyTechie', 'remote-libs', id), { recursive: true, force: true })
    })
  })
else console.log('Docker engine not running: Docker interpreter step skipped')

if (dockerUp)
  await step('SSH interpreter: project uploaded; run, debug, console and packages on the server', async () => {
    const box = 'pytechie-e2e-sshpy'
    const image = 'pytechie-e2e-sshpy'
    const dockerfile = 'FROM python:3.12-slim\nRUN apt-get update && apt-get install -y --no-install-recommends openssh-server && rm -rf /var/lib/apt/lists/* && mkdir -p /run/sshd && useradd -m -s /bin/bash e2e && echo e2e:e2epass | chpasswd && mkdir -p /home/e2e/app && chown e2e /home/e2e/app\nCMD ["/usr/sbin/sshd", "-D", "-e"]\n'
    try { execFileSync('docker', ['rm', '-f', box], { stdio: 'ignore' }) } catch { /* not running */ }
    execFileSync('docker', ['build', '-q', '-t', image, '-'], { input: dockerfile, stdio: ['pipe', 'pipe', 'pipe'], timeout: 600000 })
    execFileSync('docker', ['run', '-d', '--name', box, '-p', '127.0.0.1:2223:22', image], { stdio: 'pipe', timeout: 120000 })
    const files = { 'app.py': 'import os\nimport sys\n\nanswer = 41 + 1\nprint("on the server", os.getcwd(), os.path.exists(__file__), answer)\n' }
    let id = ''
    try {
      const { connect } = await import('node:net')
      for (let i = 0; ; i++) {
        const ok = await new Promise((r) => { const c = connect(2223, '127.0.0.1'); c.once('data', (d) => { c.destroy(); r(String(d).startsWith('SSH-')) }); c.once('error', () => r(false)); setTimeout(() => { c.destroy(); r(false) }, 1500) })
        if (ok) break
        if (i > 40) throw new Error('the SSH container did not start')
        await page.waitForTimeout(500)
      }
      await withProject('pytechie-e2e-ssh', files, async (p2, proj) => {
        const gotoPos = async (pos) => {
          await p2.keyboard.press('Meta+l')
          await p2.locator('.dialog input').fill(pos)
          await p2.keyboard.press('Enter')
          await p2.waitForTimeout(150)
        }
        // the Remote Host server the interpreter uses (its host key confirmed once)
        await openTool(p2, 'Remote Host')
        await p2.locator('button[title="Add SFTP Server…"]').first().click()
        const field = (n) => p2.locator('.dialog input').nth(n)
        await field(0).fill('e2e-ssh')
        await field(1).fill('127.0.0.1')
        await field(2).fill('2223')
        await field(3).fill('e2e')
        await field(4).fill('e2epass')
        await field(6).fill('/home/e2e/app')
        await p2.locator('.dialog .btn.primary', { hasText: 'Test and Save' }).click()
        const trust = p2.locator('.dialog', { hasText: 'Trust 127.0.0.1?' })
        await trust.waitFor({ timeout: 30000 })
        await trust.locator('.btn.primary', { hasText: 'Trust and Connect' }).click()
        await p2.locator('.remote-crumbs', { hasText: 'app/' }).waitFor({ timeout: 30000 })
        // the interpreter on that server
        await act(p2, 'Python Interpreter')
        await p2.locator('.dialog .btn', { hasText: 'SSH…' }).click()
        await p2.locator('.dialog', { hasText: 'SSH Interpreter' }).waitFor({ timeout: 5000 })
        await p2.locator('.dialog input').first().fill('/usr/local/bin/python3')
        await p2.locator('.dialog .btn.primary', { hasText: 'Add' }).click()
        await p2.locator('.toast', { hasText: 'SSH interpreter added' }).waitFor({ timeout: 120000 })
        await p2.locator('.statusbar', { hasText: 'SSH: e2e@127.0.0.1' }).waitFor({ timeout: 10000 })
        const pml = readFileSync(join(proj, 'pytechie-e2e-ssh.pml'), 'utf8')
        id = /\bid: ([A-Za-z0-9_-]+)/.exec(pml.slice(pml.indexOf('remoteInterpreters:')))?.[1] ?? ''
        // Run: uploaded, then run in the server's folder
        await p2.keyboard.press('Shift')
        await p2.keyboard.press('Shift')
        await p2.locator('.palette input').first().fill('app.py')
        await p2.locator('.p-item', { hasText: 'app.py' }).first().click()
        await p2.locator('.tab .name', { hasText: 'app.py' }).waitFor({ timeout: 10000 })
        await p2.locator('.editor-host .monaco-editor').first().click()
        await act(p2, 'Run Current File')
        await p2.locator('.output', { hasText: 'on the server /home/e2e/app True 42' }).first().waitFor({ timeout: 60000 })
        const onServer = execFileSync('docker', ['exec', box, 'cat', '/home/e2e/app/app.py']).toString()
        if (!onServer.includes('answer = 41 + 1')) throw new Error('app.py was not uploaded')
        // Debug: a breakpoint in the local file stops the program on the server
        await gotoPos('5:1')
        await act(p2, 'Toggle Line Breakpoint')
        await act(p2, 'Debug Current File')
        const answer = p2.locator('.tree-row', { has: p2.locator('.name', { hasText: /^answer$/ }) }).first()
        await answer.waitFor({ timeout: 120000 })
        if (!(await answer.textContent()).includes('42')) throw new Error(`answer: ${await answer.textContent()}`)
        await p2.screenshot({ path: join(shots, '67-ssh-debug.png') })
        await p2.locator('.panel-head button[title="Stop"]').click()
        // the Python Console runs on the server too
        await act(p2, 'Run File in Python Console')
        await p2.locator('.console-entry', { hasText: 'on the server /home/e2e/app True 42' }).last().waitFor({ timeout: 60000 })
        // packages: listed from the server
        await openTool(p2, 'Python Packages')
        await p2.locator('.list-row', { has: p2.locator('.grow', { hasText: /^pip$/ }) }).first().waitFor({ timeout: 60000 })
        await p2.screenshot({ path: join(shots, '68-ssh-packages.png') })
        // the server is removed again (and its saved password with it)
        await openTool(p2, 'Remote Host')
        await p2.locator('button[title="Remove Server…"]').click()
        await p2.locator('.dialog .btn.primary', { hasText: 'Remove' }).click()
      }, () => {
        if (!id) return
        rmSync(join(process.env.HOME, 'Library', 'Application Support', 'PyTechie', 'remote-interpreters', id), { recursive: true, force: true })
        rmSync(join(process.env.HOME, 'Library', 'Caches', 'PyTechie', 'remote-libs', id), { recursive: true, force: true })
      })
    } finally {
      try { execFileSync('docker', ['rm', '-f', box], { stdio: 'ignore' }) } catch { /* gone */ }
      try { execFileSync('docker', ['rmi', image], { stdio: 'ignore' }) } catch { /* in use or gone */ }
    }
  })
if (dockerUp && !hadPythonImage) try { execFileSync('docker', ['rmi', 'python:3.12-slim'], { stdio: 'ignore' }) } catch { /* in use */ }

await step('Diagrams: class diagram of a file (click a class to its source), FastAPI dependency graph', async () => {
  const shapes = 'from dataclasses import dataclass\n\n\n@dataclass\nclass Point:\n    x: float\n    y: float\n\n\nclass Shape:\n    def area(self) -> float:\n        return 0.0\n\n\nclass Circle(Shape):\n    def __init__(self, center: Point, r: float):\n        self.center = center\n        self.r = r\n'
  const api = 'from fastapi import Depends, FastAPI\n\napp = FastAPI()\n\n\ndef get_db():\n    return None\n\n\ndef get_user(db=Depends(get_db)):\n    return db\n\n\n@app.get("/items")\ndef items(user=Depends(get_user)):\n    return []\n'
  await withProject('pytechie-e2e-diagrams', { 'shapes.py': shapes, 'api.py': api }, async (p2) => {
    await p2.keyboard.press('Shift')
    await p2.keyboard.press('Shift')
    await p2.locator('.palette input').first().fill('shapes.py')
    await p2.locator('.p-item', { hasText: 'shapes.py' }).first().click()
    await p2.locator('.tab .name', { hasText: 'shapes.py' }).waitFor({ timeout: 10000 })
    await act(p2, 'Show Class Diagram')
    const svg = p2.locator('.diagram-svg svg')
    await svg.filter({ hasText: 'Circle' }).waitFor({ timeout: 30000 })
    for (const t of ['Point', 'Shape', 'dataclass', 'center']) if (!(await svg.textContent()).includes(t)) throw new Error(`the class diagram has no ${t}`)
    await p2.locator('.diagram-list .list-row', { hasText: 'Circle' }).waitFor({ timeout: 5000 })
    await p2.screenshot({ path: join(shots, '69-class-diagram.png') })
    // a class in the diagram leads to its source
    await p2.locator('.diagram-svg g.diagram-link', { hasText: 'Point' }).first().click()
    await p2.locator('.tab.on .name', { hasText: 'shapes.py' }).waitFor({ timeout: 10000 })
    await p2.locator('.statusbar', { hasText: '5:1' }).waitFor({ timeout: 5000 })
    // FastAPI: the endpoint and its Depends() chain
    await act(p2, 'Show FastAPI Dependency Graph')
    const graph = p2.locator('.diagram-svg svg').filter({ hasText: 'GET /items' })
    await graph.waitFor({ timeout: 30000 })
    for (const t of ['get_user()', 'get_db()']) if (!(await graph.textContent()).includes(t)) throw new Error(`the dependency graph has no ${t}`)
    await p2.screenshot({ path: join(shots, '70-fastapi-graph.png') })
  })
})

await step('Locate Duplicates: renamed copies found, a copy opened at its lines, two copies compared', async () => {
  const a = 'def order_total(order):\n    total = 0\n    for item in order["items"]:\n        price = item["price"] * item["qty"]\n        if item.get("discount"):\n            price = price - price * item["discount"] / 100\n        total = total + price\n    return round(total, 2)\n'
  const b = '# invoices\n\n\ndef invoice_sum(invoice):\n    amount = 0\n    for line in invoice["lines"]:\n        cost = line["cost"] * line["count"]\n        if line.get("rebate"):\n            cost = cost - cost * line["rebate"] / 10\n        amount = amount + cost\n    return round(amount, 3)\n'
  await withProject('pytechie-e2e-duplicates', { 'orders.py': a, 'invoices.py': b }, async (p2) => {
    await act(p2, 'Locate Duplicates')
    await p2.locator('.dialog', { hasText: 'Locate Duplicates' }).waitFor({ timeout: 5000 })
    await p2.locator('.dialog .btn.primary', { hasText: 'Find' }).click()
    await p2.locator('.dup-group', { hasText: '2 copies · 7 lines' }).waitFor({ timeout: 30000 })
    await p2.locator('.dup-copy', { hasText: 'orders.py:2–8' }).waitFor({ timeout: 5000 })
    // a copy opens at its lines
    await p2.locator('.dup-copy', { hasText: 'invoices.py:5–11' }).click()
    await p2.locator('.tab.on .name', { hasText: 'invoices.py' }).waitFor({ timeout: 10000 })
    await p2.locator('.editor-host .monaco-editor .selected-text').first().waitFor({ timeout: 5000 }) // the copy's lines are selected
    await p2.screenshot({ path: join(shots, '71-duplicates.png') })
    // the other copy compares with the first one (copies are in path order: invoices.py first)
    await p2.locator('.dup-copy', { hasText: 'orders.py:2–8' }).locator('button[title^="Compare with"]').click()
    await p2.locator('.tab.on .name', { hasText: 'invoices.py ↔ orders.py' }).waitFor({ timeout: 10000 })
    await p2.locator('.monaco-diff-editor').first().waitFor({ timeout: 10000 })
  })
})

await step('Spelling: typos marked; Change to, Save to project dictionary, Rename for a name', async () => {
  await withProject('pytechie-e2e-spelling', { 'typo.py': 'def recieve(payload):\n    # send the mesage to the wrold\n    return payload\n' }, async (p2, proj) => {
    const gotoPos = async (pos) => {
      await p2.keyboard.press('Meta+l')
      await p2.locator('.dialog input').fill(pos)
      await p2.keyboard.press('Enter')
      await p2.waitForTimeout(150)
    }
    const quickFix = async (pos, title) => {
      await gotoPos(pos)
      await p2.keyboard.press('Alt+Enter')
      const item = p2.locator('.action-widget .monaco-list-row', { hasText: title }).first()
      await item.waitFor({ timeout: 15000 })
      return item
    }
    await p2.keyboard.press('Shift')
    await p2.keyboard.press('Shift')
    await p2.locator('.palette input').first().fill('typo.py')
    await p2.locator('.p-item', { hasText: 'typo.py' }).first().click()
    await p2.locator('.tab .name', { hasText: 'typo.py' }).waitFor({ timeout: 10000 })
    await p2.locator('.editor-host .monaco-editor').first().click()
    await p2.locator('.editor-host .squiggly-info').first().waitFor({ timeout: 15000 })
    await p2.screenshot({ path: join(shots, '72-spelling.png') })
    // a correction from the spell checker
    await (await quickFix('2:31', "Change to 'world'")).click()
    await p2.locator('.editor-host .view-line', { hasText: 'send the mesage to the world' }).waitFor({ timeout: 10000 })
    // a word kept: saved to the project's dictionary
    await (await quickFix('2:17', "Save 'mesage' to project dictionary")).click()
    const pml = join(proj, 'pytechie-e2e-spelling.pml')
    for (let i = 0; i < 50 && !(existsSync(pml) && readFileSync(pml, 'utf8').includes('mesage')); i++) await p2.waitForTimeout(200)
    if (!readFileSync(pml, 'utf8').includes('mesage')) throw new Error('the word was not saved to the project dictionary')
    // a misspelled name is renamed (its uses follow)
    await quickFix('1:7', "Rename 'recieve'")
    await p2.keyboard.press('Escape')
  })
})

if (hasTool('uv'))
  await step('BDD (behave): ⌘B to a step definition, undefined step → Create Step Definition, Run Feature File', async () => {
    const feature = 'Feature: Cart\n  Scenario: Add items\n    Given the cart has 3 items\n    When I add 2 more\n    Then the cart has 5 items in total\n'
    const steps = 'from behave import given, then\n\n\n@given("the cart has {count:d} items")\ndef step_impl(context, count):\n    context.count = count\n\n\n@then("the cart has {total:d} items in total")\ndef step_impl(context, total):\n    assert context.count == total\n'
    const prepare = (proj) => {
      execFileSync('zsh', ['-lc', 'uv venv -q .venv && uv pip install -q --python .venv/bin/python behave'], { cwd: proj, stdio: 'pipe' })
      mkdirSync(join(proj, 'features', 'steps'), { recursive: true })
      writeFileSync(join(proj, 'features', 'cart.feature'), feature)
      writeFileSync(join(proj, 'features', 'steps', 'cart_steps.py'), steps)
    }
    await withProject('pytechie-e2e-bdd', prepare, async (p2, proj) => {
      const gotoPos = async (pos) => {
        await p2.keyboard.press('Meta+l')
        await p2.locator('.dialog input').fill(pos)
        await p2.keyboard.press('Enter')
        await p2.waitForTimeout(150)
      }
      const openFeature = async () => {
        await p2.keyboard.press('Shift')
        await p2.keyboard.press('Shift')
        await p2.locator('.palette input').first().fill('cart.feature')
        await p2.locator('.p-item', { hasText: 'cart.feature' }).first().click()
        await p2.locator('.tab.on .name', { hasText: 'cart.feature' }).waitFor({ timeout: 10000 })
        await p2.locator('.editor-host .monaco-editor').first().click()
      }
      await openFeature()
      // the When step has no definition yet
      await p2.locator('.editor-host .squiggly-warning').first().waitFor({ timeout: 20000 })
      await p2.screenshot({ path: join(shots, '73-bdd-undefined.png') })
      // ⌘B: from a step to its definition
      await gotoPos('3:11')
      await p2.keyboard.press('Meta+b')
      await p2.locator('.tab.on .name', { hasText: 'cart_steps.py' }).waitFor({ timeout: 15000 })
      // Create Step Definition for the undefined one
      await openFeature()
      await gotoPos('4:11')
      await p2.keyboard.press('Alt+Enter')
      await p2.locator('.action-widget .monaco-list-row', { hasText: 'Create step definition' }).first().click()
      await p2.locator('.tab.on .name', { hasText: 'cart_steps.py' }).waitFor({ timeout: 15000 })
      const stepsFile = join(proj, 'features', 'steps', 'cart_steps.py')
      for (let i = 0; i < 50 && !readFileSync(stepsFile, 'utf8').includes("@when('I add {number:d} more')"); i++) await p2.waitForTimeout(200)
      const written = readFileSync(stepsFile, 'utf8')
      if (!written.includes("@when('I add {number:d} more')") || !written.includes('from behave import given, then, when')) throw new Error(`no stub:\n${written}`)
      await openFeature()
      for (let i = 0; i < 50 && (await p2.locator('.editor-host .squiggly-warning').count()); i++) await p2.waitForTimeout(200)
      if (await p2.locator('.editor-host .squiggly-warning').count()) throw new Error('the step is still marked undefined')
      // Run Feature File runs behave on it (the new step still raises NotImplementedError)
      await act(p2, 'Run Feature File')
      await p2.locator('.output', { hasText: 'NotImplementedError' }).first().waitFor({ timeout: 60000 })
      await p2.screenshot({ path: join(shots, '74-bdd-run.png') })
    })
  })

await step('Structural Search & Replace: len($x$) == 0 found twice, replaced by not $x$', async () => {
  const code = 'def a(items):\n    if len(items) == 0:\n        return None\n    return items[0]\n\n\ndef b(rows):\n    return "empty" if len(rows) == 0 else "rows"\n'
  await withProject('pytechie-e2e-ssr', { 'app.py': code }, async (p2, proj) => {
    await act(p2, 'Search Structurally')
    await p2.locator('.dialog', { hasText: 'Search Structurally' }).waitFor({ timeout: 5000 })
    await p2.locator('.dialog textarea').first().fill('len($x$) == 0')
    await p2.locator('.dialog .btn.primary', { hasText: 'Find' }).click()
    await p2.locator('.panel-head', { hasText: '2 matches in 1 files' }).waitFor({ timeout: 30000 })
    await p2.screenshot({ path: join(shots, '75-structural-search.png') })
    await p2.locator('input[placeholder^="Replace with… ($x$"]').fill('not $x$')
    await p2.locator('.btn', { hasText: 'Replace All' }).click()
    await p2.locator('.toast', { hasText: 'Replaced 2 matches in 1 file' }).waitFor({ timeout: 15000 })
    const after = readFileSync(join(proj, 'app.py'), 'utf8')
    if (!after.includes('    if not items:\n') || !after.includes('return "empty" if not rows else "rows"')) throw new Error(`not replaced:\n${after}`)
  })
})

// watchers the e2e steps allow are removed from the user's settings again
const trustedBefore = async () => page.evaluate(() => window.api.invoke('settings:load').then((s) => s.trustedWatchers ?? []))
const restoreTrusted = async (list) => page.evaluate((l) => window.api.invoke('settings:load').then((s) => window.api.invoke('settings:save', { ...s, trustedWatchers: l })), list)

await step('EditorConfig (indent, trim, final newline), File Watcher on save, Update Copyright', async () => {
  const files = { '.editorconfig': 'root = true\n\n[*.py]\nindent_style = space\nindent_size = 2\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n', 'app.py': 'x = 1\n' }
  const before = await trustedBefore()
  try {
  await withProject('pytechie-e2e-filetools', files, async (p2, proj) => {
    // Settings → Project: a copyright text and a watcher
    await p2.keyboard.press('Meta+,')
    await p2.locator('.settings').waitFor({ timeout: 5000 })
    await p2.locator('.settings-nav .list-row', { hasText: 'Project' }).click()
    await p2.locator('textarea[title="Copyright text"]').fill('Copyright (c) $year $project')
    await p2.locator('.btn', { hasText: 'Add Watcher' }).click() // also takes the focus out of the text: it is saved
    await p2.locator('.watcher-row input[title="Command"]').fill('echo $FileName$ >> watched.log')
    await p2.locator('.watcher-row input[title="Name"]').click() // the command is saved when it loses the focus
    await p2.keyboard.press('Escape')
    const pml = join(proj, 'pytechie-e2e-filetools.pml')
    for (let i = 0; i < 50 && !(existsSync(pml) && readFileSync(pml, 'utf8').includes('watched.log')); i++) await p2.waitForTimeout(200)
    if (!readFileSync(pml, 'utf8').includes('Copyright (c) $year $project')) throw new Error('the copyright text was not saved')
    // EditorConfig: two-space indent; on save trailing whitespace goes and the final newline stays
    await p2.keyboard.press('Shift')
    await p2.keyboard.press('Shift')
    await p2.locator('.palette input').first().fill('app.py')
    await p2.locator('.p-item', { hasText: 'app.py' }).first().click()
    await p2.locator('.tab .name', { hasText: 'app.py' }).waitFor({ timeout: 10000 })
    await p2.locator('.editor-host .monaco-editor').first().click()
    await p2.waitForTimeout(500) // the .editorconfig is read when the file opens
    await p2.keyboard.press('Meta+ArrowDown')
    await p2.keyboard.type('def f():')
    await p2.keyboard.press('Enter')
    await p2.keyboard.type('y = 2   ')
    await p2.keyboard.press('Meta+s')
    const app = join(proj, 'app.py')
    for (let i = 0; i < 50 && !readFileSync(app, 'utf8').includes('y = 2'); i++) await p2.waitForTimeout(200)
    const saved = readFileSync(app, 'utf8')
    if (saved !== 'x = 1\ndef f():\n  y = 2\n') throw new Error(`EditorConfig not applied: ${JSON.stringify(saved)}`)
    // the watcher ran for the saved file
    const log = join(proj, 'watched.log')
    for (let i = 0; i < 50 && !existsSync(log); i++) await p2.waitForTimeout(200)
    if (!existsSync(log) || readFileSync(log, 'utf8').trim() !== 'app.py') throw new Error('the file watcher did not run')
    // Update Copyright puts the header on top
    await act(p2, 'Update Copyright')
    await p2.locator('.toast', { hasText: 'Copyright updated in 1 file' }).waitFor({ timeout: 10000 })
    const withHeader = readFileSync(app, 'utf8')
    if (!withHeader.startsWith(`# Copyright (c) ${new Date().getFullYear()} pytechie-e2e-filetools\n\nx = 1\n`)) throw new Error(`no header: ${JSON.stringify(withHeader)}`)
  })
  } finally {
    await restoreTrusted(before)
  }
})

await step('File Watcher from the project file runs only after the user allows it', async () => {
  const pml = 'pytechie: 1\nname: pytechie-e2e-watchtrust\nfileWatchers:\n  - id: w1\n    name: Echo\n    files: "*.py"\n    command: echo ran >> watched.log\n    enabled: true\n'
  const before = await trustedBefore()
  try {
    await withProject('pytechie-e2e-watchtrust', { 'pytechie-e2e-watchtrust.pml': pml, 'app.py': 'x = 1\n' }, async (p2, proj) => {
      const log = join(proj, 'watched.log')
      const editAndSave = async (text) => {
        await p2.locator('.editor-host .monaco-editor').first().click()
        await p2.keyboard.press('Meta+ArrowDown')
        await p2.keyboard.type(text)
        await p2.keyboard.press('Meta+s')
      }
      await p2.keyboard.press('Shift')
      await p2.keyboard.press('Shift')
      await p2.locator('.palette input').first().fill('app.py')
      await p2.locator('.p-item', { hasText: 'app.py' }).first().click()
      await p2.locator('.tab .name', { hasText: 'app.py' }).waitFor({ timeout: 10000 })
      await editAndSave('y = 2\n')
      const ask = p2.locator('.toast', { hasText: 'Allow the File Watcher “Echo”?' })
      await ask.waitFor({ timeout: 10000 })
      await p2.waitForTimeout(800)
      if (existsSync(log)) throw new Error('the watcher ran before it was allowed')
      await ask.locator('a', { hasText: 'Allow' }).click()
      await p2.waitForTimeout(300)
      await editAndSave('z = 3\n')
      for (let i = 0; i < 50 && !existsSync(log); i++) await p2.waitForTimeout(200)
      if (!existsSync(log)) throw new Error('the allowed watcher did not run')
    })
  } finally {
    await restoreTrusted(before)
  }
})

await step('Merge Requests (GitLab) tool window: lists merge requests through glab, or says what is missing', async () => {
  await openTool(page, 'Merge Requests')
  await page.locator('.panel-head', { hasText: 'Merge Requests' }).waitFor({ timeout: 5000 })
  // without glab (or a GitLab remote) the window explains what to do; with it, the list loads
  await page.locator('.mr-message, .mr-row, .empty:has-text("No open merge requests")').first().waitFor({ timeout: 30000 })
  if (!hasTool('glab') && !(await page.locator('.mr-message', { hasText: 'brew install glab' }).count())) throw new Error('the missing glab CLI is not explained')
  await openTool(page, 'Project')
})

await step('Tasks & Contexts: save / clear / load a context; tasks keep their own open files', async () => {
  await withProject('pytechie-e2e-contexts', { 'a.py': 'a = 1\n', 'b.py': 'b = 2\n' }, async (p2, proj) => {
    const tabs = p2.locator('.tab .name')
    const open = async (name) => {
      await p2.keyboard.press('Shift')
      await p2.keyboard.press('Shift')
      await p2.locator('.palette input').first().fill(name)
      await p2.locator('.p-item', { hasText: name }).first().click()
      await tabs.filter({ hasText: name }).waitFor({ timeout: 10000 })
    }
    const none = async () => { for (let i = 0; i < 50 && (await tabs.count()); i++) await p2.waitForTimeout(100); if (await tabs.count()) throw new Error('tabs are still open') }
    await open('a.py')
    await open('b.py')
    await act(p2, 'Save Context')
    await p2.locator('.dialog input').first().fill('review')
    await p2.locator('.dialog .btn.primary').click()
    await p2.locator('.toast', { hasText: 'Context “review” saved' }).waitFor({ timeout: 5000 })
    await act(p2, 'Clear Context')
    await none()
    await act(p2, 'Load Context')
    await p2.locator('.dialog .btn.primary', { hasText: 'Load' }).click()
    await tabs.filter({ hasText: 'a.py' }).waitFor({ timeout: 10000 })
    await tabs.filter({ hasText: 'b.py' }).waitFor({ timeout: 10000 })
    // tasks: a new task starts clean; switching back brings its files back
    await act(p2, 'Switch Task')
    await p2.locator('.dialog input').first().fill('Fix totals')
    await p2.locator('.dialog .btn.primary', { hasText: 'Switch' }).click()
    await none()
    await open('a.py')
    await act(p2, 'Switch Task')
    await p2.locator('.dialog input').first().fill('Other')
    await p2.locator('.dialog .btn.primary', { hasText: 'Switch' }).click()
    await none()
    await act(p2, 'Switch Task')
    await p2.locator('.dialog select').first().selectOption({ label: 'Fix totals' })
    await p2.locator('.dialog .btn.primary', { hasText: 'Switch' }).click()
    await tabs.filter({ hasText: 'a.py' }).waitFor({ timeout: 10000 })
    if ((await tabs.count()) !== 1) throw new Error(`expected only a.py, got ${await tabs.allTextContents()}`)
    // per user, not in the shared project file
    const ws = readFileSync(join(proj, '.pytechie', 'workspace.json'), 'utf8')
    if (!ws.includes('"review"') || !ws.includes('"Fix totals"')) throw new Error('contexts and tasks were not kept in workspace.json')
    if (/^(contexts|tasks|activeTask):/m.test(readFileSync(join(proj, 'pytechie-e2e-contexts.pml'), 'utf8'))) throw new Error('contexts or tasks leaked into the .pml')
  })
})

await step('MCP server: token and origin checks; tools answer for the open project; a run configuration runs', async () => {
  const saved = await page.evaluate(() => window.api.invoke('settings:load'))
  const st = await page.evaluate(() => window.api.invoke('mcp:configure', true, 0))
  try {
    if (!st.running || !st.url.startsWith('http://127.0.0.1:')) throw new Error(`not running: ${JSON.stringify(st)}`)
    const call = (body, headers = {}) => fetch(st.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${st.token}`, ...headers }, body: JSON.stringify(body) })
    // refused without the token, and from a browser page
    if ((await fetch(st.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })).status !== 401) throw new Error('a request without the token was accepted')
    if ((await call({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'http://example.invalid' })).status !== 403) throw new Error('a browser request was accepted')
    const init = await (await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } })).json()
    if (init.result?.serverInfo?.name !== 'PyTechie' || init.result.protocolVersion !== '2025-06-18') throw new Error(`initialize: ${JSON.stringify(init)}`)
    if ((await call({ jsonrpc: '2.0', method: 'notifications/initialized' })).status !== 202) throw new Error('a notification was not accepted')
    const names = (await (await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools.map((t) => t.name)
    for (const n of ['get_project_info', 'get_file_text', 'find_in_files', 'get_problems', 'run_configuration']) if (!names.includes(n)) throw new Error(`no ${n} tool`)
    let seq = 3
    const tool = async (name, args = {}) => {
      const r = await (await call({ jsonrpc: '2.0', id: seq++, method: 'tools/call', params: { name, arguments: args } })).json()
      return { error: !!r.result.isError, text: r.result.content[0].text }
    }
    const info = JSON.parse((await tool('get_project_info')).text)
    if (info.root !== project) throw new Error(`project: ${info.root}`)
    const text = await tool('get_file_text', { path: 'main.py' })
    if (text.error || !text.text.includes('def area')) throw new Error(`get_file_text: ${text.text.slice(0, 200)}`)
    if (!(await tool('get_file_text', { path: '../../../etc/hosts' })).error) throw new Error('a file outside the project was read')
    // a symbolic link inside the project that leads out of it is refused too
    const link = join(project, 'mcp-escape-link')
    symlinkSync('/etc/hosts', link)
    try {
      if (!(await tool('get_file_text', { path: 'mcp-escape-link' })).error) throw new Error('a symbolic link leading outside the project was followed')
    } finally {
      rmSync(link, { force: true })
    }
    const found = JSON.parse((await tool('find_in_files', { query: 'def area', include: '*.py' })).text)
    if (!found.matches.some((m) => m.path.endsWith('/main.py'))) throw new Error(`find_in_files: ${JSON.stringify(found).slice(0, 300)}`)
    const ran = JSON.parse((await tool('run_configuration', { name: 'pythonpath-check', timeoutSeconds: 60 })).text)
    if (!ran.finished || ran.exitCode !== 0) throw new Error(`run_configuration: ${JSON.stringify(ran).slice(0, 400)}`)
  } finally {
    await page.evaluate(() => window.api.invoke('mcp:configure', false, 0))
    await page.evaluate((s) => window.api.invoke('settings:save', s), saved) // the user's settings as they were
  }
})

await step('Run console: input typed right after the program prompt reaches the program', async () => {
  const ask = join(project, 'ask_email.py')
  writeFileSync(ask, 'email = input("Email: ")\nprint("Hello", email)\n')
  try {
    await page.locator('.tree-row', { hasText: 'ask_email.py' }).first().waitFor({ timeout: 15000 }) // the file index has seen the new file
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    await page.locator('.palette input').first().fill('ask_email.py')
    await page.locator('.p-item', { hasText: 'ask_email.py' }).first().click()
    await page.locator('.tab .name', { hasText: 'ask_email.py' }).waitFor({ timeout: 10000 })
    await page.locator('.run-widget .tb-widget').click()
    await page.locator('.menu-item', { hasText: 'Current File' }).click()
    await page.keyboard.press('Control+r')
    await out().filter({ hasText: 'Email:' }).waitFor({ timeout: 30000 })
    // like a terminal: click the console, type, Enter
    await out().click()
    await page.keyboard.type('dev@example.com')
    await shot('76-run-input.png')
    await page.keyboard.press('Enter')
    await out().filter({ hasText: 'Hello dev@example.com' }).waitFor({ timeout: 15000 })
  } finally {
    await page.locator('.tab .name', { hasText: 'ask_email.py' }).click().catch(() => undefined)
    await act(page, 'Close Tab').catch(() => undefined)
    rmSync(ask, { force: true })
  }
})

await step('Auto save: a changed file is saved once typing stops (no ⌘S)', async () => {
  const st = await page.evaluate(() => window.api.invoke('settings:load'))
  if (st.autoSaveOnChange === false) throw new Error('auto save after changes is turned off in Settings')
  const f = join(project, 'autosave_check.py')
  writeFileSync(f, 'x = 1\n')
  try {
    await page.locator('.tree-row', { hasText: 'autosave_check.py' }).first().waitFor({ timeout: 15000 }) // the file index has seen the new file
    await page.keyboard.press('Shift')
    await page.keyboard.press('Shift')
    await page.locator('.palette input').first().fill('autosave_check.py')
    await page.locator('.p-item', { hasText: 'autosave_check.py' }).first().click()
    await page.locator('.tab .name', { hasText: 'autosave_check.py' }).waitFor({ timeout: 10000 })
    await page.locator('.editor-host .monaco-editor').first().click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('y = 2')
    for (let i = 0; i < 40 && !readFileSync(f, 'utf8').includes('y = 2'); i++) await page.waitForTimeout(150)
    if (!readFileSync(f, 'utf8').includes('y = 2')) throw new Error('the change was not saved automatically')
    await page.locator('.tab', { hasText: 'autosave_check.py' }).locator('.dirty-dot').waitFor({ state: 'detached', timeout: 5000 })
  } finally {
    await act(page, 'Close Tab').catch(() => undefined)
    rmSync(f, { force: true })
  }
})

await step('About PyTechie: product, version, credits and the rajutechie.com link', async () => {
  await act(page, 'About PyTechie')
  const about = page.locator('.dialog', { hasText: 'About PyTechie' })
  await about.locator('.about-credits', { hasText: 'Developed and crafted by Rajkumar Jayakumar' }).waitFor({ timeout: 5000 })
  await about.locator('.about-version', { hasText: /Version \d+\.\d+\.\d+/ }).waitFor({ timeout: 5000 })
  const link = about.locator('a.about-link', { hasText: 'rajutechie.com' })
  if ((await link.getAttribute('href')) !== 'https://rajutechie.com') throw new Error('the copyright link does not lead to rajutechie.com')
  await shot('77-about.png')
  await about.locator('.btn.primary', { hasText: 'OK' }).click()
  await about.waitFor({ state: 'detached', timeout: 5000 })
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
