import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { splitArgs } from '../shared/parse'
import type { LineBreakpoint, RunConfig } from '../shared/types'
import { toolsPython, toolsStatus } from './python'
import { emit, pythonEnv } from './util'

type Breakpoints = Record<string, LineBreakpoint[]>

const INIT = { clientID: 'pytechie', clientName: 'PyTechie', adapterID: 'debugpy', pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true, supportsVariableType: true, supportsVariablePaging: true, locale: 'en-us' }

/** Minimal Debug Adapter Protocol client for debugpy. */
class DapSession {
  private proc: ChildProcessWithoutNullStreams
  private buf = Buffer.alloc(0)
  private seq = 0
  private pending = new Map<number, { resolve: (b: unknown) => void; reject: (e: Error) => void }>()
  private initialized: Promise<void>
  private markInitialized!: () => void

  constructor(
    private id: string,
    private wc: WebContents
  ) {
    this.initialized = new Promise((r) => (this.markInitialized = r))
    this.proc = spawn(toolsPython(), ['-m', 'debugpy.adapter'], { env: pythonEnv(undefined) })
    this.proc.stdout.on('data', (d: Buffer) => this.onData(d))
    this.proc.stderr.on('data', (d: Buffer) => emit(wc, 'dbg:event', { session: id, event: 'output', body: { category: 'stderr', output: d.toString() } }))
    this.proc.on('exit', () => {
      for (const [, p] of this.pending) p.reject(new Error('debug adapter exited'))
      this.pending.clear()
      emit(wc, 'dbg:event', { session: id, event: 'adapterExited', body: {} })
      sessions.delete(id)
    })
  }

