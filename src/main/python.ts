import { existsSync, readdirSync, realpathSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import type { Diagnostic, Interpreter, PackageIndex } from '../shared/types'
import { execRemote, runRemote, sq } from './remote'
import { localPython, remoteInterpreterInfo, remoteInterpretersFor, remoteSpecFor } from './remoteInterp'
import { userDir } from './settings'
import { envExe, envPython, isMac, isWin } from './platform'
import { appResource, emit, runProc, pythonEnv, shellEnv, which } from './util'

const HOME = homedir()
// Pinned to the versions the helper and tests were verified with; bump TOOLS_VERSION when changing them.
const TOOLS_VERSION = 3
const TOOLS_PACKAGES = ['jedi==0.20.1', 'ruff==0.17.6', 'debugpy==1.8.22']

export const toolsDir = (): string => join(userDir(), 'tools-venv')
export const toolsPython = (): string => envPython(toolsDir())
export const ruffBin = (): string | null => {
  const p = envExe(toolsDir(), 'ruff')
  return existsSync(p) ? p : which('ruff')
}

function globDir(dir: string, sub: string): string[] {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir).map((d) => join(dir, d, sub)).filter(existsSync)
  } catch {
    return []
  }
}

function candidates(projectRoot?: string): Array<{ path: string; hint?: Interpreter['kind'] }> {
  const c: Array<{ path: string; hint?: Interpreter['kind'] }> = []
  if (projectRoot) for (const d of ['.venv', 'venv', 'env', '.env']) c.push({ path: envPython(join(projectRoot, d)), hint: 'venv' })
  for (const dir of (shellEnv().PATH ?? '').split(delimiter))
    for (const n of isWin ? ['python.exe', 'python3.exe'] : ['python3', 'python']) if (dir) c.push({ path: join(dir, n) })
  const condaRoots = ['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge'].map((b) => join(HOME, b))
  if (isWin) {
    const local = process.env.LOCALAPPDATA ?? join(HOME, 'AppData', 'Local')
    const roaming = process.env.APPDATA ?? join(HOME, 'AppData', 'Roaming')
    // python.org installers, per user and for all users. Not C:\: any user may create folders there, so a planted
    // C:\Python3x would be run when versions are probed; old C:\PythonXY installs are registered, so `py -0p` finds them
    for (const dir of [join(local, 'Programs', 'Python'), process.env.ProgramFiles ?? 'C:\\Program Files']) {
      if (!existsSync(dir)) continue
      for (const d of readdirSync(dir)) if (/^python3\d*(-32|-arm64)?$/i.test(d)) c.push({ path: join(dir, d, 'python.exe'), hint: 'system' })
    }
    for (const p of globDir(join(HOME, '.pyenv', 'pyenv-win', 'versions'), 'python.exe')) c.push({ path: p, hint: 'pyenv' })
    condaRoots.push(join(process.env.ProgramData ?? 'C:\\ProgramData', 'miniconda3'), join(process.env.ProgramData ?? 'C:\\ProgramData', 'anaconda3'))
    for (const root of condaRoots) {
      c.push({ path: join(root, 'python.exe'), hint: 'conda' })
      for (const p of globDir(join(root, 'envs'), 'python.exe')) c.push({ path: p, hint: 'conda' })
    }
    for (const p of globDir(join(roaming, 'uv', 'python'), 'python.exe')) c.push({ path: p, hint: 'uv' })
    for (const p of globDir(join(HOME, '.virtualenvs'), join('Scripts', 'python.exe'))) c.push({ path: p, hint: 'venv' })
    return c
  }
  if (isMac) {
    for (const d of ['/opt/homebrew/bin', '/usr/local/bin'])
      if (existsSync(d)) for (const f of readdirSync(d)) if (/^python3(\.\d+)?$/.test(f)) c.push({ path: join(d, f), hint: 'homebrew' })
    for (const p of globDir('/Library/Frameworks/Python.framework/Versions', 'bin/python3')) c.push({ path: p, hint: 'system' })
    condaRoots.push(join(HOME, 'opt/miniconda3'), join(HOME, 'opt/anaconda3'), '/opt/homebrew/Caskroom/miniconda/base', '/opt/homebrew/Caskroom/miniforge/base')
  } else {
    // Linux: the distribution's versioned interpreters, and a Homebrew-on-Linux prefix when there is one
    for (const d of ['/usr/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'])
      if (existsSync(d)) for (const f of readdirSync(d)) if (/^python3(\.\d+)?$/.test(f)) c.push({ path: join(d, f), hint: d.includes('linuxbrew') ? 'homebrew' : 'system' })
    condaRoots.push('/opt/conda', '/opt/miniconda3', '/opt/anaconda3')
  }
  for (const p of globDir(join(HOME, '.pyenv/versions'), 'bin/python')) c.push({ path: p, hint: 'pyenv' })
  for (const root of condaRoots) {
    c.push({ path: join(root, 'bin', 'python'), hint: 'conda' })
    for (const p of globDir(join(root, 'envs'), 'bin/python')) c.push({ path: p, hint: 'conda' })
  }
  for (const p of globDir(join(HOME, '.local/share/uv/python'), 'bin/python3')) c.push({ path: p, hint: 'uv' })
  for (const p of globDir(join(HOME, '.virtualenvs'), 'bin/python')) c.push({ path: p, hint: 'venv' })
  c.push({ path: '/usr/bin/python3', hint: 'system' })
  return c
}

