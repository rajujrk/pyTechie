import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { homedir } from 'node:os'
import { dirname, join, posix, relative } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { Client, type ClientChannel, type SFTPWrapper } from 'ssh2'
import type { DeployServer } from '../shared/types'
import { getSecret, setSecret } from './settings'

/**
 * Remote Host / File Transfer over SFTP. The project root maps to `server.root`; uploads and downloads
 * keep the relative path. Passwords live in the Keychain-encrypted secrets store per server.
 */
const SKIP = new Set(['.git', '.venv', 'venv', '__pycache__', 'node_modules', '.pytechie', '.mypy_cache', '.ruff_cache', '.pytest_cache'])
const IDLE_MS = 60000
const pwKey = (id: string): string => `sftp-password:${id}`

/** `busy`: commands running on the connection (a run or a debugger); an idle timeout must not cut them off */
type Conn = { client: Client; sftp: SFTPWrapper; timer: NodeJS.Timeout; busy: number }
const conns = new Map<string, Promise<Conn>>()

/** "ssh-ed25519 SHA256:…" (OpenSSH style) for a raw SSH host key blob. */
export function hostKeyId(key: Buffer): string {
  const typeLen = key.length >= 4 ? key.readUInt32BE(0) : 0
  const type = typeLen > 0 && typeLen < 64 ? key.subarray(4, 4 + typeLen).toString('ascii') : 'key'
  return `${type} SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
}

/** The server's host key, read before any authentication (the handshake stops there). */
function fetchHostKey(s: DeployServer): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    let seen = ''
    client
      .on('error', (e) => (seen ? resolve(seen) : reject(new Error(`SSH ${s.host}:${s.port}: ${e.message}`))))
      .on('close', () => (seen ? resolve(seen) : reject(new Error(`SSH ${s.host}:${s.port}: no host key received`))))
      .connect({
        host: s.host,
        port: s.port || 22,
        username: s.user,
        readyTimeout: 15000,
        hostVerifier: (key: Buffer) => {
          seen = hostKeyId(key)
          return false // stop: nothing is sent to an unconfirmed host
        }
      })
  })
}

function connect(s: DeployServer): Promise<Conn> {
  return new Promise((resolve, reject) => {
    if (!s.hostKey) return reject(new Error(`The host key of ${s.host} is not confirmed yet: edit the server to check and trust it.`))
    const client = new Client()
    const auth =
      s.auth === 'key'
        ? { privateKey: readFileSync((s.keyPath || '~/.ssh/id_ed25519').replace(/^~/, homedir())) }
        : s.auth === 'agent'
          ? { agent: process.env.SSH_AUTH_SOCK }
          : { password: getSecret(pwKey(s.id)) }
    client
      .on('ready', () =>
        client.sftp((err, sftp) => {
          if (err) return reject(err)
          resolve({ client, sftp, timer: setTimeout(() => idle(s.id), IDLE_MS), busy: 0 })
        })
      )
      .on('error', (e) => {
        conns.delete(s.id)
        const changed = /host key|verification/i.test(e.message)
        reject(new Error(changed ? `The host key of ${s.host} does not match the trusted one (${s.hostKey}). It may have been reinstalled — or someone is intercepting the connection. Edit the server to review the new key.` : `SFTP ${s.user}@${s.host}:${s.port}: ${e.message}`))
      })
      .on('close', () => conns.delete(s.id))
      .connect({
        host: s.host,
        port: s.port || 22,
        username: s.user,
        readyTimeout: 15000,
        // the pinned key must match, or the connection stops before the password is sent
        hostVerifier: (key: Buffer) => hostKeyId(key) === s.hostKey,
        ...auth
      })
  })
}

function idle(id: string): void {
  void conns.get(id)?.then((c) => {
    if (c.busy > 0) c.timer = setTimeout(() => idle(id), IDLE_MS)
    else close(id)
  }, () => undefined)
}

function close(id: string): void {
  void conns.get(id)?.then((c) => c.client.end()).catch(() => undefined)
  conns.delete(id)
}

export function closeRemotes(): void {
  for (const id of [...conns.keys()]) close(id)
}

/** A live connection to the server (reused while in use, closed after a minute idle). */
async function connFor(s: DeployServer): Promise<Conn> {
  if (!conns.has(s.id)) conns.set(s.id, connect(s))
  const c = await conns.get(s.id)!
  clearTimeout(c.timer)
  c.timer = setTimeout(() => idle(s.id), IDLE_MS)
  return c
}

export const sftpFor = async (s: DeployServer): Promise<SFTPWrapper> => (await connFor(s)).sftp

export const call = <T>(fn: (cb: (err: Error | null | undefined, v?: T) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v as T))))

const isDir = (sftp: SFTPWrapper, p: string): Promise<boolean> => call<{ isDirectory(): boolean }>((cb) => sftp.stat(p, cb)).then((s) => s.isDirectory(), () => false)
/** What an entry itself is, without following a symbolic link (lstat). */
const entryKind = (sftp: SFTPWrapper, p: string): Promise<'dir' | 'link' | 'file'> =>
  call<{ isDirectory(): boolean; isSymbolicLink(): boolean }>((cb) => sftp.lstat(p, cb)).then((s) => (s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : 'file'))

async function mkdirp(sftp: SFTPWrapper, dir: string): Promise<void> {
  let cur = dir.startsWith('/') ? '' : '.'
  for (const p of dir.split('/').filter(Boolean)) {
    cur = `${cur}/${p}`
    if (await isDir(sftp, cur)) continue
    await call<void>((cb) => sftp.mkdir(cur, cb))
  }
}

/** Remote path for a project file; refuses paths outside the project. */
export function remoteOf(s: DeployServer, root: string, local: string): string {
  const rel = relative(root, local)
  if (rel.startsWith('..')) throw new Error(`${local} is outside the project`)
  return posix.join(s.root, rel.split('\\').join('/'))
}
/** Project path for a remote file; refuses paths outside the mapped folder. */
function localOf(s: DeployServer, root: string, remote: string): string {
  const rel = posix.relative(s.root, remote)
  if (!rel || rel.startsWith('..') || posix.isAbsolute(rel)) throw new Error(`${remote} is outside the mapped folder ${s.root}`)
  return join(root, ...rel.split('/'))
}

export async function upload(sftp: SFTPWrapper, local: string, remote: string): Promise<number> {
  if (statSync(local).isDirectory()) {
    await mkdirp(sftp, remote)
    let n = 0
    for (const f of readdirSync(local)) if (!SKIP.has(f)) n += await upload(sftp, join(local, f), posix.join(remote, f))
    return n
  }
  await mkdirp(sftp, posix.dirname(remote))
  await call<void>((cb) => sftp.fastPut(local, remote, cb))
  return 1
}

/** Names a server returns are untrusted: no "." / "..", no path separators. */
const safeName = (n: string): boolean => !!n && n !== '.' && n !== '..' && !n.includes('/') && !n.includes('\\') && !n.includes('\0')

export async function download(sftp: SFTPWrapper, remote: string, local: string, root: string, skip?: (name: string) => boolean): Promise<number> {
  if (relative(root, local).startsWith('..')) throw new Error(`refusing to write outside the project: ${local}`)
  const kind = await entryKind(sftp, remote)
  // a linked folder may lead anywhere on the server: only a linked file's content is copied
  if (kind === 'link' && (await isDir(sftp, remote))) return 0
  if (kind === 'dir') {
    let n = 0
    for (const e of await call<Array<{ filename: string }>>((cb) => sftp.readdir(remote, cb)))
      if (safeName(e.filename) && !SKIP.has(e.filename) && !skip?.(e.filename)) n += await download(sftp, posix.join(remote, e.filename), join(local, e.filename), root, skip)
    return n
  }
  mkdirSync(dirname(local), { recursive: true })
  await call<void>((cb) => sftp.fastGet(remote, local, cb))
  return 1
}

async function remove(sftp: SFTPWrapper, remote: string, base: string): Promise<void> {
  const rel = posix.relative(base, remote)
  if (!rel || rel.startsWith('..')) throw new Error(`refusing to delete outside ${base}: ${remote}`)
  // a symbolic link is removed itself, never what it points to (as rm -r does)
  if ((await entryKind(sftp, remote)) === 'dir') {
    for (const e of await call<Array<{ filename: string }>>((cb) => sftp.readdir(remote, cb))) if (safeName(e.filename)) await remove(sftp, posix.join(remote, e.filename), base)
    await call<void>((cb) => sftp.rmdir(remote, cb))
  } else await call<void>((cb) => sftp.unlink(remote, cb))
}

// ------------------------------------------------------------------ commands (SSH interpreters)
/** POSIX shell quoting for a command line run on the server. */
export const sq = (v: string): string => `'${v.replace(/'/g, `'\\''`)}'`

