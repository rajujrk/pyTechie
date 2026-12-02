import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { DeployServer } from '../shared/types'
import { parseServerUrl, RemoteKernel } from './jupyter'
import { execRemote, remoteOf as serverPath, sq, syncProject } from './remote'
import { remoteSpecFor, scriptsOnServer } from './remoteInterp'
import { getSecret, setSecret } from './settings'
import { isWin } from './platform'
import { appResource, emit, pythonEnv } from './util'

/** A local kernel process, or one on a server (an SSH interpreter) */
interface KernelProc {
  stdout: NodeJS.ReadableStream
  stderr: NodeJS.ReadableStream
  stdin: NodeJS.WritableStream
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown
  kill(signal: 'SIGKILL' | 'SIGINT'): unknown
}

interface Session {
  proc: KernelProc
  /** Windows: the file whose appearance interrupts the kernel (there is no SIGINT for child processes) */
  interruptFile?: string
  /** an SSH interpreter's console: the project root maps to the server's folder */
  ssh?: { server: DeployServer; root: string }
  wc: WebContents
  buf: string
  seq: number
  python: string
  cwd: string
  waiters: Map<number, { types: string[]; resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void }>
}

// Keyed by `<webContents id>:<session id>`: every window names its console 'console', so
// window-local ids alone would let one window's console kill and hijack another's.
const sessions = new Map<string, Session>()
const keyOf = (e: IpcMainInvokeEvent, id: string): string => `${e.sender.id}:${id}`
/** notebooks connected to a Jupyter server instead of a local kernel (same keys) */
const remotes = new Map<string, RemoteKernel>()
const remoteOf = (e: IpcMainInvokeEvent, id: string): RemoteKernel | undefined => remotes.get(keyOf(e, id))
/** Shuts the server's kernel down (awaited, so a disconnect really ends it). */
async function stopRemote(key: string): Promise<void> {
  const k = remotes.get(key)
  remotes.delete(key)
  await k?.stop()
}

/** Connects session `id` to a new kernel on a Jupyter server; the token is kept in the Keychain store per server. */
async function connectRemote(e: IpcMainInvokeEvent, id: string, url: string, token: string): Promise<{ python: string; executable: string }> {
  const key = keyOf(e, id)
  stop(key)
  await stopRemote(key)
  const { base, token: t } = parseServerUrl(url, token)
  const secretKey = `jupyter-token:${base}`
  const useToken = t || getSecret(secretKey)
  const k = new RemoteKernel(e.sender, id, base, useToken)
  const info = await k.start()
  remotes.set(key, k)
  if (t) try { setSecret(secretKey, t) } catch { /* no system keyring: the kernel runs, the token just isn't remembered */ }
  return info
}

/** The console kernel on an SSH interpreter's server: the project is synced and the kernel scripts uploaded first. */
async function sshKernel(server: DeployServer, python: string, root: string, cwd: string): Promise<KernelProc> {
  await syncProject(server, root)
  const dir = await scriptsOnServer(server, ['pytechie_kernel.py', 'pytechie_table.py'])
  let at = server.root
  try {
    at = serverPath(server, root, cwd)
  } catch {
    /* a folder outside the project: the server's project folder */
  }
  const env = { MPLBACKEND: 'Agg', PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONPATH: server.root }
  return execRemote(server, `cd ${sq(at)} && exec env ${Object.entries(env).map(([k, v]) => sq(`${k}=${v}`)).join(' ')} ${[python, '-u', `${dir}/pytechie_kernel.py`, at].map(sq).join(' ')}`)
}

async function start(wc: WebContents, id: string, python: string, cwd: string): Promise<Record<string, unknown>> {
  const key = `${wc.id}:${id}`
  stop(key)
  const spec = remoteSpecFor(python)
  const ssh = spec?.serverConfig ? { server: spec.serverConfig, root: spec.root } : undefined
  const interruptFile = isWin && !ssh ? join(tmpdir(), `pytechie-interrupt-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`) : undefined
  const proc: KernelProc = ssh
    ? await sshKernel(ssh.server, spec!.python, ssh.root, cwd)
    : spawn(python, ['-u', appResource('python', 'pytechie_kernel.py'), cwd], {
        cwd,
        env: pythonEnv(python, { MPLBACKEND: 'Agg', PYTHONDONTWRITEBYTECODE: '1', ...(interruptFile ? { PYTECHIE_INTERRUPT_FILE: interruptFile } : {}) }, cwd)
      })
  stop(key) // a start that overlapped this one (it was awaiting the server) gives way
  // paths in the kernel's messages (tracebacks, file names) lead to the local files
  const local = (t: string): string => (ssh ? t.split(`${ssh.server.root}/`).join(`${ssh.root}/`) : t)
  return new Promise((resolve, reject) => {
    const s: Session = { proc, ssh, wc, buf: '', seq: 0, python, cwd, waiters: new Map(), interruptFile }
    sessions.set(key, s)
    let ready = false
    proc.stdout.on('data', (d: Buffer) => {
      s.buf += d.toString()
      let i
      while ((i = s.buf.indexOf('\n')) >= 0) {
        const line = local(s.buf.slice(0, i))
        s.buf = s.buf.slice(i + 1)
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg.type === 'ready' && !ready) {
          ready = true
          resolve(msg)
        }
        const w = typeof msg.id === 'number' ? s.waiters.get(msg.id) : undefined
        if (w && (w.types.includes(msg.type as string) || msg.type === 'failed')) {
          s.waiters.delete(msg.id as number)
          if (msg.type === 'failed') w.reject(new Error(String(msg.error)))
          else w.resolve(msg)
        } else {
          emit(wc, 'kernel:msg', { session: id, msg })
        }
      }
    })
    let startupErr = '' // e.g. the traceback when an old or broken interpreter cannot run the kernel
    proc.stderr.on('data', (d: Buffer) => {
      const text = d.toString()
      if (!ready) startupErr = (startupErr + text).slice(-2000)
      emit(wc, 'kernel:msg', { session: id, msg: { id: null, type: 'stream', name: 'stderr', text } })
    })
    proc.on('exit', (code, signal) => {
      if (sessions.get(key) === s) sessions.delete(key)
      for (const [, w] of s.waiters) w.reject(new Error('kernel exited'))
      emit(wc, 'kernel:msg', { session: id, msg: { id: null, type: 'exit', code, signal } })
      if (!ready) reject(new Error(`kernel failed to start (exit ${code})${startupErr.trim() ? `:\n${startupErr.trim()}` : ''}`))
    })
    proc.on('error', (e) => reject(e))
  })
}