/** Windows: the interpreters the Python launcher knows (`py -0p`), which covers Store and custom installs. */
async function pyLauncher(): Promise<Array<{ path: string; hint?: Interpreter['kind'] }>> {
  if (!isWin) return []
  const py = which('py')
  if (!py) return []
  const r = await runProc(py, ['-0p'], { timeout: 8000 })
  return r.stdout.split(/\r?\n/).map((l) => /([A-Za-z]:\\.+?python[w]?\.exe)\s*$/i.exec(l.trim())?.[1]).filter((p): p is string => !!p).map((path) => ({ path, hint: 'system' as const }))
}

const INFO_SCRIPT = 'import sys,json;print(json.dumps([sys.version.split()[0],sys.prefix,sys.base_prefix]))'

/** Environments the project's own tool manages (Poetry, Pipenv, Hatch), found through that tool. */
async function managedEnvs(projectRoot: string): Promise<Array<{ path: string; hint: Interpreter['kind'] }>> {
  const read = (f: string): string => {
    try {
      return readFileSync(join(projectRoot, f), 'utf8')
    } catch {
      return ''
    }
  }
  const pyproject = read('pyproject.toml')
  const ask = async (tool: string, args: string[]): Promise<string[]> => {
    const bin = which(tool)
    if (!bin) return []
    const r = await runProc(bin, args, { cwd: projectRoot, timeout: 20000 })
    return r.code === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => isAbsolute(l)) : []
  }
  const [poetry, pipenv, hatch] = await Promise.all([
    /\[tool\.poetry\]/.test(pyproject) || existsSync(join(projectRoot, 'poetry.lock')) ? ask('poetry', ['env', 'info', '--path']) : Promise.resolve([]),
    existsSync(join(projectRoot, 'Pipfile')) ? ask('pipenv', ['--venv']) : Promise.resolve([]),
    /\[tool\.hatch/.test(pyproject) || existsSync(join(projectRoot, 'hatch.toml')) ? ask('hatch', ['env', 'find', 'default']) : Promise.resolve([])
  ])
  return [
    ...poetry.map((p) => ({ path: envPython(p), hint: 'poetry' as const })),
    ...pipenv.map((p) => ({ path: envPython(p), hint: 'pipenv' as const })),
    ...hatch.map((p) => ({ path: envPython(p), hint: 'hatch' as const }))
  ]
}

export async function interpreterInfo(path: string, hint?: Interpreter['kind']): Promise<Interpreter | null> {
  // a container interpreter: what was found when it was added (Docker may not be running now)
  const remote = remoteInterpreterInfo(path)
  if (remote) return remote
  if (!existsSync(path)) return null
  const r = await runProc(path, ['-c', INFO_SCRIPT], { timeout: 8000 })
  if (r.code !== 0) return null
  try {
    const [version, prefix, base] = JSON.parse(r.stdout.trim().split('\n').pop()!) as string[]
    let kind: Interpreter['kind'] = hint ?? 'system'
    if (existsSync(join(prefix, 'conda-meta'))) kind = 'conda'
    else if (prefix !== base && (hint === 'poetry' || hint === 'pipenv' || hint === 'hatch')) kind = hint
    else if (prefix !== base) kind = existsSync(join(prefix, 'pyvenv.cfg')) && readFileSync(join(prefix, 'pyvenv.cfg'), 'utf8').includes('uv =') ? 'uv' : 'venv'
    else if (prefix.includes('.pyenv')) kind = 'pyenv'
    else if (prefix.includes('homebrew') || prefix.includes('Cellar')) kind = 'homebrew'
    else if (/[\\/]uv[\\/]python/.test(prefix)) kind = 'uv'
    const managed = kind === 'poetry' || kind === 'pipenv' || kind === 'hatch'
    const envName = kind === 'venv' || kind === 'uv' || kind === 'conda' || managed ? prefix.split(/[\\/]/).slice(-2).join('/') : ''
    return { path, version, kind, prefix, label: `Python ${version}${envName ? ` (${managed ? `${kind}: ` : ''}${envName})` : ''}` }
  } catch {
    return null
  }
}