/** A command running on the server, shaped like a child process for the runner, the debugger and the console. */
export interface RemoteProc extends EventEmitter {
  stdout: NodeJS.ReadableStream
  stderr: NodeJS.ReadableStream
  stdin: NodeJS.WritableStream
  /** a signal to the command's process on the server (SIGINT interrupts the console) */
  kill(signal?: 'SIGTERM' | 'SIGKILL' | 'SIGINT'): void
}

/**
 * Runs `command` (a shell command line) on the server. The login shell reports its PID and then execs the command,
 * so the PID is the command's own (commands end in `exec …`): stopping sends it a signal instead of only closing
 * the channel, which would leave the process running on the server.
 */
export async function execRemote(s: DeployServer, command: string): Promise<RemoteProc> {
  const c = await connFor(s)
  const ch = await new Promise<ClientChannel>((resolve, reject) =>
    c.client.exec(`echo PYTECHIE_PID=$$ >&2; exec sh -c ${sq(command)}`, (err, ch) => (err ? reject(err) : resolve(ch)))
  )
  c.busy++
  const proc = new EventEmitter() as RemoteProc
  const stderr = new PassThrough()
  let pid = 0
  let head = ''
  let code: number | null = null
  let signal: string | null = null
  ch.stderr.on('data', (d: Buffer) => {
    if (pid) return void stderr.write(d)
    head += d.toString()
    const m = /PYTECHIE_PID=(\d+)\n/.exec(head)
    if (!m) return
    pid = Number(m[1])
    const rest = head.slice(m.index + m[0].length)
    if (rest) stderr.write(rest)
  })
  ch.on('exit', (exitCode: number | null, sig?: string) => {
    code = exitCode ?? null
    signal = sig ?? null
  })
  ch.on('close', () => {
    c.busy = Math.max(0, c.busy - 1)
    stderr.end()
    proc.emit('exit', code, signal)
    proc.emit('close', code, signal)
  })
  Object.assign(proc, {
    stdout: ch,
    stderr,
    stdin: ch,
    kill: (sig: 'SIGTERM' | 'SIGKILL' | 'SIGINT' = 'SIGTERM') => {
      if (!pid) return void ch.close()
      c.client.exec(`kill -${sig.slice(3)} ${pid}`, (err, k) => (err ? ch.close() : k.on('close', () => undefined).resume()))
    }
  })
  return proc
}

