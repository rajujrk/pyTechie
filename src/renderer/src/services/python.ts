import * as monaco from 'monaco-editor'
import { pipName } from '../../../shared/parse'
import type { Diagnostic, Interpreter } from '../../../shared/types'
import { basename, invoke } from '../api'
import { errorText, getState, notify, setState, updateProjectCfg, type Outline } from '../store'
import { languageFor, modelFor } from './editor'
import { consoleKernel } from './kernel'

export async function loadInterpreters(): Promise<Interpreter[]> {
  const list = await invoke<Interpreter[]>('python:discover', getState().project?.root)
  setState({ interpreters: list })
  return list
}

export async function selectInterpreter(path: string | null, persist = true): Promise<void> {
  if (!path) {
    setState({ interpreter: null })
    if (persist) await updateProjectCfg({ interpreter: undefined })
    return
  }
  const info = await invoke<Interpreter | null>('python:info', path, getState().project?.root)
  if (!info) {
    notify('error', 'Invalid Python interpreter', path)
    return
  }
  const changed = getState().interpreter?.path !== info.path
  setState({ interpreter: info })
  if (persist) await updateProjectCfg({ interpreter: info.path })
  if (changed) {
    void invoke('insight:restart')
    if (consoleKernel.status !== 'stopped') void consoleKernel.restart()
    for (const p of Object.keys(getState().outlines)) scheduleAnalysis(p)
  }
}

/** Pick the project's interpreter: saved one, else a project-local venv. */
export async function initProjectInterpreter(): Promise<void> {
  const { cfg, project } = getState()
  let saved = cfg.interpreter
  if (cfg.remoteInterpreters?.length && project) {
    // Docker interpreters: their launchers are written per machine, so the saved one is followed by its id
    const paths = await invoke<Record<string, string>>('remote:ensure', cfg.remoteInterpreters, project.root, cfg.deployment?.servers ?? []).catch(() => ({}) as Record<string, string>)
    const id = /\/remote-interpreters\/([^/]+)\/bin\/python$/.exec(saved ?? '')?.[1]
    if (id && paths[id]) saved = paths[id]
  }
  if (saved) {
    const info = await invoke<Interpreter | null>('python:info', saved, getState().project?.root)
    if (info) {
      setState({ interpreter: info })
      void loadInterpreters()
      return
    }
  }
  const list = await loadInterpreters()
  const root = getState().project?.root ?? ''
  const local = list.find((i) => i.path.startsWith(root + '/'))
  if (local) await selectInterpreter(local.path)
}

// --- live analysis -------------------------------------------------------------------------
const timers = new Map<string, ReturnType<typeof setTimeout>>()

export function scheduleAnalysis(path: string, delay = 500): void {
  if (languageFor(path) !== 'python') return
  clearTimeout(timers.get(path))
  timers.set(path, setTimeout(() => void analyze(path), delay))
}

const SEV = { error: monaco.MarkerSeverity.Error, warning: monaco.MarkerSeverity.Warning, info: monaco.MarkerSeverity.Info }

async function analyze(path: string): Promise<void> {
  const model = modelFor(path)
  if (!model || model.isDisposed()) return
  const s = getState()
  const src = model.getValue()
  const version = model.getVersionId()
  const [outline, lint, imports] = await Promise.all([
    invoke<Outline>('insight:request', 'outline', { source: src }).catch(() => null),
    s.toolsReady ? invoke<Diagnostic[]>('ruff:lint', path, src, s.settings?.ruffSelect ?? '').catch(() => []) : Promise.resolve([] as Diagnostic[]),
    invoke<Array<{ module: string; line: number; column: number; endColumn: number }>>('insight:request', 'imports', { source: src }).catch(() => [])
  ])
  if (model.isDisposed() || model.getVersionId() !== version) return
  const diags: Diagnostic[] = [...lint]
  if (outline?.error && !lint.some((d) => d.severity === 'error' && d.line === outline.error!.line)) {
    diags.push({ line: outline.error.line, column: outline.error.column + 1, endLine: outline.error.line, endColumn: outline.error.column + 2, message: `SyntaxError: ${outline.error.message}`, severity: 'error', source: 'syntax' })
  }
  const missing = s.interpreter ? await invoke<string[]>('python:missing', s.interpreter.path, imports.map((i) => i.module), s.project?.root).catch(() => []) : []
  const localModules = new Set(Object.keys(getState().outlines).map((p) => basename(p).replace(/\.py$/, '')))
  for (const imp of imports) {
    if (!missing.includes(imp.module) || localModules.has(imp.module)) continue
    diags.push({ line: imp.line, column: imp.column + 1, endLine: imp.line, endColumn: imp.endColumn + 1, message: `Package '${pipName(imp.module)}' is not installed in ${s.interpreter?.label}`, code: imp.module, severity: 'warning', source: 'imports' })
  }
  const bySource = new Map<string, monaco.editor.IMarkerData[]>([['ruff', []], ['syntax', []], ['imports', []]])
  for (const d of diags) {
    bySource.get(d.source)?.push({
      startLineNumber: d.line,
      startColumn: d.column,
      endLineNumber: d.endLine,
      endColumn: Math.max(d.endColumn, d.column + 1),
      message: d.message,
      severity: SEV[d.severity],
      source: d.source,
      code: d.code ? (d.url ? { value: d.code, target: monaco.Uri.parse(d.url) } : d.code) : undefined
    })
  }
  for (const [owner, markers] of bySource) monaco.editor.setModelMarkers(model, owner, markers)
  setState((st) => ({
    diagnostics: { ...st.diagnostics, [path]: diags },
    outlines: outline ? { ...st.outlines, [path]: outline } : st.outlines
  }))
}

