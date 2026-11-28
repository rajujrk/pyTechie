import { existsSync, readdirSync, realpathSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import type { Diagnostic, Interpreter, PackageIndex } from '../shared/types'
import { userDir } from './settings'
import { emit, runProc, pythonEnv, shellEnv, which } from './util'

const HOME = homedir()
// Pinned to the versions the helper and tests were verified with; bump TOOLS_VERSION when changing them.
const TOOLS_VERSION = 3
const TOOLS_PACKAGES = ['jedi==0.20.1', 'ruff==0.17.6', 'debugpy==1.8.22']

export const toolsDir = (): string => join(userDir(), 'tools-venv')
export const toolsPython = (): string => join(toolsDir(), 'bin', 'python')
export const ruffBin = (): string | null => {
  const p = join(toolsDir(), 'bin', 'ruff')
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
  if (projectRoot) for (const d of ['.venv', 'venv', 'env', '.env']) c.push({ path: join(projectRoot, d, 'bin', 'python'), hint: 'venv' })
  for (const dir of (shellEnv().PATH ?? '').split(':'))
    for (const n of ['python3', 'python']) c.push({ path: join(dir, n) })
  for (const d of ['/opt/homebrew/bin', '/usr/local/bin'])
    if (existsSync(d)) for (const f of readdirSync(d)) if (/^python3(\.\d+)?$/.test(f)) c.push({ path: join(d, f), hint: 'homebrew' })
  for (const p of globDir('/Library/Frameworks/Python.framework/Versions', 'bin/python3')) c.push({ path: p, hint: 'system' })
  for (const p of globDir(join(HOME, '.pyenv/versions'), 'bin/python')) c.push({ path: p, hint: 'pyenv' })
  for (const base of ['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge', 'opt/miniconda3', 'opt/anaconda3']) {
    const root = join(HOME, base)
    c.push({ path: join(root, 'bin', 'python'), hint: 'conda' })
    for (const p of globDir(join(root, 'envs'), 'bin/python')) c.push({ path: p, hint: 'conda' })
  }
  for (const root of ['/opt/homebrew/Caskroom/miniconda/base', '/opt/homebrew/Caskroom/miniforge/base']) {
    c.push({ path: join(root, 'bin', 'python'), hint: 'conda' })
    for (const p of globDir(join(root, 'envs'), 'bin/python')) c.push({ path: p, hint: 'conda' })
  }
  for (const p of globDir(join(HOME, '.local/share/uv/python'), 'bin/python3')) c.push({ path: p, hint: 'uv' })
  for (const p of globDir(join(HOME, '.virtualenvs'), 'bin/python')) c.push({ path: p, hint: 'venv' })
  c.push({ path: '/usr/bin/python3', hint: 'system' })
  return c
}

const INFO_SCRIPT = 'import sys,json;print(json.dumps([sys.version.split()[0],sys.prefix,sys.base_prefix]))'

export async function interpreterInfo(path: string, hint?: Interpreter['kind']): Promise<Interpreter | null> {
  if (!existsSync(path)) return null
  const r = await runProc(path, ['-c', INFO_SCRIPT], { timeout: 8000 })
  if (r.code !== 0) return null
  try {
    const [version, prefix, base] = JSON.parse(r.stdout.trim().split('\n').pop()!) as string[]
    let kind: Interpreter['kind'] = hint ?? 'system'
    if (existsSync(join(prefix, 'conda-meta'))) kind = 'conda'
    else if (prefix !== base) kind = existsSync(join(prefix, 'pyvenv.cfg')) && readFileSync(join(prefix, 'pyvenv.cfg'), 'utf8').includes('uv =') ? 'uv' : 'venv'
    else if (prefix.includes('.pyenv')) kind = 'pyenv'
    else if (prefix.includes('homebrew') || prefix.includes('Cellar')) kind = 'homebrew'
    else if (prefix.includes('/uv/python')) kind = 'uv'
    const envName = kind === 'venv' || kind === 'uv' || kind === 'conda' ? prefix.split('/').slice(-2).join('/') : ''
    return { path, version, kind, prefix, label: `Python ${version}${envName ? ` (${envName})` : ''}` }
  } catch {
    return null
  }
}

export async function discoverInterpreters(projectRoot?: string): Promise<Interpreter[]> {
  const seen = new Map<string, { path: string; hint?: Interpreter['kind'] }>()
  for (const c of candidates(projectRoot)) {
    if (!existsSync(c.path)) continue
    let real: string
    try {
      real = realpathSync(c.path)
    } catch {
      continue
    }
    // venv pythons symlink to their base interpreter: dedupe by the venv path, not the real path
    const key = c.hint === 'venv' || c.path.includes('/envs/') || existsSync(join(c.path, '..', '..', 'pyvenv.cfg')) ? c.path : real
    if (!seen.has(key)) seen.set(key, c)
  }
  const infos = await Promise.all([...seen.values()].map((c) => interpreterInfo(c.path, c.hint)))
  const out = infos.filter((x): x is Interpreter => !!x)
  const order = { venv: 0, uv: 1, conda: 2, pyenv: 3, homebrew: 4, system: 5 }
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
  opts: { tool: 'venv' | 'uv' | 'conda'; base: string; location: string; pythonVersion?: string }
): Promise<string> {
  const log = (s: string): void => emit(wc, 'python:log', s)
  let r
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
  const py = join(opts.location, 'bin', 'python')
  if (!existsSync(py)) throw new Error(`no interpreter at ${py}`)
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
  const hasPip = (await runProc(python, ['-m', 'pip', '--version'], { timeout: 15000 })).code === 0
  if (hasPip) return { cmd: python, pre: ['-m', 'pip'] }
  const uv = which('uv')
  if (uv) return { cmd: uv, pre: ['pip'] }
  throw new Error('pip is not available for this interpreter (and uv was not found)')
}

export async function listPackages(python: string, outdated = false): Promise<PkgInfo[]> {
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
      log('✖ No Python 3.9+ found. Install Python from python.org or Homebrew.\n')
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
  'python:info': (_e: IpcMainInvokeEvent, path: string) => interpreterInfo(path),
  'python:createEnv': (e: IpcMainInvokeEvent, opts: Parameters<typeof createEnv>[1]) => createEnv(e.sender, opts),
  'python:packages': (_e: IpcMainInvokeEvent, python: string, outdated?: boolean) => listPackages(python, outdated),
  'python:pip': (e: IpcMainInvokeEvent, python: string, action: 'install' | 'uninstall' | 'upgrade', specs: string[], opts?: { repos?: PackageIndex; args?: string[] }) => pip(e.sender, python, action, specs, opts),
  'python:indexVersions': (_e: IpcMainInvokeEvent, python: string, name: string, repos?: PackageIndex, pre?: boolean) => indexVersions(python, name, repos, pre),
  'python:pypiInfo': (_e: IpcMainInvokeEvent, name: string) => pypiInfo(name),
  'python:pypiSearch': (_e: IpcMainInvokeEvent, q: string) => pypiSearch(q),
  'python:missing': (_e: IpcMainInvokeEvent, python: string, modules: string[], root?: string) => missingModules(python, modules, root),
  'python:hasUv': () => !!which('uv'),
  'tools:status': () => toolsStatus(),
  'tools:ensure': (e: IpcMainInvokeEvent) => ensureTools(e.sender),
  'ruff:lint': (_e: IpcMainInvokeEvent, path: string, content: string, select?: string) => ruffLint(path, content, select),
  'ruff:project': (_e: IpcMainInvokeEvent, root: string, select?: string) => ruffProject(root, select),
  'ruff:format': (_e: IpcMainInvokeEvent, path: string, content: string) => ruffFormat(path, content),
  'ruff:fix': (_e: IpcMainInvokeEvent, path: string, content: string, select?: string, organize?: boolean) => ruffFix(path, content, select, organize)
}
