import type { CoverageFile } from '../../../shared/parse'
import type { LineBreakpoint, RunConfig, TestCaseResult } from '../../../shared/types'
import { askForm } from '../components/dialogs/Ask'
import { basename, invoke, on, relPath, uid } from '../api'
import { errorText, getState, notify, openDialog, setState, showTool, updateProjectCfg, useStore, type RunSession, type StackFrame } from '../store'
import { currentFile, openFile, saveAll } from './editor'
import { addPlot } from './kernel'

const MAX_OUTPUT = 400_000

function appendOutput(id: string, stream: RunSession['output'][number]['stream'], text: string): void {
  setState((s) => ({
    runs: s.runs.map((r) => {
      if (r.id !== id) return r
      const out = r.output.slice()
      const last = out[out.length - 1]
      if (last && last.stream === stream && last.text.length < 20000) out[out.length - 1] = { stream, text: last.text + text }
      else out.push({ stream, text })
      let total = out.reduce((n, c) => n + c.text.length, 0)
      while (total > MAX_OUTPUT && out.length > 1) total -= out.shift()!.text.length
      return { ...r, output: out }
    })
  }))
}

const patchRun = (id: string, patch: Partial<RunSession>): void => setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? { ...r, ...patch } : r)) }))

on<{ id: string; stream: 'stdout' | 'stderr'; text: string }>('run:output', ({ id, stream, text }) => appendOutput(id, stream, text))
on<{ id: string; png: string }>('run:plot', ({ id, png }) => addPlot(png, getState().runs.find((r) => r.id === id)?.name ?? 'Run'))
on<{ id: string; tests: TestCaseResult[] }>('run:tests', ({ id, tests }) => patchRun(id, { tests }))
on<{ id: string; total: number; files: Record<string, CoverageFile> }>('run:coverage', ({ id, total, files }) => {
  setState({ coverage: { runId: id, name: getState().runs.find((r) => r.id === id)?.name ?? 'Run', time: Date.now(), total, files }, showCoverage: true })
  showTool('coverage')
})
on<{ id: string; code: number | null; signal: string | null; duration: number }>('run:exit', ({ id, code, signal, duration }) => {
  const run = getState().runs.find((r) => r.id === id)
  appendOutput(id, 'system', `\nProcess finished with exit code ${code ?? signal}\n`)
  patchRun(id, { status: 'exited', code, duration })
  if (run?.coverage && run.output.some((o) => o.text.includes('No module named coverage')))
    notify('warning', 'coverage.py is not installed in the project interpreter', undefined, [{ label: 'Install coverage', run: () => void import('./python').then((m) => m.installPackages(['coverage'])) }])
  if (run && code && code !== 0 && run.config.type !== 'pytest' && run.output.some((o) => o.stream === 'stderr' && o.text.includes('Traceback'))) {
    notify('error', `${run.name} failed (exit ${code})`, undefined, [{ label: 'Explain with AI', run: () => void import('./ai').then((m) => m.explainRunError(id)) }])
  }
})

export function isTestFile(path: string): boolean {
  const b = basename(path)
  return /^test_.*\.py$/.test(b) || /_test\.py$/.test(b)
}

export function fileConfig(path: string, testName?: string): RunConfig {
  const root = getState().project?.root ?? ''
  const rel = relPath(root, path)
  if (testName || isTestFile(path)) {
    return { id: `file:${path}${testName ?? ''}`, name: testName ? `pytest ${testName}` : `pytest in ${basename(path)}`, type: 'pytest', target: testName ? `${rel}::${testName}` : rel, args: '', env: {}, cwd: '' }
  }
  return { id: `file:${path}`, name: basename(path), type: 'script', target: rel, args: '', env: {}, cwd: '' }
}

export function activeConfig(): RunConfig | null {
  const s = getState()
  const saved = s.cfg.runConfigs.find((c) => c.id === s.cfg.activeRunConfig)
  if (saved) return saved
  const f = currentFile()
  return f && f.endsWith('.py') ? fileConfig(f) : null
}

