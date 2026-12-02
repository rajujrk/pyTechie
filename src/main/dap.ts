import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, connect as netConnect, type AddressInfo } from 'node:net'
import { isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { splitArgs } from '../shared/parse'
import type { LineBreakpoint, RunConfig } from '../shared/types'
import { CONTAINER_DEBUGPY } from '../shared/remoteShim'
import { toolsPython, toolsStatus } from './python'
import { forwardLocal, remoteOf, sq, syncProject, execRemote } from './remote'
import { debugpyOnServer, remoteSpecFor, writeShim } from './remoteInterp'
import { appResource, emit, pythonEnv, runProc } from './util'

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
  /** the program's own process when PyTechie started it outside the adapter (in a container, on a server) */
  child?: { kill(signal?: 'SIGTERM' | 'SIGKILL'): unknown }
  /** cleanup when the session ends (an SSH port forward) */
  onEnd?: () => void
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
      this.child?.kill('SIGTERM')
      this.onEnd?.()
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
  async attach(host: string, port: number, bps: Breakpoints, redirectOutput = true, pathMappings?: Array<{ localRoot: string; remoteRoot: string }>): Promise<void> {
    await this.request('initialize', INIT)
    const attached = this.request('attach', { name: `Attach ${host}:${port}`, type: 'python', request: 'attach', justMyCode: true, redirectOutput, showReturnValue: true, ...(pathMappings ? { pathMappings } : {}) })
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
    this.child?.kill('SIGTERM')
    this.onEnd?.()
  }
}

const sessions = new Map<string, DapSession>()

/**
 * Debugging with an SSH interpreter: changed files are uploaded, the program starts on the server under
 * debugpy.listen() on a port the server picks, that port is forwarded here over the SSH connection, and the session
 * attaches with the project root mapped to the server's folder.
 */
async function startOverSsh(wc: WebContents, id: string, cfg: RunConfig, python: string, root: string): Promise<{ session: DapSession; port: number; mappings: Array<{ localRoot: string; remoteRoot: string }> }> {
  const spec = remoteSpecFor(python)!
  const server = spec.serverConfig!
  const out = (category: string, output: string): void => emit(wc, 'dbg:event', { session: id, event: 'output', body: { category, output } })
  const local = (t: string): string => t.split(`${server.root}/`).join(`${root}/`)
  out('console', `Uploading changed files to ${server.user}@${server.host}:${server.root}…\n`)
  await syncProject(server, root)
  const dir = await debugpyOnServer(server)
  const remote = (p: string): string => (isAbsolute(p) ? remoteOf(server, root, p) : p)
  const cwd = cfg.cwd ? (isAbsolute(cfg.cwd) ? remote(cfg.cwd) : `${server.root}/${cfg.cwd}`) : server.root
  const args = splitArgs(cfg.args || '')
  const target =
    cfg.type === 'module' ? ['module', cfg.target, ...args]
    : cfg.type === 'pytest' ? ['module', 'pytest', ...(cfg.target ? [cfg.target] : []), '-v', '--color=no', ...args]
    : ['program', isAbsolute(cfg.target) ? remote(cfg.target) : `${server.root}/${cfg.target}`, ...args]
  const env: Record<string, string> = { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', MPLBACKEND: 'Agg', ...cfg.env, PYTHONPATH: [`${dir}/dbg`, server.root, cfg.env.PYTHONPATH].filter(Boolean).join(':') }
  for (const k of Object.keys(env)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`Not an environment variable name: ${k}`)
  const line = `cd ${sq(cwd)} && exec env ${Object.entries(env).map(([k, v]) => sq(`${k}=${v}`)).join(' ')} ${[spec.python, '-u', `${dir}/pytechie_debug_remote.py`, '127.0.0.1:0', ...target].map(sq).join(' ')}`
  const proc = await execRemote(server, line)
  proc.stdout.on('data', (d: Buffer) => out('stdout', local(d.toString())))
  const remotePort = await new Promise<number>((resolve, reject) => {
    let tail = ''
    const timer = setTimeout(() => {
      proc.kill('SIGTERM')
      reject(new Error('The debugger did not start on the server within 2 minutes'))
    }, 120000)
    proc.stderr.on('data', (d: Buffer) => {
      let text = d.toString()
      const m = new RegExp(`${READY} (\\d+)\\n?`).exec(text)
      if (m) {
        clearTimeout(timer)
        text = text.replace(m[0], '')
        resolve(Number(m[1]))
      }
      tail = (tail + text).slice(-3000)
      if (text) out('stderr', local(text))
    })
    proc.on('close', (code: number | null) => {
      clearTimeout(timer)
      reject(new Error(`The program ended (code ${code}) before the debugger started${tail.trim() ? `:\n${tail.trim().split('\n').slice(-6).join('\n')}` : ''}`))
    })
  })
  const fwd = await forwardLocal(server, remotePort)
  const session = new DapSession(id, wc, { host: '127.0.0.1', port: fwd.port })
  session.attached = false
  session.child = proc
  session.onEnd = fwd.close
  return { session, port: fwd.port, mappings: [{ localRoot: root, remoteRoot: server.root }] }
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as AddressInfo
      srv.close(() => resolve(port))
    })
  })