/** Runs a command on the server and collects its output. */
export async function runRemote(s: DeployServer, command: string, timeout = 120000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const p = await execRemote(s, command)
  let stdout = ''
  let stderr = ''
  p.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
  p.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
  return new Promise((resolve) => {
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout)
    p.on('close', (code: number | null) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

/** A local port forwarded to `remotePort` on the server's loopback (the debugger's port). */
export async function forwardLocal(s: DeployServer, remotePort: number): Promise<{ port: number; close(): void }> {
  const c = await connFor(s)
  c.busy++
  const srv = createServer((sock) =>
    c.client.forwardOut('127.0.0.1', 0, '127.0.0.1', remotePort, (err, stream) => {
      if (err) return void sock.destroy()
      sock.pipe(stream).pipe(sock)
      sock.on('error', () => stream.close())
      stream.on('error', () => sock.destroy())
    })
  )
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  let open = true
  return {
    port: (srv.address() as AddressInfo).port,
    close: () => {
      if (!open) return
      open = false
      srv.close()
      c.busy = Math.max(0, c.busy - 1)
    }
  }
}

/**
 * Uploads the project files that differ from the server's copy (size or modification time) to the mapped folder;
 * uploaded files get the local modification time, so the comparison holds across sessions. Returns the count.
 */
export async function syncProject(s: DeployServer, root: string): Promise<number> {
  const sftp = await sftpFor(s)
  let n = 0
  const walk = async (dir: string): Promise<void> => {
    for (const f of readdirSync(dir)) {
      if (SKIP.has(f)) continue
      const local = join(dir, f)
      const st = statSync(local)
      if (st.isDirectory()) {
        await walk(local)
        continue
      }
      if (!st.isFile()) continue
      const remote = remoteOf(s, root, local)
      const there = await call<{ size: number; mtime: number }>((cb) => sftp.stat(remote, cb)).catch(() => null)
      const mtime = Math.floor(st.mtimeMs / 1000)
      if (there && there.size === st.size && there.mtime === mtime) continue
      await mkdirp(sftp, posix.dirname(remote))
      await call<void>((cb) => sftp.fastPut(local, remote, cb))
      await call<void>((cb) => sftp.utimes(remote, mtime, mtime, cb))
      n++
    }
  }
  await walk(root)
  return n
}

export const handlers = {
  /** The host key a server presents, for the user to confirm before anything else is sent. */
  'remote:hostKey': (_e: IpcMainInvokeEvent, s: DeployServer) => fetchHostKey(s),
  /** With a confirmed host key: saves the password (when given) and checks the mapped folder. */
  'remote:test': async (_e: IpcMainInvokeEvent, s: DeployServer, password?: string) => {
    if (!s.hostKey) throw new Error('Confirm the host key first')
    close(s.id)
    if (password) setSecret(pwKey(s.id), password)
    const sftp = await sftpFor(s)
    return call<string>((cb) => sftp.realpath(s.root || '.', cb))
  },
  'remote:hasPassword': (_e: IpcMainInvokeEvent, id: string) => !!getSecret(pwKey(id)),
  'remote:forget': (_e: IpcMainInvokeEvent, id: string) => {
    close(id)
    setSecret(pwKey(id), '')
  },
  'remote:list': async (_e: IpcMainInvokeEvent, s: DeployServer, path: string) => {
    const sftp = await sftpFor(s)
    const list = await call<Array<{ filename: string; attrs: { size: number; mtime: number; isDirectory(): boolean } }>>((cb) => sftp.readdir(path, cb))
    return list
      .filter((e) => e.filename !== '.' && e.filename !== '..')
      .map((e) => ({ name: e.filename, path: posix.join(path, e.filename), isDir: e.attrs.isDirectory(), size: e.attrs.size, mtime: e.attrs.mtime * 1000 }))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
  },
  'remote:upload': async (_e: IpcMainInvokeEvent, s: DeployServer, root: string, paths: string[]) => {
    const sftp = await sftpFor(s)
    let n = 0
    for (const p of paths) if (existsSync(p)) n += await upload(sftp, p, remoteOf(s, root, p))
    return n
  },
  'remote:download': async (_e: IpcMainInvokeEvent, s: DeployServer, root: string, remote: string) => download(await sftpFor(s), remote, localOf(s, root, remote), root),
  /** The deployed version of a project file (for compare); null when it is not on the server. */
  'remote:readFor': async (_e: IpcMainInvokeEvent, s: DeployServer, root: string, local: string) => {
    const sftp = await sftpFor(s)
    const remote = remoteOf(s, root, local)
    const chunks: Buffer[] = []
    try {
      await new Promise<void>((resolve, reject) => sftp.createReadStream(remote).on('data', (d: Buffer) => chunks.push(d)).on('error', reject).on('end', () => resolve()))
    } catch {
      return null
    }
    return { remote, text: Buffer.concat(chunks).toString('utf8') }
  },
  'remote:delete': async (_e: IpcMainInvokeEvent, s: DeployServer, remote: string) => {
    const rel = posix.relative(s.root, remote)
    if (!rel || rel.startsWith('..')) throw new Error(`${remote} is outside the mapped folder`)
    await remove(await sftpFor(s), remote, s.root)
  }
}