/** Runs the configuration's "before launch" tasks; false when one of them fails (the launch is cancelled). */
async function beforeLaunch(cfg: RunConfig, depth: number): Promise<boolean> {
  const root = getState().project!.root
  for (const task of cfg.beforeLaunch ?? []) {
    if (task.kind === 'shell') {
      setState({ statusMessage: `Before launch: ${task.command}` })
      const r = await invoke<{ code: number; stdout: string; stderr: string }>('plugins:exec', '/bin/zsh', ['-lc', task.command], { cwd: root, timeout: 600000 }).catch((e) => ({ code: -1, stdout: '', stderr: errorText(e) }))
      setState({ statusMessage: '' })
      if (r.code !== 0) {
        notify('error', `Before-launch command failed (exit ${r.code})`, `${task.command}\n${(r.stderr || r.stdout).trim().slice(-800)}`)
        return false
      }
    } else {
      const other = getState().cfg.runConfigs.find((c) => c.id === task.id)
      if (!other || depth > 4) continue // missing or cyclic chains are skipped
      const code = await runAndWait(other, depth + 1)
      if (code !== 0) {
        notify('error', `Before-launch configuration "${other.name}" failed`, `exit code ${code}`)
        return false
      }
    }
  }
  return true
}

/** Runs a configuration and resolves with its exit code. */
export async function runAndWait(cfg: RunConfig, depth = 0): Promise<number | null> {
  const id = await run(cfg, false, depth)
  if (!id) return -1
  return new Promise((resolve) => {
    const check = (): boolean => {
      const r = getState().runs.find((x) => x.id === id)
      if (r && r.status === 'running') return false
      resolve(r?.code ?? null)
      return true
    }
    if (check()) return
    const unsub = useStore.subscribe(() => check() && unsub())
  })
}

export async function run(cfg: RunConfig | null = activeConfig(), debug = false, depth = 0, opts: { coverage?: boolean } = {}): Promise<string | null> {
  const s = getState()
  if (!cfg) {
    notify('info', 'Nothing to run', 'Open a Python file or create a run configuration.', [{ label: 'Edit Configurations…', run: () => openDialog('runConfigs') }])
    return null
  }
  if (!s.project) return null
  if (cfg.type !== 'shell' && !s.interpreter) {
    notify('warning', 'No Python interpreter configured', 'Select an interpreter before running.', [{ label: 'Configure…', run: () => openDialog('interpreter') }])
    return null
  }
  await saveAll()
  if (cfg.beforeLaunch?.length && !(await beforeLaunch(cfg, depth))) return null
  // folders marked as Sources Root join PYTHONPATH (after the configuration's own entries)
  const roots = (s.cfg.sourceRoots ?? []).map((r) => `${s.project!.root}/${r}`)
  if (roots.length) cfg = { ...cfg, env: { ...cfg.env, PYTHONPATH: [cfg.env.PYTHONPATH, ...roots].filter(Boolean).join(':') } }
  // reuse the tab of a finished run of the same configuration (pinned tabs are kept)
  const coverage = !debug && !!opts.coverage && cfg.type !== 'shell'
  const prev = s.runs.find((r) => r.config.id === cfg.id && r.status === 'exited' && !!r.debug === debug && !!r.coverage === coverage && !r.pinned)
  const id = uid()
  const session: RunSession = { id, name: coverage ? `${cfg.name} (coverage)` : cfg.name, config: cfg, output: [], status: 'running', debug, coverage, startedAt: Date.now() }
  setState((st) => ({ runs: [...st.runs.filter((r) => r !== prev), session], activeRun: id }))
  showTool(debug ? 'debug' : 'run')
  const python = s.interpreter?.path ?? ''
  try {
    if (debug) {
      if (getState().debug.sessionId) await stopDebug()
      setState((st) => ({ debug: { ...st.debug, sessionId: id, status: 'starting', frames: [], activeFrame: undefined } }))
      appendOutput(id, 'system', `Debugging ${cfg.name} with ${s.interpreter?.label}\n`)
      await invoke('dbg:start', id, cfg, python, s.project.root, breakpointsAbs())
      setState((st) => ({ debug: { ...st.debug, status: st.debug.status === 'starting' ? 'running' : st.debug.status } }))
    } else {
      const r = await invoke<{ cmd: string; args: string[] }>('run:start', id, cfg, python, s.project.root, { coverage })
      appendOutput(id, 'system', `${[r.cmd, ...r.args].map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}\n`)
    }
  } catch (e) {
    appendOutput(id, 'stderr', `${errorText(e)}\n`)
    patchRun(id, { status: 'exited', code: -1 })
    if (debug) setState((st) => ({ debug: { ...st.debug, sessionId: null, status: 'idle' } }))
    notify('error', `Could not ${debug ? 'debug' : 'run'} ${cfg.name}`, errorText(e))
  }
  return id
}

export async function stopAll(): Promise<void> {
  for (const r of getState().runs.filter((x) => x.status === 'running')) await stop(r.id)
}