export async function discoverInterpreters(projectRoot?: string): Promise<Interpreter[]> {
  const seen = new Map<string, { path: string; hint?: Interpreter['kind'] }>()
  // the project's Poetry / Pipenv / Hatch environment first, so its tool label wins over plain "venv"
  for (const c of [...(projectRoot ? await managedEnvs(projectRoot) : []), ...candidates(projectRoot), ...(await pyLauncher())]) {
    if (!existsSync(c.path)) continue
    let real: string
    try {
      real = realpathSync(c.path)
    } catch {
      continue
    }
    // venv pythons symlink to their base interpreter: dedupe by the venv path, not the real path
    const key = c.hint === 'venv' || /[\\/]envs[\\/]/.test(c.path) || existsSync(join(c.path, '..', '..', 'pyvenv.cfg')) ? (isWin ? c.path.toLowerCase() : c.path) : isWin ? real.toLowerCase() : real
    if (!seen.has(key)) seen.set(key, c)
  }
  const infos = await Promise.all([...seen.values()].map((c) => interpreterInfo(c.path, c.hint)))
  const out = [...infos.filter((x): x is Interpreter => !!x), ...remoteInterpretersFor(projectRoot)]
  const order = { poetry: 0, pipenv: 0, hatch: 0, venv: 1, uv: 2, conda: 3, docker: 3, compose: 3, ssh: 3, pyenv: 4, homebrew: 5, system: 6 }
  return out.sort((a, b) => order[a.kind] - order[b.kind] || b.version.localeCompare(a.version, undefined, { numeric: true }))
}

let bestPython: Promise<string | null> | null = null

/**
 * Newest system Python ≥3.9. Cached: discovery starts one process per interpreter, and the code
 * insight helper asks on every request until the tools venv exists (forever if offline).
 * shortcut: a Python installed while the app runs is picked up after a restart.
 */
export function bestSystemPython(): Promise<string | null> {
  bestPython ??= discoverInterpreters().then((list) => {
    const ok = list.filter((i) => i.kind !== 'venv' && i.kind !== 'conda' && Number(i.version.split('.')[1]) >= 9)
    return ok.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0]?.path ?? null
  })
  return bestPython
}

// --- environments -----------------------------------------------------------------------
export async function createEnv(
  wc: Electron.WebContents,
  opts: { tool: 'venv' | 'uv' | 'conda' | 'poetry' | 'pipenv' | 'hatch'; base: string; location: string; pythonVersion?: string; root?: string; inProject?: boolean }
): Promise<string> {
  const log = (s: string): void => emit(wc, 'python:log', s)
  let r
  if (opts.tool === 'poetry' || opts.tool === 'pipenv' || opts.tool === 'hatch') return createManagedEnv(wc, opts.tool, opts.base, opts.root ?? '', !!opts.inProject)
  if (opts.tool === 'uv') {
    const uv = which('uv')
    if (!uv) throw new Error('uv is not installed. Install it with: curl -LsSf https://astral.sh/uv/install.sh | sh')
    log(`$ uv venv ${opts.location}\n`)
    r = await runProc(uv, ['venv', opts.location, '--seed', '--python', opts.pythonVersion || opts.base], { onData: log })
  } else if (opts.tool === 'conda') {
    const conda = which('conda') ?? which('mamba')
    if (!conda) throw new Error('conda was not found on PATH')
    log(`$ conda create -y -p ${opts.location} python=${opts.pythonVersion || '3.12'}\n`)
    r = await runProc(conda, ['create', '-y', '-p', opts.location, `python=${opts.pythonVersion || '3.12'}`, 'pip'], { onData: log })
  } else {
    log(`$ ${opts.base} -m venv ${opts.location}\n`)
    r = await runProc(opts.base, ['-m', 'venv', opts.location], { onData: log })
  }
  if (r.code !== 0) throw new Error(r.stderr || `environment creation failed (${r.code})`)
  const py = envPython(opts.location)
  if (!existsSync(py)) throw new Error(`no interpreter at ${py}`)
  log('✔ Environment ready\n')
  return py
}

/**
 * Poetry / Pipenv / Hatch create and own their environment; PyTechie asks the tool where it is.
 * `inProject` keeps it in <project>/.venv (POETRY_VIRTUALENVS_IN_PROJECT / PIPENV_VENV_IN_PROJECT).
 */