function stop(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  sessions.delete(id)
  s.proc.kill('SIGKILL')
}

function send(id: string, cmd: Record<string, unknown>): number {
  const s = sessions.get(id)
  if (!s) throw new Error('kernel is not running')
  const rid = ++s.seq
  s.proc.stdin.write(JSON.stringify({ id: rid, ...cmd }) + '\n')
  return rid
}

function request(id: string, cmd: Record<string, unknown>, types: string[]): Promise<Record<string, unknown>> {
  const s = sessions.get(id)
  if (!s) return Promise.reject(new Error('kernel is not running'))
  return new Promise((resolve, reject) => {
    const rid = ++s.seq
    s.waiters.set(rid, { types, resolve, reject })
    s.proc.stdin.write(JSON.stringify({ id: rid, ...cmd }) + '\n')
  })
}

export function shutdownAll(): void {
  for (const id of [...sessions.keys()]) stop(id)
  for (const id of [...remotes.keys()]) void stopRemote(id)
}

export const handlers = {
  'kernel:start': async (e: IpcMainInvokeEvent, id: string, python: string, cwd: string) => {
    await stopRemote(keyOf(e, id))
    return start(e.sender, id, python, cwd)
  },
  'kernel:connectRemote': connectRemote,
  'kernel:stop': async (e: IpcMainInvokeEvent, id: string) => {
    stop(keyOf(e, id))
    await stopRemote(keyOf(e, id))
  },
  'kernel:execute': async (e: IpcMainInvokeEvent, id: string, code: string) => {
    const r = remoteOf(e, id)
    if (r) return r.execute(code)
    const ssh = sessions.get(keyOf(e, id))?.ssh
    // Run File in Python Console over SSH: the file is uploaded and run from the server's copy
    if (ssh && code.startsWith('runfile(')) {
      await syncProject(ssh.server, ssh.root)
      // the file path, and the folder it runs in (the project root itself, as a JSON string)
      code = code.split(`${ssh.root}/`).join(`${ssh.server.root}/`).split(JSON.stringify(ssh.root)).join(JSON.stringify(ssh.server.root))
    }
    return send(keyOf(e, id), { cmd: 'execute', code })
  },
  'kernel:input': (e: IpcMainInvokeEvent, id: string, value: string) => {
    const r = remoteOf(e, id)
    if (r) return r.input(value)
    sessions.get(keyOf(e, id))?.proc.stdin.write(JSON.stringify({ cmd: 'input_reply', value }) + '\n')
  },
  'kernel:interrupt': (e: IpcMainInvokeEvent, id: string) => {
    const r = remoteOf(e, id)
    if (r) return r.interrupt()
    const s = sessions.get(keyOf(e, id))
    if (s?.interruptFile) writeFileSync(s.interruptFile, '') // Windows: the kernel's watcher raises KeyboardInterrupt
    else s?.proc.kill('SIGINT')
  },
  'kernel:variables': (e: IpcMainInvokeEvent, id: string) => remoteOf(e, id)?.variables() ?? request(keyOf(e, id), { cmd: 'variables' }, ['variables']),
  'kernel:table': (e: IpcMainInvokeEvent, id: string, name: string, offset: number, limit: number) => {
    // shortcut: the data viewer pages through the local kernel's own protocol; remote kernels show reprs only
    if (remoteOf(e, id)) throw new Error('The data viewer needs a local kernel; this notebook runs on a Jupyter server.')
    return request(keyOf(e, id), { cmd: 'table', name, offset, limit }, ['table'])
  },
  'kernel:complete': (e: IpcMainInvokeEvent, id: string, code: string, cursor: number) => remoteOf(e, id)?.complete(code, cursor) ?? request(keyOf(e, id), { cmd: 'complete', code, cursor }, ['completions'])
}