/** Attach the debugger to a program started with `python -m debugpy --listen <port> [--wait-for-client]`. */
export async function attach(): Promise<void> {
  const s = getState()
  if (!s.project) return
  const a = await askForm({ title: 'Attach to debugpy', message: 'Start the program with:  python -m debugpy --listen 5678 --wait-for-client app.py', fields: [{ key: 'host', label: 'Host', value: '127.0.0.1' }, { key: 'port', label: 'Port', value: '5678' }], okLabel: 'Attach' })
  if (!a) return
  const host = String(a.host).trim() || '127.0.0.1'
  const port = Number(a.port)
  if (!port) return void notify('warning', 'Enter the debugpy port')
  if (getState().debug.sessionId) await stopDebug()
  const id = uid()
  const cfg: RunConfig = { id: `attach:${host}:${port}`, name: `Attach ${host}:${port}`, type: 'script', target: '', args: '', env: {}, cwd: '' }
  setState((st) => ({ runs: [...st.runs, { id, name: cfg.name, config: cfg, output: [], status: 'running', debug: true, startedAt: Date.now() }], activeRun: id, debug: { ...st.debug, sessionId: id, status: 'starting', frames: [], activeFrame: undefined } }))
  showTool('debug')
  appendOutput(id, 'system', `Attaching to debugpy at ${host}:${port}\n`)
  try {
    await invoke('dbg:attach', id, host, port, breakpointsAbs())
    setState((st) => ({ debug: { ...st.debug, status: st.debug.status === 'starting' ? 'running' : st.debug.status } }))
  } catch (e) {
    appendOutput(id, 'stderr', `${errorText(e)}\n`)
    patchRun(id, { status: 'exited', code: -1 })
    setState((st) => ({ debug: { ...st.debug, sessionId: null, status: 'idle' } }))
    notify('error', `Could not attach to ${host}:${port}`, errorText(e))
  }
}

export async function stop(id = getState().activeRun): Promise<void> {
  if (!id) return
  const r = getState().runs.find((x) => x.id === id)
  if (r?.debug) await stopDebug()
  else await invoke('run:stop', id)
}

export const rerun = async (id: string): Promise<void> => {
  const r = getState().runs.find((x) => x.id === id)
  if (r?.config.id.startsWith('attach:')) return attach()
  if (r) await run(r.config, !!r.debug, 0, { coverage: r.coverage })
}

export function sendInput(id: string, text: string): void {
  appendOutput(id, 'input', text)
  const r = getState().runs.find((x) => x.id === id)
  if (r?.debug) return // debuggee stdin is not connected in internal console mode
  void invoke('run:input', id, text)
}

// --- breakpoints ---------------------------------------------------------------------------
export function breakpointsAbs(): Record<string, LineBreakpoint[]> {
  return getState().debug.muted ? {} : getState().cfg.breakpoints
}

/** Sends the current breakpoints of these files (all when omitted) to the running debugger. */
export async function pushBreakpoints(files?: string[]): Promise<void> {
  const d = getState().debug
  if (!d.sessionId) return
  const bps = getState().cfg.breakpoints
  for (const f of files ?? [...new Set([...Object.keys(bps), ...pushedFiles])]) {
    await invoke('dbg:setBreakpoints', d.sessionId, f, d.muted ? [] : (bps[f] ?? [])).catch(() => undefined)
    pushedFiles.add(f)
  }
}
const pushedFiles = new Set<string>()

/** Creates, updates (props) or removes (null) the breakpoint on a line. */
export async function setBreakpoint(path: string, line: number, props: Partial<LineBreakpoint> | null): Promise<void> {
  const bps = { ...getState().cfg.breakpoints }
  const list = bps[path] ?? []
  const cur = list.find((b) => b.line === line)
  bps[path] = props === null ? list.filter((b) => b.line !== line) : [...list.filter((b) => b.line !== line), { ...cur, ...props, line }].sort((a, b) => a.line - b.line)
  if (!bps[path].length) delete bps[path]
  await updateProjectCfg({ breakpoints: bps })
  await pushBreakpoints([path])
}

export async function toggleBreakpoint(path: string, line: number, condition?: string): Promise<void> {
  const exists = (getState().cfg.breakpoints[path] ?? []).some((b) => b.line === line)
  await setBreakpoint(path, line, exists && condition === undefined ? null : { condition: condition || undefined })
}

