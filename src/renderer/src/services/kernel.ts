import { invoke, on, uid } from '../api'
import { getState, setState, type Variable } from '../store'

export interface KMsg {
  id: number | null
  type: string
  [k: string]: unknown
}

export type MimeBundle = Record<string, string>

export interface ExecHandlers {
  onStream?: (name: string, text: string) => void
  onDisplay?: (data: MimeBundle, plot: boolean) => void
  onResult?: (data: MimeBundle, count: number) => void
  onError?: (ename: string, evalue: string, traceback: string[]) => void
  onInput?: (prompt: string) => Promise<string>
}

type Pending = ExecHandlers & { resolve: (status: 'ok' | 'error') => void }

const clients = new Map<string, KernelClient>()
const cellMap = new Map<string, KernelClient>()

export const kernelForCell = (uri: string): KernelClient | undefined => cellMap.get(uri)
export const bindCell = (uri: string, k: KernelClient): void => {
  cellMap.set(uri, k)
}
export const unbindCell = (uri: string): void => {
  cellMap.delete(uri)
}

on<{ session: string; msg: KMsg }>('kernel:msg', ({ session, msg }) => clients.get(session)?.handle(msg))

export class KernelClient {
  status: 'stopped' | 'starting' | 'idle' | 'busy' = 'stopped'
  pythonVersion = ''
  executable = ''
  lastCount = 0
  private pending = new Map<number, Pending>()
  private orphans = new Map<number, KMsg[]>()
  private listeners = new Set<() => void>()
  private queue: Promise<unknown> = Promise.resolve()
  private lastRid = 0 // newest execution id returned by the main process
  private finished: { id: number; h: Pending } | null = null // last completed execution
  /** a Jupyter server to run on instead of a local kernel (token may be empty: the stored one is used) */
  remote: { url: string; token: string } | null = null