const READY = 'PYTECHIE_DEBUGPY_READY'

/**
 * Debugging with a container interpreter. The adapter that `launch` uses runs on this machine and could not reach a
 * launcher inside the container, so the program starts in the container under debugpy.listen() (with the port
 * published here) and the session attaches to it. The project has the same path in the container: no path mapping.
 */
async function startInContainer(wc: WebContents, id: string, cfg: RunConfig, python: string, root: string): Promise<{ session: DapSession; port: number }> {
  const spec = remoteSpecFor(python)!
  writeShim(spec, spec.root) // debugpy may have been installed after the launcher was written
  const cwd = cfg.cwd ? (isAbsolute(cfg.cwd) ? cfg.cwd : join(root, cfg.cwd)) : root
  const args = splitArgs(cfg.args || '')
  const target =
    cfg.type === 'module' ? ['module', cfg.target, ...args]
    : cfg.type === 'pytest' ? ['module', 'pytest', ...(cfg.target ? [cfg.target] : []), '-v', '--color=no', ...args]
    : ['program', isAbsolute(cfg.target) ? cfg.target : join(root, cfg.target), ...args]
  const port = await freePort()
  const env = pythonEnv(python, { ...cfg.env, PYTECHIE_RUN: '1', PYTECHIE_PUBLISH: `127.0.0.1:${port}:5678`, PYTHONPATH: [CONTAINER_DEBUGPY, cfg.env.PYTHONPATH].filter(Boolean).join(':') }, root)
  const out = (category: string, output: string): void => emit(wc, 'dbg:event', { session: id, event: 'output', body: { category, output } })
  const proc = spawn(python, ['-u', appResource('python', 'pytechie_debug_remote.py'), '0.0.0.0:5678', ...target], { cwd, env })
  proc.stdout.on('data', (d: Buffer) => out('stdout', d.toString()))
  await new Promise<void>((resolve, reject) => {
    let tail = ''
    const timer = setTimeout(() => {
      proc.kill('SIGTERM')
      reject(new Error('The debugger did not start in the container within 10 minutes'))
    }, 600000)
    proc.stderr.on('data', (d: Buffer) => {
      let text = d.toString()
      if (text.includes(READY)) {
        clearTimeout(timer)
        text = text.replace(new RegExp(`${READY} ?\\d*\\n?`), '')
        resolve()
      }
      tail = (tail + text).slice(-3000)
      if (text) out('stderr', text)
    })
    proc.on('error', (e) => reject(e))
    proc.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`The container exited (code ${code}) before the debugger started${tail.trim() ? `:\n${tail.trim().split('\n').slice(-6).join('\n')}` : ''}`))
    })
  })
  const session = new DapSession(id, wc, { host: '127.0.0.1', port })
  session.attached = false // stopping ends the program, and with it the container
  session.child = proc
  return { session, port }
}
let debugpyDir: string | undefined

export function stopAll(): void {
  for (const s of sessions.values()) s.kill()
  sessions.clear()
}

export const handlers = {
  'dbg:start': async (e: IpcMainInvokeEvent, id: string, cfg: RunConfig, python: string, root: string, bps: Breakpoints) => {
    if (cfg.type === 'shell') throw new Error('Shell configurations cannot be debugged')
    if (!toolsStatus().ready) throw new Error('The debugger (debugpy) is still being installed into PyTechie tools. Try again in a moment.')
    const py = cfg.interpreter || python
    if (remoteSpecFor(py)?.serverConfig) {
      const { session, port, mappings } = await startOverSsh(e.sender, id, cfg, py, root)
      sessions.set(id, session)
      try {
        await session.attach('127.0.0.1', port, bps, false, mappings)
      } catch (err) {
        session.kill()
        throw err
      }
      return
    }
    if (remoteSpecFor(py)) {
      const { session, port } = await startInContainer(e.sender, id, cfg, py, root)
      sessions.set(id, session)
      try {
        await session.attach('127.0.0.1', port, bps, false) // the program's output comes through the container's pipes
      } catch (err) {
        session.kill()
        throw err
      }
      return
    }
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
  /** the data viewer's table code, loaded into a paused program to page through its DataFrames and arrays */
  'dbg:tableScript': () => appResource('python', 'pytechie_table.py'),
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