async function createManagedEnv(wc: Electron.WebContents, tool: 'poetry' | 'pipenv' | 'hatch', base: string, root: string, inProject: boolean): Promise<string> {
  const log = (s: string): void => emit(wc, 'python:log', s)
  const bin = which(tool)
  if (!bin) throw new Error(`${tool} is not installed (e.g. pipx install ${tool})`)
  if (!root) throw new Error('Open a project first')
  const env = { ...shellEnv(), ...(inProject ? { POETRY_VIRTUALENVS_IN_PROJECT: 'true', PIPENV_VENV_IN_PROJECT: '1' } : {}) }
  const step = async (args: string[]): Promise<string> => {
    log(`$ ${tool} ${args.join(' ')}\n`)
    const r = await runProc(bin, args, { cwd: root, env, onData: log, timeout: 900000 })
    if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `${tool} ${args[0]} failed (${r.code})`)
    return r.stdout
  }
  let where: string
  if (tool === 'poetry') {
    if (!existsSync(join(root, 'pyproject.toml'))) await step(['init', '--no-interaction'])
    await step(['env', 'use', base])
    await step(['install', '--no-root'])
    where = await step(['env', 'info', '--path'])
  } else if (tool === 'pipenv') {
    await step(['--python', base])
    where = await step(['--venv'])
  } else {
    await step(['env', 'create'])
    where = await step(['env', 'find', 'default'])
  }
  const prefix = where.split(/\r?\n/).map((l) => l.trim()).filter((l) => isAbsolute(l)).pop()
  const py = prefix ? envPython(prefix) : ''
  if (!py || !existsSync(py)) throw new Error(`${tool} did not report an environment`)
  log('✔ Environment ready\n')
  return py
}

// --- packages -----------------------------------------------------------------------------
export interface PkgInfo {
  name: string
  version: string
  latest?: string
}

async function pipArgs(python: string): Promise<{ cmd: string; pre: string[] }> {
  const remote = !!remoteSpecFor(python)
  const hasPip = (await runProc(python, ['-m', 'pip', '--version'], { timeout: remote ? 120000 : 15000 })).code === 0
  if (hasPip) return { cmd: python, pre: ['-m', 'pip'] }
  if (remote) throw new Error('pip is not available in the container (or Docker is not running)')
  const uv = which('uv')
  if (uv) return { cmd: uv, pre: ['pip'] }
  throw new Error('pip is not available for this interpreter (and uv was not found)')
}

/** pip on the server of an SSH interpreter; output is streamed to `log` when given. */
async function sshPip(python: string, args: string[], log?: (s: string) => void): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const spec = remoteSpecFor(python)!
  const line = `exec ${[spec.python, '-m', 'pip', ...args, '--disable-pip-version-check'].map(sq).join(' ')}`
  if (!log) return runRemote(spec.serverConfig!, line)
  const p = await execRemote(spec.serverConfig!, line)
  p.stdout.on('data', (d: Buffer) => log(d.toString()))
  p.stderr.on('data', (d: Buffer) => log(d.toString()))
  return new Promise((resolve) => p.on('close', (code: number | null) => resolve({ code, stdout: '', stderr: '' })))
}

export async function listPackages(python: string, outdated = false): Promise<PkgInfo[]> {
  if (remoteSpecFor(python)?.serverConfig) {
    const r = await sshPip(python, ['list', '--format', 'json', ...(outdated ? ['--outdated'] : [])])
    if (r.code !== 0) throw new Error(r.stderr || 'pip list failed on the server')
    const rows = JSON.parse(r.stdout.trim().split('\n').pop() || '[]') as Array<{ name: string; version: string; latest_version?: string }>
    return rows.map((p) => ({ name: p.name, version: p.version, latest: p.latest_version }))
  }
  const { cmd, pre } = await pipArgs(python)
  const isUv = cmd !== python
  const args = [...pre, 'list', '--format', 'json', ...(isUv ? ['--python', python] : ['--disable-pip-version-check'])]
  const r = await runProc(cmd, outdated ? [...args, '--outdated'] : args, { timeout: 120000, env: pythonEnv(python) })
  if (r.code !== 0) throw new Error(r.stderr || 'pip list failed')
  const rows = JSON.parse(r.stdout.trim().split('\n').pop() || '[]') as Array<{ name: string; version: string; latest_version?: string }>
  return rows.map((p) => ({ name: p.name, version: p.version, latest: p.latest_version }))
}

const repoArgs = (index?: PackageIndex): string[] => [
  ...(index?.url ? ['--index-url', index.url] : []),
  ...(index?.extraUrls ?? []).filter(Boolean).flatMap((u) => ['--extra-index-url', u])
]

