import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { parseServerUrl, RemoteKernel } from './jupyter'
import { getSecret, setSecret } from './settings'
import { appResource, emit, pythonEnv } from './util'

interface Session {
  proc: ChildProcessWithoutNullStreams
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
  if (t) setSecret(secretKey, t)
  remotes.set(key, k)
  return info
}

function start(wc: WebContents, id: string, python: string, cwd: string): Promise<Record<string, unknown>> {
  const key = `${wc.id}:${id}`
  stop(key)
  return new Promise((resolve, reject) => {
    const proc = spawn(python, ['-u', appResource('python', 'pytechie_kernel.py'), cwd], {
      cwd,
      env: pythonEnv(python, { MPLBACKEND: 'Agg', PYTHONDONTWRITEBYTECODE: '1' }, cwd)
    })
    const s: Session = { proc, wc, buf: '', seq: 0, python, cwd, waiters: new Map() }
    sessions.set(key, s)
    let ready = false
    proc.stdout.on('data', (d: Buffer) => {
      s.buf += d.toString()
      let i
      while ((i = s.buf.indexOf('\n')) >= 0) {
        const line = s.buf.slice(0, i)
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
  'kernel:execute': (e: IpcMainInvokeEvent, id: string, code: string) => remoteOf(e, id)?.execute(code) ?? send(keyOf(e, id), { cmd: 'execute', code }),
  'kernel:input': (e: IpcMainInvokeEvent, id: string, value: string) => {
    const r = remoteOf(e, id)
    if (r) return r.input(value)
    sessions.get(keyOf(e, id))?.proc.stdin.write(JSON.stringify({ cmd: 'input_reply', value }) + '\n')
  },
  'kernel:interrupt': (e: IpcMainInvokeEvent, id: string) => {
    const r = remoteOf(e, id)
    if (r) return r.interrupt()
    sessions.get(keyOf(e, id))?.proc.kill('SIGINT')
  },
  'kernel:variables': (e: IpcMainInvokeEvent, id: string) => remoteOf(e, id)?.variables() ?? request(keyOf(e, id), { cmd: 'variables' }, ['variables']),
  'kernel:table': (e: IpcMainInvokeEvent, id: string, name: string, offset: number, limit: number) => {
    // shortcut: the data viewer pages through the local kernel's own protocol; remote kernels show reprs only
    if (remoteOf(e, id)) throw new Error('The data viewer needs a local kernel; this notebook runs on a Jupyter server.')
    return request(keyOf(e, id), { cmd: 'table', name, offset, limit }, ['table'])
  },
  'kernel:complete': (e: IpcMainInvokeEvent, id: string, code: string, cursor: number) => remoteOf(e, id)?.complete(code, cursor) ?? request(keyOf(e, id), { cmd: 'complete', code, cursor }, ['completions'])
}
