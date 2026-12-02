import { invoke, joinPath, on, isAbsPath, uriPath } from '../api'
import { getState, useStore } from '../store'
import { getActiveEditor, modelFor, openFile } from './editor'
import { run } from './run'

/** The MCP server's tools (src/main/mcp.ts), answered in this window for its project. Paths are kept inside the
 *  project folder. */
type Args = Record<string, unknown>

function inProject(p: unknown): string {
  const root = getState().project?.root
  if (!root) throw new Error('No project is open in this window')
  const raw = String(p ?? '')
  if (!raw) throw new Error('A path is needed')
  const abs = isAbsPath(raw) ? raw : joinPath(root, raw)
  const parts: string[] = []
  for (const seg of abs.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  const clean = '/' + parts.join('/')
  if (clean !== root && !clean.startsWith(root + '/')) throw new Error(`${raw} is outside the project`)
  return clean
}

const needProject = (): string => {
  const root = getState().project?.root
  if (!root) throw new Error('No project is open in this window')
  return root
}

const TOOLS: Record<string, (a: Args) => unknown> = {
  project_root: () => getState().project?.root ?? null,
  get_project_info: () => {
    const s = getState()
    const root = needProject()
    return {
      root,
      name: s.project!.name,
      interpreter: s.interpreter ? { path: s.interpreter.path, version: s.interpreter.version, label: s.interpreter.label } : null,
      openFiles: s.tabs.filter((t) => t.kind === 'code' || t.kind === 'notebook').map((t) => t.path),
      currentFile: s.tabs.find((t) => t.id === s.activeTab)?.path ?? null,
      gitBranch: s.git.isRepo ? s.git.branch : null,
      runConfigurations: s.cfg.runConfigs.map((c) => c.name)
    }
  },
  get_open_files: () => {
    const s = getState()
    needProject()
    return s.tabs.map((t) => ({ path: t.path, kind: t.kind, unsaved: !!s.dirty[t.path], active: t.id === s.activeTab }))
  },
  get_file_text: async (a) => {
    const p = inProject(a.path)
    const real = await invoke<string>('fs:realInside', needProject(), p) // symbolic links resolved by the main process
    return modelFor(p)?.getValue() ?? (await invoke<string>('fs:readFile', real))
  },
  get_selection: () => {
    const ed = getActiveEditor()
    const model = ed?.getModel()
    const sel = ed?.getSelection()
    if (!ed || !model || !sel) return null
    return { path: uriPath(model.uri), text: model.getValueInRange(sel), startLine: sel.startLineNumber, endLine: sel.endLineNumber }
  },
  get_problems: (a) => {
    const s = getState()
    needProject()
    const only = a.path ? inProject(a.path) : null
    const files = new Set([...Object.keys(s.diagnostics), ...Object.keys(s.typeDiagnostics)])
    return [...files]
      .filter((f) => !only || f === only)
      .flatMap((f) => [...(s.diagnostics[f] ?? []), ...(s.typeDiagnostics[f] ?? [])].map((d) => ({ path: f, line: d.line, column: d.column, severity: d.severity, code: d.code, message: d.message, source: d.source })))
  },
  find_in_files: async (a) => {
    const root = needProject()
    const hits = await invoke<Array<{ path: string; line: number; column: number; text: string }>>('fs:search', root, String(a.query ?? ''), {
      regex: !!a.regex, caseSensitive: !!a.caseSensitive, include: a.include ? String(a.include) : undefined, exclude: getState().cfg.excluded
    })
    return { matches: hits.slice(0, 300).map((h) => ({ path: h.path, line: h.line, column: h.column, text: h.text.trim().slice(0, 300) })), total: hits.length }
  },
  list_run_configurations: () => {
    needProject()
    return getState().cfg.runConfigs.map((c) => ({ name: c.name, type: c.type, target: c.target, args: c.args }))
  },
  run_configuration: async (a) => {
    needProject()
    const cfg = getState().cfg.runConfigs.find((c) => c.name === a.name)
    if (!cfg) throw new Error(`No run configuration is named ${String(a.name)}`)
    const id = await run(cfg)
    if (!id) throw new Error('The run did not start')
    const limit = Math.min(Number(a.timeoutSeconds) || 120, 1800) * 1000
    const session = await new Promise<ReturnType<typeof getState>['runs'][number] | undefined>((resolve) => {
      const done = (): boolean => getState().runs.find((r) => r.id === id)?.status !== 'running'
      if (done()) return resolve(getState().runs.find((r) => r.id === id))
      const timer = setTimeout(() => {
        unsub()
        resolve(getState().runs.find((r) => r.id === id))
      }, limit)
      const unsub = useStore.subscribe(() => {
        if (!done()) return
        clearTimeout(timer)
        unsub()
        resolve(getState().runs.find((r) => r.id === id))
      })
    })
    const output = (session?.output ?? []).map((c) => c.text).join('')
    return { finished: session?.status === 'exited', exitCode: session?.code ?? null, output: output.length > 20000 ? '…' + output.slice(-20000) : output }
  },
  open_file: async (a) => {
    const p = inProject(a.path)
    await invoke('fs:realInside', needProject(), p)
    await openFile(p, a.line ? { line: Number(a.line) } : {})
    return `Opened ${p}`
  }
}

/** Answers the MCP server's tool calls; returns the unsubscribe function. */
export function installMcp(): () => void {
  return on<{ id: string; name: string; args: Args }>('mcp:call', ({ id, name, args }) => {
    void (async () => {
      try {
        const tool = TOOLS[name]
        if (!tool) throw new Error(`Unknown tool: ${name}`)
        await invoke('mcp:result', id, true, await tool(args ?? {}))
      } catch (e) {
        await invoke('mcp:result', id, false, e instanceof Error ? e.message : String(e))
      }
    })()
  })
}