  private onData(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d])
    for (;;) {
      const headerEnd = this.buf.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const m = /Content-Length: (\d+)/i.exec(this.buf.subarray(0, headerEnd).toString())
      if (!m) {
        this.buf = this.buf.subarray(headerEnd + 4)
        continue
      }
      const len = Number(m[1])
      if (this.buf.length < headerEnd + 4 + len) return
      const body = this.buf.subarray(headerEnd + 4, headerEnd + 4 + len).toString('utf8')
      this.buf = this.buf.subarray(headerEnd + 4 + len)
      this.onMessage(JSON.parse(body))
    }
  }

  private onMessage(msg: { type: string; request_seq?: number; success?: boolean; message?: string; body?: unknown; event?: string; command?: string; seq?: number }): void {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq!)
      if (!p) return
      this.pending.delete(msg.request_seq!)
      if (msg.success) p.resolve(msg.body ?? {})
      else p.reject(new Error(msg.message || `${msg.command} failed`))
    } else if (msg.type === 'event') {
      if (msg.event === 'initialized') this.markInitialized()
      emit(this.wc, 'dbg:event', { session: this.id, event: msg.event, body: msg.body ?? {} })
    } else if (msg.type === 'request') {
      // reverse requests (e.g. runInTerminal) are not supported with internalConsole
      this.write({ type: 'response', request_seq: msg.seq, success: false, command: msg.command, message: 'not supported' })
    }
  }

  private write(obj: Record<string, unknown>): void {
    const json = JSON.stringify({ seq: ++this.seq, ...obj })
    this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`)
  }

  request(command: string, args: unknown = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const seq = this.seq + 1
      this.pending.set(seq, { resolve, reject })
      this.write({ type: 'request', command, arguments: args })
    })
  }

  async start(cfg: RunConfig, python: string, root: string, bps: Breakpoints): Promise<void> {
    await this.request('initialize', INIT)
    const cwd = cfg.cwd ? (isAbsolute(cfg.cwd) ? cfg.cwd : join(root, cfg.cwd)) : root
    const env = pythonEnv(python, { ...cfg.env, PYTHONPATH: root }, root) as Record<string, string>
    const args = splitArgs(cfg.args || '')
    const launch: Record<string, unknown> = {
      name: cfg.name,
      type: 'python',
      request: 'launch',
      python: [cfg.interpreter || python],
      cwd,
      env,
      console: 'internalConsole',
      redirectOutput: true,
      justMyCode: true,
      showReturnValue: true
    }
    if (cfg.type === 'module') Object.assign(launch, { module: cfg.target, args })
    else if (cfg.type === 'pytest') Object.assign(launch, { module: 'pytest', args: [...(cfg.target ? [cfg.target] : []), '-v', '--color=no', ...args] })
    else Object.assign(launch, { program: isAbsolute(cfg.target) ? cfg.target : join(root, cfg.target), args })
    const launched = this.request('launch', launch)
    await this.initialized
    for (const [file, lines] of Object.entries(bps)) await this.setBreakpoints(file, lines)
    await this.request('setExceptionBreakpoints', { filters: ['uncaught'] })
    await this.request('configurationDone')
    await launched
  }

  /** Attach to a program started with `python -m debugpy --listen host:port`. */
  async attach(host: string, port: number, bps: Breakpoints): Promise<void> {
    await this.request('initialize', INIT)
    const attached = this.request('attach', { name: `Attach ${host}:${port}`, type: 'python', request: 'attach', connect: { host, port }, justMyCode: true, redirectOutput: true, showReturnValue: true })
    await this.initialized
    for (const [file, lines] of Object.entries(bps)) await this.setBreakpoints(file, lines)
    await this.request('setExceptionBreakpoints', { filters: ['uncaught'] })
    await this.request('configurationDone')
    await attached
  }

  setBreakpoints(file: string, lines: LineBreakpoint[]): Promise<unknown> {
    const on = lines.filter((b) => b.enabled !== false)
    return this.request('setBreakpoints', {
      source: { path: file },
      breakpoints: on.map((b) => ({ line: b.line, ...(b.condition ? { condition: b.condition } : {}), ...(b.logMessage ? { logMessage: b.logMessage } : {}), ...(b.hitCondition ? { hitCondition: b.hitCondition } : {}) })),
      lines: on.map((b) => b.line)
    })
  }

  kill(): void {
    this.proc.kill()
  }
}

const sessions = new Map<string, DapSession>()

export function stopAll(): void {
  for (const s of sessions.values()) s.kill()
  sessions.clear()
}

export const handlers = {
  'dbg:start': async (e: IpcMainInvokeEvent, id: string, cfg: RunConfig, python: string, root: string, bps: Breakpoints) => {
    if (cfg.type === 'shell') throw new Error('Shell configurations cannot be debugged')
    if (!toolsStatus().ready) throw new Error('The debugger (debugpy) is still being installed into PyTechie tools. Try again in a moment.')
    const s = new DapSession(id, e.sender)
    sessions.set(id, s)
    try {
      await s.start(cfg, python, root, bps)
    } catch (err) {
      s.kill()
      throw err
    }
  },
  'dbg:attach': async (e: IpcMainInvokeEvent, id: string, host: string, port: number, bps: Breakpoints) => {
    if (!toolsStatus().ready) throw new Error('The debugger (debugpy) is still being installed into PyTechie tools. Try again in a moment.')
    const s = new DapSession(id, e.sender)
    sessions.set(id, s)
    try {
      await s.attach(host, port, bps)
    } catch (err) {
      s.kill()
      throw err
    }
  },
  'dbg:request': (_e: IpcMainInvokeEvent, id: string, command: string, args: unknown) => {
    const s = sessions.get(id)
    if (!s) throw new Error('No active debug session')
    return s.request(command, args)
  },
  'dbg:setBreakpoints': (_e: IpcMainInvokeEvent, id: string, file: string, lines: LineBreakpoint[]) =>
    sessions.get(id)?.setBreakpoints(file, lines),
  'dbg:stop': async (_e: IpcMainInvokeEvent, id: string) => {
    const s = sessions.get(id)
    if (!s) return
    try {
      await Promise.race([s.request('disconnect', { terminateDebuggee: true }), new Promise((r) => setTimeout(r, 1500))])
    } finally {
      s.kill()
      sessions.delete(id)
    }
  }
}