export async function pip(wc: Electron.WebContents, python: string, action: 'install' | 'uninstall' | 'upgrade', specs: string[], opts: { repos?: PackageIndex; args?: string[] } = {}): Promise<boolean> {
  const ssh = remoteSpecFor(python)?.serverConfig
  if (ssh) {
    const base = action === 'uninstall' ? ['uninstall', '-y'] : ['install', ...(action === 'upgrade' ? ['-U'] : []), ...repoArgs(opts.repos), ...(opts.args ?? [])]
    emit(wc, 'python:log', `$ ssh ${ssh.user}@${ssh.host} pip ${[...base, ...specs].join(' ')}\n`)
    const r = await sshPip(python, [...base, ...specs], (s) => emit(wc, 'python:log', s))
    emit(wc, 'python:log', r.code === 0 ? '✔ Done\n' : `✖ Failed (exit ${r.code})\n`)
    return r.code === 0
  }
  // every run starts a fresh container: a package installed into one would be gone at the next run
  if (remoteSpecFor(python)) throw new Error('The packages of a Docker interpreter come from its image: add them to the Dockerfile (or the requirements it installs) and rebuild the image.')
  const { cmd, pre } = await pipArgs(python)
  const isUv = cmd !== python
  const base = action === 'uninstall' ? ['uninstall', ...(isUv ? [] : ['-y'])] : ['install', ...(action === 'upgrade' ? ['-U'] : []), ...repoArgs(opts.repos), ...(opts.args ?? [])]
  const args = [...pre, ...base, ...(isUv ? ['--python', python] : ['--disable-pip-version-check']), ...specs]
  emit(wc, 'python:log', `$ ${[isUv ? 'uv' : 'pip', ...args.slice(pre.length)].join(' ')}\n`)
  const r = await runProc(cmd, args, { env: pythonEnv(python), onData: (s) => emit(wc, 'python:log', s) })
  missingCache.delete(python)
  emit(wc, 'python:log', r.code === 0 ? '✔ Done\n' : `✖ Failed (exit ${r.code})\n`)
  return r.code === 0
}

/** Versions offered by a (custom) package index: `pip index versions`, newest first. */
export async function indexVersions(python: string, name: string, repos?: PackageIndex, pre = false): Promise<string[]> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`Not a package name: ${name}`)
  const r = await runProc(python, ['-m', 'pip', 'index', 'versions', name, ...repoArgs(repos), ...(pre ? ['--pre'] : []), '--disable-pip-version-check'], { timeout: 60000, env: pythonEnv(python) })
  const m = /Available versions:\s*(.+)/.exec(r.stdout)
  if (r.code !== 0 || !m) throw new Error((r.stderr || r.stdout).trim().split('\n').pop() || `No versions of ${name} found`)
  return m[1].split(',').map((v) => v.trim()).filter(Boolean)
}

export async function pypiInfo(name: string): Promise<unknown> {
  const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`)
  if (!res.ok) throw new Error(`PyPI: ${res.status} for ${name}`)
  const j = (await res.json()) as { info: Record<string, unknown>; releases: Record<string, unknown[]> }
  const versions = Object.keys(j.releases)
    .filter((v) => (j.releases[v] as unknown[]).length)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  return {
    name: j.info.name,
    summary: j.info.summary,
    version: j.info.version,
    homepage: j.info.home_page || (j.info.project_urls as Record<string, string> | null)?.Homepage || j.info.project_url,
    license: j.info.license_expression || j.info.license,
    requiresPython: j.info.requires_python,
    author: j.info.author || j.info.author_email,
    description: String(j.info.description ?? '').slice(0, 20000),
    versions: versions.slice(0, 80)
  }
}

/** PyPI has no JSON search API; parse the public search page (best effort) and fall back to exact lookup. */
export async function pypiSearch(q: string): Promise<Array<{ name: string; version: string; summary: string }>> {
  const out: Array<{ name: string; version: string; summary: string }> = []
  try {
    const res = await fetch(`https://pypi.org/search/?q=${encodeURIComponent(q)}`, { headers: { Accept: 'text/html' } })
    const html = await res.text()
    const re = /package-snippet__name">([^<]+)<\/span>\s*<span class="package-snippet__version">([^<]+)<\/span>[\s\S]*?package-snippet__description">([^<]*)</g
    for (const m of html.matchAll(re)) out.push({ name: m[1].trim(), version: m[2].trim(), summary: m[3].trim() })
  } catch {
    /* fall through */
  }
  if (!out.some((p) => p.name.toLowerCase() === q.toLowerCase())) {
    try {
      const info = (await pypiInfo(q)) as { name: string; version: string; summary: string }
      out.unshift({ name: info.name, version: info.version, summary: info.summary })
    } catch {
      /* not an exact package name */
    }
  }
  return out.slice(0, 40)
}

// --- missing imports ---------------------------------------------------------------------
const missingCache = new Map<string, Map<string, boolean>>()