  constructor(
    public id: string,
    public label: string
  ) {
    clients.set(id, this)
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private setStatus(s: KernelClient['status']): void {
    this.status = s
    this.listeners.forEach((l) => l())
  }

  /** a start in progress: execute() waits for it (a kernel over SSH takes seconds to come up) */
  private starting: Promise<void> | null = null

  start(python: string, cwd: string): Promise<void> {
    const p = this.startNow(python, cwd).finally(() => {
      if (this.starting === p) this.starting = null
    })
    this.starting = p
    return p
  }

  private async startNow(python: string, cwd: string): Promise<void> {
    this.setStatus('starting')
    try {
      const r = this.remote
        ? await invoke<{ python: string; executable: string }>('kernel:connectRemote', this.id, this.remote.url, this.remote.token)
        : await invoke<{ python: string; executable: string }>('kernel:start', this.id, python, cwd)
      this.pythonVersion = r.python
      this.executable = r.executable
      this.setStatus('idle')
    } catch (e) {
      this.setStatus('stopped')
      throw e
    }
  }

  async ensure(): Promise<void> {
    if (this.starting) return this.starting
    if (this.status !== 'stopped') return
    const s = getState()
    if (this.remote) return this.start('', s.project?.root ?? '/')
    if (!s.interpreter) throw new Error('No Python interpreter configured. Select one in the status bar.')
    await this.start(s.interpreter.path, s.project?.root ?? '/')
  }

  execute(code: string, h: ExecHandlers = {}): Promise<'ok' | 'error'> {
    const run = async (): Promise<'ok' | 'error'> => {
      await this.ensure()
      this.setStatus('busy')
      const rid = await invoke<number>('kernel:execute', this.id, code)
      this.lastRid = rid
      return new Promise<'ok' | 'error'>((resolve) => {
        this.pending.set(rid, { ...h, resolve })
        const early = this.orphans.get(rid)
        // anything held for this or an older id is now replayed or stale
        for (const id of [...this.orphans.keys()]) if (id <= rid) this.orphans.delete(id)
        early?.forEach((m) => this.handle(m))
      })
    }
    const p = this.queue.then(run, run)
    this.queue = p.catch(() => undefined)
    return p
  }

  handle(msg: KMsg): void {
    if (msg.type === 'exit') {
      for (const [, p] of this.pending) {
        p.onError?.('KernelDied', 'The Python process exited', [])
        p.resolve('error')
      }
      this.pending.clear()
      this.setStatus('stopped')
      return
    }
    // output without a running cell (process stderr, background threads) goes to the newest cell
    const newest = [...this.pending.values()].pop() ?? this.finished?.h
    if (msg.id === null) {
      if (msg.type === 'stream') newest?.onStream?.(String(msg.name ?? 'stderr'), String(msg.text))
      return
    }
    const p = this.pending.get(msg.id) ?? (this.finished?.id === msg.id ? this.finished.h : undefined)
    if (!p) {
      // only hold messages for an execution still being registered (its id is not known yet)
      if (msg.id > this.lastRid) this.orphans.set(msg.id, [...(this.orphans.get(msg.id) ?? []), msg])
      return
    }
    switch (msg.type) {
      case 'stream':
        p.onStream?.(String(msg.name), String(msg.text))
        break
      case 'display': {
        const data = msg.data as MimeBundle
        p.onDisplay?.(data, !!msg.plot)
        if (data['image/png']) addPlot(data['image/png'], this.label)
        break
      }
      case 'result':
        p.onResult?.(msg.data as MimeBundle, Number(msg.execution_count))
        break
      case 'error':
        p.onError?.(String(msg.ename), String(msg.evalue), msg.traceback as string[])
        break
      case 'input_request':
        void (p.onInput?.(String(msg.prompt)) ?? Promise.resolve('')).then((v) => invoke('kernel:input', this.id, v))
        break
      case 'done':
        this.lastCount = Number(msg.execution_count)
        this.pending.delete(msg.id)
        this.finished = { id: msg.id, h: p }
        this.setStatus('idle')
        p.resolve(msg.status === 'ok' ? 'ok' : 'error')
        if (getState().variablesSource === this.id) void refreshVariables(this)
        break
    }
  }

  interrupt(): Promise<unknown> {
    return invoke('kernel:interrupt', this.id)
  }

  async restart(): Promise<void> {
    await invoke('kernel:stop', this.id)
    this.pending.clear()
    this.setStatus('stopped')
    await this.ensure()
    if (getState().variablesSource === this.id) setState({ variables: [] })
  }

  async stop(): Promise<void> {
    await invoke('kernel:stop', this.id)
    this.setStatus('stopped')
  }

  async variables(): Promise<Variable[]> {
    if (this.status === 'stopped') return []
    const r = await invoke<{ vars: Variable[] }>('kernel:variables', this.id)
    return r.vars
  }

  table(name: string, offset: number, limit: number): Promise<{ columns: string[]; dtypes: string[]; rows: string[][]; total: number; stats: Record<string, Record<string, string>> | null }> {
    return invoke('kernel:table', this.id, name, offset, limit)
  }

  async complete(code: string, cursor: number): Promise<Array<{ label: string; kind: string }>> {
    if (this.status === 'stopped' || this.status === 'busy') return []
    const r = await invoke<{ items: Array<{ label: string; kind: string }> }>('kernel:complete', this.id, code, cursor)
    return r.items
  }
}

export function addPlot(png: string, source: string): void {
  setState((s) => ({ plots: [{ id: uid(), src: `data:image/png;base64,${png}`, source, time: Date.now() }, ...s.plots].slice(0, 200) }))
}

export async function refreshVariables(k?: KernelClient): Promise<void> {
  const client = k ?? clients.get(getState().variablesSource)
  if (!client) return
  try {
    setState({ variables: await client.variables() })
  } catch {
    /* kernel busy or gone */
  }
}

export const getKernel = (id: string): KernelClient | undefined => clients.get(id)
export const allKernels = (): KernelClient[] => [...clients.values()]

/** The project-wide Python Console kernel. */
export const consoleKernel = new KernelClient('console', 'Python Console')