/** Breakpoint properties: condition, log message (a logpoint never suspends), hit count, enabled. */
export async function editBreakpoint(path: string, line: number): Promise<void> {
  const cur = (getState().cfg.breakpoints[path] ?? []).find((b) => b.line === line)
  const r = await askForm({
    title: `Breakpoint · ${basename(path)}:${line}`,
    fields: [
      { key: 'condition', label: 'Condition (suspend only when true)', value: cur?.condition ?? '', placeholder: 'epoch > 5 and loss < 0.1' },
      { key: 'logMessage', label: 'Log message — evaluates {expressions} and continues without suspending', value: cur?.logMessage ?? '', placeholder: 'loss={loss:.4f} at step {step}' },
      { key: 'hitCondition', label: 'Hit count (e.g. 10, >= 5, % 3)', value: cur?.hitCondition ?? '', placeholder: '' }
    ],
    checks: [{ key: 'enabled', label: 'Enabled', value: cur?.enabled !== false }],
    okLabel: cur ? 'Update' : 'Add Breakpoint',
    width: 500
  })
  if (!r) return
  const str = (k: string): string | undefined => (String(r[k]).trim() || undefined)
  await setBreakpoint(path, line, { condition: str('condition'), logMessage: str('logMessage'), hitCondition: str('hitCondition'), enabled: r.enabled ? undefined : false })
}

export async function toggleMute(): Promise<void> {
  setState((s) => ({ debug: { ...s.debug, muted: !s.debug.muted } }))
  await pushBreakpoints()
  notify('info', getState().debug.muted ? 'Breakpoints muted' : 'Breakpoints active')
}

let tempBreakpoint: { path: string; line: number } | null = null

/** Continue until the caret line (a one-shot breakpoint that is removed when execution stops). */
export async function runToCursor(path: string, line: number): Promise<void> {
  const d = getState().debug
  if (!d.sessionId || d.status !== 'stopped') return void notify('info', 'Run to Cursor works while the debugger is paused')
  tempBreakpoint = { path, line }
  const keep = d.muted ? [] : (getState().cfg.breakpoints[path] ?? []).filter((b) => b.line !== line)
  await invoke('dbg:setBreakpoints', d.sessionId, path, [...keep, { line }])
  await step('continue')
}

/** Choose which call on the current line to step into (debugpy stepInTargets). */
export async function smartStepInto(): Promise<void> {
  const d = getState().debug
  if (d.status !== 'stopped' || d.activeFrame === undefined) return
  try {
    const r = await dbgRequest<{ targets?: Array<{ id: number; label: string }> }>('stepInTargets', { frameId: d.activeFrame })
    const targets = r.targets ?? []
    if (targets.length <= 1) return void (await (targets[0] ? stepIntoTarget(targets[0].id) : step('stepIn')))
    const a = await askForm({ title: 'Smart Step Into', fields: [{ key: 't', label: 'Step into', type: 'select', options: targets.map((t) => ({ value: String(t.id), label: t.label })), value: String(targets[0].id) }], okLabel: 'Step Into' })
    if (a) await stepIntoTarget(Number(a.t))
  } catch (e) {
    notify('error', 'Smart Step Into', errorText(e))
  }
}
async function stepIntoTarget(targetId: number): Promise<void> {
  await dbgRequest('stepIn', { threadId: getState().debug.threadId ?? 1, targetId })
  setState((s) => ({ debug: { ...s.debug, status: 'running', frames: [], activeFrame: undefined } }))
}

export async function selectThread(threadId: number): Promise<void> {
  setState((s) => ({ debug: { ...s.debug, threadId } }))
  await loadFrames(threadId).catch((e) => notify('error', 'Threads', errorText(e)))
}

export async function setVariable(parentRef: number, name: string, value: string): Promise<string> {
  const r = await dbgRequest<{ value: string }>('setVariable', { variablesReference: parentRef, name, value })
  setState((s) => ({ debug: { ...s.debug, rev: (s.debug.rev ?? 0) + 1 } }))
  return r.value
}

/** Locals of a frame (for inline values in the editor). */
export async function frameLocals(frameId: number): Promise<DapVariable[]> {
  const sc = await scopes(frameId)
  const local = sc.find((s) => /local/i.test(s.name)) ?? sc[0]
  if (!local) return []
  return (await variables(local.variablesReference)).filter((v) => !/^(special|function|class) variables$/.test(v.name))
}

// --- debugger ------------------------------------------------------------------------------
export const dbgRequest = <T = Record<string, unknown>>(command: string, args: Record<string, unknown> = {}): Promise<T> => {
  const sid = getState().debug.sessionId
  if (!sid) return Promise.reject(new Error('Not debugging'))
  return invoke<T>('dbg:request', sid, command, args)
}