export type RequirementsSync = { text: string; updated: string[]; missing: string[]; added: string[]; note: string }

/** Sync Python Requirements: version specifiers taken from what the project interpreter has installed. */
export async function syncRequirements(python: string, file: string, op: string, addImports: boolean, root: string): Promise<RequirementsSync> {
  if (!python || !existsSync(python)) throw new Error('Choose a Python interpreter for the project first')
  const r = await runProc(python, [appResource('python', 'pytechie_reqsync.py'), file, op, addImports ? '1' : '0', root], { timeout: 120000, cwd: root, env: pythonEnv(python, {}, root) })
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || 'Could not read the installed packages')
  return JSON.parse(r.stdout.trim().split('\n').pop()!) as RequirementsSync
}

export async function missingModules(python: string, modules: string[], root?: string): Promise<string[]> {
  if (!python || !existsSync(python)) return []
  const cache = missingCache.get(python) ?? new Map<string, boolean>()
  missingCache.set(python, cache)
  const unknown = [...new Set(modules)].filter((m) => !cache.has(m))
  if (unknown.length) {
    const script =
      'import importlib.util,sys,json\nr={}\nfor m in sys.argv[1:]:\n try: r[m]=importlib.util.find_spec(m) is not None\n except Exception: r[m]=True\nprint(json.dumps(r))'
    const r = await runProc(python, ['-c', script, ...unknown], { timeout: 15000, cwd: root, env: pythonEnv(python, {}, root) })
    try {
      const found = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, boolean>
      for (const [m, ok] of Object.entries(found)) cache.set(m, ok)
    } catch {
      return []
    }
  }
  return modules.filter((m) => cache.get(m) === false)
}

// --- PyTechie tools environment (jedi, ruff, debugpy) -------------------------------------
export function toolsStatus(): { ready: boolean; dir: string } {
  try {
    const marker = JSON.parse(readFileSync(join(toolsDir(), 'pytechie-tools.json'), 'utf8')) as { version: number }
    return { ready: marker.version >= TOOLS_VERSION && existsSync(toolsPython()), dir: toolsDir() }
  } catch {
    return { ready: false, dir: toolsDir() }
  }
}

let installing: Promise<boolean> | null = null