// --- type checking ---------------------------------------------------------------------------
/** Runs the configured type checker on one file: editor markers (owner "typecheck") + Problems. */
export async function typeCheckFile(path: string, explicit = false): Promise<void> {
  const s = getState()
  const checker = s.settings?.typeChecker ?? 'off'
  if (!path.endsWith('.py') || !s.project) return
  if (checker === 'off') {
    if (explicit) notify('info', 'No type checker selected', 'Choose mypy, basedpyright or ty in Settings → Tools.')
    return
  }
  try {
    const all = await invoke<Array<Diagnostic & { path: string }>>('typecheck:run', checker, s.project.root, s.interpreter?.path ?? '', [path])
    const mine = all.filter((d) => d.path === path).map(({ path: _p, ...d }) => d)
    const model = modelFor(path)
    if (model)
      monaco.editor.setModelMarkers(model, 'typecheck', mine.map((d) => ({ startLineNumber: d.line, startColumn: d.column, endLineNumber: d.endLine, endColumn: Math.max(d.endColumn, d.column + 1), message: d.message, severity: SEV[d.severity], source: d.source, code: d.code })))
    setState((st) => ({ typeDiagnostics: { ...st.typeDiagnostics, [path]: mine } }))
    if (explicit) notify(mine.length ? 'warning' : 'success', mine.length ? `${checker}: ${mine.length} problem${mine.length > 1 ? 's' : ''} in ${basename(path)}` : `${checker}: no problems in ${basename(path)}`)
  } catch (e) {
    notify('error', `${checker} failed`, errorText(e))
  }
}

// --- packages --------------------------------------------------------------------------------
export async function installPackages(specs: string[], action: 'install' | 'uninstall' | 'upgrade' = 'install', args: string[] = []): Promise<boolean> {
  const py = getState().interpreter?.path
  if (!py) {
    notify('warning', 'No interpreter selected', 'Choose a Python interpreter first (status bar → interpreter).')
    return false
  }
  const label = specs.join(', ')
  notify('info', `${action === 'uninstall' ? 'Uninstalling' : 'Installing'} ${label}…`, 'Progress is shown in Python Packages.')
  try {
    const ok = await invoke<boolean>('python:pip', py, action, specs, { repos: getState().cfg.packageIndex, args })
    if (ok) notify('success', `${action === 'uninstall' ? 'Uninstalled' : 'Installed'} ${label}`)
    else notify('error', `pip ${action} failed`, 'See the Python Packages log for details.')
    for (const p of Object.keys(getState().outlines)) scheduleAnalysis(p, 50)
    window.dispatchEvent(new Event('pytechie:packagesChanged'))
    return ok
  } catch (e) {
    notify('error', `pip ${action} failed`, errorText(e))
    return false
  }
}

export async function ensurePackage(module: string, pkg = pipName(module)): Promise<boolean> {
  const py = getState().interpreter?.path
  if (!py) return false
  const missing = await invoke<string[]>('python:missing', py, [module], getState().project?.root)
  if (!missing.length) return true
  const choice = await invoke<number>('dialog:confirm', `'${pkg}' is not installed in the project interpreter.`, `Install ${pkg} into ${getState().interpreter?.label}?`, ['Install', 'Cancel'])
  if (choice !== 0) return false
  return installPackages([pkg])
}