async function loadFrames(threadId: number): Promise<void> {
  const st = await dbgRequest<{ stackFrames: Array<{ id: number; name: string; line: number; column: number; source?: { path?: string } }> }>('stackTrace', { threadId, startFrame: 0, levels: 60 })
  const frames: StackFrame[] = st.stackFrames.map((f) => ({ id: f.id, name: f.name, path: f.source?.path, line: f.line, column: f.column }))
  setState((s) => ({ debug: { ...s.debug, frames, activeFrame: frames[0]?.id } }))
  const top = frames.find((f) => f.path)
  if (top?.path) void openFile(top.path, { line: top.line, column: 1 })
}

on<{ session: string; event: string; body: Record<string, unknown> }>('dbg:event', ({ session, event, body }) => {
  if (session !== getState().debug.sessionId && event !== 'output') return
  switch (event) {
    case 'output': {
      const cat = String(body.category ?? 'console')
      if (cat === 'telemetry') return
      appendOutput(session, cat === 'stderr' ? 'stderr' : cat === 'stdout' ? 'stdout' : 'system', String(body.output ?? ''))
      break
    }
    case 'stopped': {
      const threadId = Number(body.threadId ?? 1)
      setState((s) => ({ debug: { ...s.debug, status: 'stopped', threadId, stopReason: String(body.reason ?? ''), exception: body.reason === 'exception' ? String(body.text ?? body.description ?? '') : undefined } }))
      showTool('debug')
      void loadFrames(threadId).catch((e) => appendOutput(session, 'stderr', errorText(e) + '\n'))
      void dbgRequest<{ threads?: Array<{ id: number; name: string }> }>('threads').then((r) => setState((s) => ({ debug: { ...s.debug, threads: r.threads ?? [] } }))).catch(() => undefined)
      if (tempBreakpoint) {
        // the one-shot "run to cursor" breakpoint is gone once execution stops anywhere
        const t = tempBreakpoint
        tempBreakpoint = null
        void pushBreakpoints([t.path])
      }
      break
    }
    case 'continued':
      setState((s) => ({ debug: { ...s.debug, status: 'running', frames: [], activeFrame: undefined } }))
      break
    case 'exited':
      appendOutput(session, 'system', `\nProcess finished with exit code ${body.exitCode}\n`)
      patchRun(session, { code: Number(body.exitCode) })
      break
    case 'terminated':
    case 'adapterExited':
      patchRun(session, { status: 'exited', duration: Date.now() - (getState().runs.find((r) => r.id === session)?.startedAt ?? Date.now()) })
      setState((s) => (s.debug.sessionId === session ? { debug: { ...s.debug, sessionId: null, status: 'idle', frames: [], activeFrame: undefined } } : s))
      if (event === 'terminated') void invoke('dbg:stop', session).catch(() => undefined)
      break
  }
})

export async function stopDebug(): Promise<void> {
  const sid = getState().debug.sessionId
  if (!sid) return
  await invoke('dbg:stop', sid).catch(() => undefined)
  patchRun(sid, { status: 'exited' })
  setState((s) => ({ debug: { ...s.debug, sessionId: null, status: 'idle', frames: [], activeFrame: undefined } }))
}

export async function step(kind: 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause'): Promise<void> {
  const d = getState().debug
  if (!d.sessionId) return
  try {
    await dbgRequest(kind, { threadId: d.threadId ?? 1 })
    if (kind !== 'pause') setState((s) => ({ debug: { ...s.debug, status: 'running', frames: [], activeFrame: undefined } }))
  } catch (e) {
    notify('error', 'Debugger', errorText(e))
  }
}

export interface DapVariable {
  name: string
  value: string
  type?: string
  variablesReference: number
}

export async function scopes(frameId: number): Promise<Array<{ name: string; variablesReference: number }>> {
  const r = await dbgRequest<{ scopes: Array<{ name: string; variablesReference: number }> }>('scopes', { frameId })
  return r.scopes
}

export async function variables(ref: number): Promise<DapVariable[]> {
  const r = await dbgRequest<{ variables: DapVariable[] }>('variables', { variablesReference: ref })
  return r.variables
}

export async function evaluate(expression: string, context: 'repl' | 'watch' | 'hover' = 'repl'): Promise<DapVariable> {
  const frameId = getState().debug.activeFrame
  const r = await dbgRequest<{ result: string; type?: string; variablesReference: number }>('evaluate', { expression, frameId, context })
  return { name: expression, value: r.result, type: r.type, variablesReference: r.variablesReference }
}

export function selectFrame(f: StackFrame): void {
  setState((s) => ({ debug: { ...s.debug, activeFrame: f.id } }))
  if (f.path) void openFile(f.path, { line: f.line, column: 1 })
}