export function ensureTools(wc?: Electron.WebContents): Promise<boolean> {
  if (toolsStatus().ready) return Promise.resolve(true)
  if (installing) return installing
  installing = (async () => {
    const log = (s: string): void => emit(wc, 'tools:log', s)
    const base = await bestSystemPython()
    if (!base) {
      log(`✖ No Python 3.9+ found. Install Python from python.org${isWin ? ' (tick "Add python.exe to PATH")' : isMac ? ' or Homebrew' : ' or your distribution (python3 and python3-venv)'}.\n`)
      return false
    }
    mkdirSync(userDir(), { recursive: true })
    if (!existsSync(toolsPython())) {
      log(`Creating PyTechie tools environment with ${base}…\n`)
      const r = await runProc(base, ['-m', 'venv', toolsDir()], { onData: log })
      if (r.code !== 0) return false
    }
    log(`Installing ${TOOLS_PACKAGES.join(', ')}…\n`)
    const r = await runProc(toolsPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', '-U', ...TOOLS_PACKAGES], { onData: log })
    if (r.code !== 0) {
      log('✖ Tool installation failed. Code insight will run in basic mode.\n')
      return false
    }
    writeFileSync(join(toolsDir(), 'pytechie-tools.json'), JSON.stringify({ version: TOOLS_VERSION, packages: TOOLS_PACKAGES }))
    log('✔ Tools ready\n')
    emit(wc, 'tools:ready', true)
    return true
  })().finally(() => {
    installing = null
  })
  return installing
}

// --- Ruff ---------------------------------------------------------------------------------
interface RuffMsg {
  code: string | null
  message: string
  location: { row: number; column: number }
  end_location: { row: number; column: number }
  fix: unknown
  url?: string
  filename?: string
}

function ruffArgs(select: string): string[] {
  return select.trim() ? ['--select', select.trim()] : []
}

export async function ruffLint(path: string, content: string, select = ''): Promise<Diagnostic[]> {
  const ruff = ruffBin()
  if (!ruff) return []
  const r = await runProc(ruff, ['check', '--output-format=json', '--no-fix', '--exit-zero', ...ruffArgs(select), '--stdin-filename', path, '-'], {
    input: content,
    timeout: 20000
  })
  try {
    return (JSON.parse(r.stdout || '[]') as RuffMsg[]).map((m) => ({
      line: m.location.row,
      column: m.location.column,
      endLine: m.end_location.row,
      endColumn: m.end_location.column,
      message: m.message,
      code: m.code ?? undefined,
      severity: !m.code || m.code.startsWith('E9') || m.code === 'F821' || m.code === 'F822' ? 'error' : 'warning',
      source: 'ruff',
      fixable: !!m.fix,
      url: m.url
    }))
  } catch {
    return []
  }
}

// --- type checkers (installed into PyTechie's tools environment on first use) ----------------------
export type TypeChecker = 'mypy' | 'pyright' | 'ty'
const CHECKER_PKG: Record<TypeChecker, string> = { mypy: 'mypy', pyright: 'basedpyright', ty: 'ty' }
const checkerBin = (c: 'pyright' | 'ty'): string => envExe(toolsDir(), c === 'pyright' ? 'basedpyright' : 'ty')

async function ensureChecker(wc: Electron.WebContents, c: TypeChecker): Promise<void> {
  const present = c === 'mypy' ? (await runProc(toolsPython(), ['-c', 'import mypy'], { timeout: 20000 })).code === 0 : existsSync(checkerBin(c))
  if (present) return
  emit(wc, 'tools:log', `Installing ${CHECKER_PKG[c]} into PyTechie tools…\n`)
  const r = await runProc(toolsPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', CHECKER_PKG[c]], { timeout: 600000, onData: (s) => emit(wc, 'tools:log', s) })
  if (r.code !== 0) throw new Error(`Could not install ${CHECKER_PKG[c]}: ${r.stderr.trim().split('\n').pop()}`)
}

const SKIP_DIRS = '(^|/)(\\.venv|venv|env|node_modules|build|dist|__pycache__|\\.git)/'

/** Runs a type checker on files (or the whole project) against the project interpreter. */
export async function typeCheck(wc: Electron.WebContents, c: TypeChecker, root: string, pythonPath: string, paths: string[]): Promise<Array<Diagnostic & { path: string }>> {
  await ensureChecker(wc, c)
  const python = localPython(pythonPath) // checkers read the interpreter's files: none for a container interpreter
  const targets = paths.length ? paths : [root]
  const abs = (f: string): string => (isAbsolute(f) ? f : join(root, f))
  const sev = (s: string): Diagnostic['severity'] => (s === 'error' ? 'error' : s === 'warning' ? 'warning' : 'info')
  if (c === 'mypy') {
    const r = await runProc(toolsPython(), ['-m', 'mypy', ...(python ? ['--python-executable', python] : []), '-O', 'json', '--no-error-summary', '--show-column-numbers', '--show-error-end', '--hide-error-context', '--exclude', SKIP_DIRS, ...targets], { cwd: root, timeout: 300000 })
    return r.stdout
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as { file: string; line: number; column: number; end_line?: number; end_column?: number; message: string; hint: string | null; code: string | null; severity: string })
      .map((m) => ({
        path: abs(m.file),
        line: m.line,
        column: m.column + 1, // mypy columns are 0-based
        endLine: m.end_line ?? m.line,
        endColumn: (m.end_column ?? m.column + 1) + 1,
        message: m.hint ? `${m.message}\n${m.hint}` : m.message,
        code: m.code ?? undefined,
        severity: sev(m.severity),
        source: 'mypy'
      }))
  }
  if (c === 'pyright') {
    const r = await runProc(checkerBin('pyright'), ['--outputjson', ...(python ? ['--pythonpath', python] : []), ...targets], { cwd: root, timeout: 300000 })
    const out = JSON.parse(r.stdout || '{}') as { generalDiagnostics?: Array<{ file: string; severity: string; message: string; rule?: string; range: { start: { line: number; character: number }; end: { line: number; character: number } } }> }
    return (out.generalDiagnostics ?? []).map((d) => ({
      path: abs(d.file),
      line: d.range.start.line + 1,
      column: d.range.start.character + 1,
      endLine: d.range.end.line + 1,
      endColumn: d.range.end.character + 1,
      message: d.message,
      code: d.rule,
      severity: sev(d.severity),
      source: 'pyright'
    }))
  }
  const r = await runProc(checkerBin('ty'), ['check', '--output-format', 'concise', ...(python ? ['--python', python] : []), ...targets], { cwd: root, timeout: 300000 })
  const out: Array<Diagnostic & { path: string }> = []
  for (const l of r.stdout.split('\n')) {
    const m = /^(.+?):(\d+):(\d+): (error|warning|info)\[([\w-]+)\] (.*)$/.exec(l)
    if (m) out.push({ path: abs(m[1]), line: Number(m[2]), column: Number(m[3]), endLine: Number(m[2]), endColumn: Number(m[3]) + 1, message: m[6], code: m[5], severity: sev(m[4]), source: 'ty' })
  }
  return out
}

export async function ruffProject(root: string, select = ''): Promise<Array<Diagnostic & { path: string }>> {
  const ruff = ruffBin()
  if (!ruff) return []
  const r = await runProc(ruff, ['check', '--output-format=json', '--no-fix', '--exit-zero', ...ruffArgs(select), root], { timeout: 120000, cwd: root })
  try {
    return (JSON.parse(r.stdout || '[]') as RuffMsg[]).map((m) => ({
      path: m.filename ?? '',
      line: m.location.row,
      column: m.location.column,
      endLine: m.end_location.row,
      endColumn: m.end_location.column,
      message: m.message,
      code: m.code ?? undefined,
      severity: !m.code || m.code.startsWith('E9') ? 'error' : 'warning',
      source: 'ruff',
      fixable: !!m.fix
    }))
  } catch {
    return []
  }
}

export async function ruffFormat(path: string, content: string): Promise<string> {
  const ruff = ruffBin()
  if (!ruff) throw new Error('Ruff is not installed yet (PyTechie tools are still being set up)')
  const r = await runProc(ruff, ['format', '--stdin-filename', path, '-'], { input: content, timeout: 20000 })
  if (r.code !== 0) throw new Error(r.stderr.trim() || 'ruff format failed (syntax error?)')
  return r.stdout
}

export async function ruffFix(path: string, content: string, select = '', organizeImports = false): Promise<string> {
  const ruff = ruffBin()
  if (!ruff) throw new Error('Ruff is not installed yet')
  const sel = organizeImports ? ['--select', 'I'] : ruffArgs(select)
  const r = await runProc(ruff, ['check', '--fix-only', '--exit-zero', ...sel, '--stdin-filename', path, '-'], { input: content, timeout: 20000 })
  // empty output is a valid result (the fix removed everything), so only fall back on failure
  return r.code === 0 ? r.stdout : content
}

export const handlers = {
  'python:discover': (_e: IpcMainInvokeEvent, root?: string) => discoverInterpreters(root),
  // with the project: a Poetry / Pipenv / Hatch environment keeps its tool's label
  'python:info': async (_e: IpcMainInvokeEvent, path: string, projectRoot?: string) =>
    interpreterInfo(path, projectRoot ? (await managedEnvs(projectRoot)).find((m) => m.path === path)?.hint : undefined),
  'python:createEnv': (e: IpcMainInvokeEvent, opts: Parameters<typeof createEnv>[1]) => createEnv(e.sender, opts),
  'python:packages': (_e: IpcMainInvokeEvent, python: string, outdated?: boolean) => listPackages(python, outdated),
  'python:pip': (e: IpcMainInvokeEvent, python: string, action: 'install' | 'uninstall' | 'upgrade', specs: string[], opts?: { repos?: PackageIndex; args?: string[] }) => pip(e.sender, python, action, specs, opts),
  'python:indexVersions': (_e: IpcMainInvokeEvent, python: string, name: string, repos?: PackageIndex, pre?: boolean) => indexVersions(python, name, repos, pre),
  'python:pypiInfo': (_e: IpcMainInvokeEvent, name: string) => pypiInfo(name),
  'python:pypiSearch': (_e: IpcMainInvokeEvent, q: string) => pypiSearch(q),
  'python:missing': (_e: IpcMainInvokeEvent, python: string, modules: string[], root?: string) => missingModules(python, modules, root),
  'python:syncRequirements': (_e: IpcMainInvokeEvent, python: string, file: string, op: string, addImports: boolean, root: string) => syncRequirements(python, file, op, addImports, root),
  'python:hasUv': () => !!which('uv'),
  'python:envTools': () => ({ uv: !!which('uv'), conda: !!(which('conda') ?? which('mamba')), poetry: !!which('poetry'), pipenv: !!which('pipenv'), hatch: !!which('hatch') }),
  'tools:status': () => toolsStatus(),
  'tools:ensure': (e: IpcMainInvokeEvent) => ensureTools(e.sender),
  'ruff:lint': (_e: IpcMainInvokeEvent, path: string, content: string, select?: string) => ruffLint(path, content, select),
  'ruff:project': (_e: IpcMainInvokeEvent, root: string, select?: string) => ruffProject(root, select),
  'typecheck:run': (e: IpcMainInvokeEvent, checker: TypeChecker, root: string, python: string, paths: string[]) => typeCheck(e.sender, checker, root, python, paths),
  'ruff:format': (_e: IpcMainInvokeEvent, path: string, content: string) => ruffFormat(path, content),
  'ruff:fix': (_e: IpcMainInvokeEvent, path: string, content: string, select?: string, organize?: boolean) => ruffFix(path, content, select, organize)
}
