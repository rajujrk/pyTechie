import { spawn } from 'node:child_process'
import { connect as netConnect } from 'node:net'
import { isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { splitArgs } from '../shared/parse'
import type { LineBreakpoint, RunConfig } from '../shared/types'
import { toolsPython, toolsStatus } from './python'
import { emit, pythonEnv, runProc } from './util'

type Breakpoints = Record<string, LineBreakpoint[]>

const INIT = { clientID: 'pytechie', clientName: 'PyTechie', adapterID: 'debugpy', pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true, supportsVariableType: true, supportsVariablePaging: true, locale: 'en-us' }

/** Minimal Debug Adapter Protocol client for debugpy. */
class DapSession {
  private out: (b: Buffer) => void
  private close: () => void
  private buf = Buffer.alloc(0)
  private seq = 0
  private pending = new Map<number, { resolve: (b: unknown) => void; reject: (e: Error) => void }>()
  private initialized: Promise<void>
  /** attached to a running process: stopping detaches instead of ending that process */
  attached = false
  private markInitialized!: () => void

  /**
   * Launch: our own debugpy adapter over stdio. Attach: `debugpy.listen()` / `python -m debugpy --listen`
   * already runs an adapter on that port, so the client talks DAP to it directly over TCP.
   */
  constructor(
    private id: string,
    private wc: WebContents,
    adapterAt?: { host: string; port: number }
  ) {
    this.initialized = new Promise((r) => (this.markInitialized = r))
    const ended = (why: string): void => {
      for (const [, p] of this.pending) p.reject(new Error(why))
      this.pending.clear()
      emit(wc, 'dbg:event', { session: id, event: 'adapterExited', body: {} })
      sessions.delete(id)
    }
    if (adapterAt) {
      this.attached = true
      const sock = netConnect(adapterAt.port, adapterAt.host)
      this.out = (b) => void sock.write(b)
      this.close = () => sock.destroy()
      sock.on('data', (d: Buffer) => this.onData(d))
      sock.on('error', (e) => emit(wc, 'dbg:event', { session: id, event: 'output', body: { category: 'stderr', output: `${e.message}\n` } }))
      sock.on('close', () => ended(`connection to debugpy at ${adapterAt.host}:${adapterAt.port} closed`))
    } else {
      const proc = spawn(toolsPython(), ['-m', 'debugpy.adapter'], { env: pythonEnv(undefined) })
      this.out = (b) => void proc.stdin.write(b)
      this.close = () => proc.kill()
      proc.stdout.on('data', (d: Buffer) => this.onData(d))
      proc.stderr.on('data', (d: Buffer) => emit(wc, 'dbg:event', { session: id, event: 'output', body: { category: 'stderr', output: d.toString() } }))
      proc.on('exit', () => ended('debug adapter exited'))
    }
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
    this.out(Buffer.from(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`, 'utf8'))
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
  async attach(host: string, port: number, bps: Breakpoints, redirectOutput = true): Promise<void> {
    await this.request('initialize', INIT)
    const attached = this.request('attach', { name: `Attach ${host}:${port}`, type: 'python', request: 'attach', justMyCode: true, redirectOutput, showReturnValue: true })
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
    this.close()
  }
}

const sessions = new Map<string, DapSession>()
let debugpyDir: string | undefined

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
  'dbg:attach': async (e: IpcMainInvokeEvent, id: string, host: string, port: number, bps: Breakpoints, redirectOutput = true) => {
    const s = new DapSession(id, e.sender, { host, port })
    sessions.set(id, s)
    try {
      await s.attach(host, port, bps, redirectOutput)
    } catch (err) {
      s.kill()
      throw err
    }
  },
  /** site-packages of PyTechie's tools environment, where debugpy lives (added to a console kernel's sys.path) */
  'dbg:debugpyPath': async () => {
    if (!toolsStatus().ready) throw new Error('The debugger (debugpy) is still being installed into PyTechie tools. Try again in a moment.')
    debugpyDir ??= (await runProc(toolsPython(), ['-c', 'import debugpy, os; print(os.path.dirname(os.path.dirname(debugpy.__file__)))'], { timeout: 20000 })).stdout.trim()
    return debugpyDir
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
      await Promise.race([s.request('disconnect', { terminateDebuggee: !s.attached }), new Promise((r) => setTimeout(r, 1500))])
    } finally {
      s.kill()
      sessions.delete(id)
    }
  }
}
