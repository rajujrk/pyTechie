import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect as netConnect, createServer, type AddressInfo } from 'node:net'
import { dirname, isAbsolute, join } from 'node:path'
import { BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { DB_KINDS, dbKind, type DataSource } from '../shared/db'
import { bestSystemPython } from './python'
import { envPython as venvPython } from './platform'
import { getSecret, setSecret, userDir } from './settings'
import { appResource, emit, pythonEnv, runProc } from './util'
import { readPml, updatePml } from './projectFile'

// ------------------------------------------------------------------- driver environment
// Database drivers live in a private venv (like downloaded JDBC drivers): they never touch the
// project's interpreter, and SQLite works before anything is installed.
const envDir = (): string => join(userDir(), 'db-env')
const envPython = (): string => venvPython(envDir())

// ------------------------------------------------------------------- worker process
interface Worker {
  proc: ChildProcessWithoutNullStreams
  python: string
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>
  ready: Promise<void>
}
let worker: Worker | null = null
let seq = 0

async function getWorker(): Promise<Worker> {
  if (worker) {
    await worker.ready
    return worker
  }
  const python = existsSync(envPython()) ? envPython() : await bestSystemPython()
  if (!python) throw new Error('No Python 3.9+ was found. Install Python to use the Database tool.')
  const proc = spawn(python, ['-u', appResource('python', 'pytechie_db.py')], { env: pythonEnv(python, { PYTHONDONTWRITEBYTECODE: '1' }) })
  const w: Worker = { proc, python, pending: new Map(), ready: Promise.resolve() }
  w.ready = new Promise((resolve, reject) => w.pending.set(0, { resolve: () => resolve(), reject }))
  let buf = ''
  let errTail = ''
  proc.stdout.on('data', (d: Buffer) => {
    buf += d.toString()
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      try {
        const msg = JSON.parse(line) as { id: number; ok: boolean; result?: unknown; error?: string }
        const p = w.pending.get(msg.id)
        if (!p) continue
        w.pending.delete(msg.id)
        if (msg.ok) p.resolve(msg.result)
        else p.reject(new Error(msg.error))
      } catch {
        /* not a protocol line */
      }
    }
  })
  proc.stderr.on('data', (d: Buffer) => {
    errTail = (errTail + d.toString()).slice(-3000)
  })
  proc.on('exit', () => {
    const why = new Error(`The database worker stopped.${errTail ? `\n${errTail.trim().split('\n').slice(-3).join('\n')}` : ''}`)
    w.pending.forEach((p) => p.reject(why))
    w.pending.clear()
    if (worker === w) worker = null
    for (const t of tunnels.values()) t.kill()
    tunnels.clear()
    // every connection lived in the worker: tell the windows to mark data sources disconnected
    for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, 'db:reset', null)
  })
  worker = w
  await w.ready
  return w
}

async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const w = await getWorker()
  const id = ++seq
  return new Promise<T>((resolve, reject) => {
    w.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    w.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n')
  })
}

export function stopDb(): void {
  for (const t of tunnels.values()) t.kill()
  tunnels.clear()
  worker?.proc.kill()
  worker = null
}

// ------------------------------------------------------------------- data sources
// project data sources live under `dataSources:` in the project's .pml; global ones in a JSON file
const projectFile = (root: string): string => `pml:${root}`
const globalFile = (): string => join(userDir(), 'dataSources.json')

function readList(file: string): DataSource[] {
  if (file.startsWith('pml:')) return (readPml(file.slice(4)).doc.dataSources as DataSource[] | undefined) ?? []
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { sources?: DataSource[] }).sources ?? []
  } catch {
    return []
  }
}
function writeList(file: string, list: DataSource[]): void {
  if (file.startsWith('pml:')) return updatePml(file.slice(4), { dataSources: list.length ? list.map(({ scope: _s, ...rest }) => rest) : undefined })
  mkdirSync(dirname(file), { recursive: true })
  // passwords are never part of a data source (they live in the Keychain-encrypted secrets store)
  writeFileSync(file, JSON.stringify({ version: 1, sources: list.map(({ scope: _s, ...rest }) => rest) }, null, 2) + '\n')
}
function allSources(root?: string): DataSource[] {
  return [
    ...(root ? readList(projectFile(root)).map((s) => ({ ...s, scope: 'project' as const })) : []),
    ...readList(globalFile()).map((s) => ({ ...s, scope: 'global' as const }))
  ]
}
function findSource(root: string | undefined, id: string): DataSource {
  const ds = allSources(root).find((s) => s.id === id)
  if (!ds) throw new Error('Unknown data source')
  return ds
}

const sessionPasswords = new Map<string, string>()
const pwKey = (id: string): string => `db-password:${id}`
const passwordFor = (id: string): string => sessionPasswords.get(id) ?? getSecret(pwKey(id))

function storePassword(ds: DataSource, password: string): void {
  if (ds.savePassword === 'never') {
    sessionPasswords.set(ds.id, password)
    setSecret(pwKey(ds.id), '')
  } else {
    setSecret(pwKey(ds.id), password)
    sessionPasswords.delete(ds.id)
  }
}

// ------------------------------------------------------------------- SSH tunnels
const tunnels = new Map<string, ChildProcess>()

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port
      s.close(() => resolve(port))
    })
  })

async function openTunnel(key: string, ds: DataSource): Promise<{ host: string; port: number }> {
  const ssh = ds.ssh!
  const local = await freePort()
  const target = `${ds.host || 'localhost'}:${ds.port ?? dbKind(ds.kind).port}`
  const args = ['-N', '-L', `127.0.0.1:${local}:${target}`, '-p', String(ssh.port ?? 22), '-o', 'ExitOnForwardFailure=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ServerAliveInterval=30']
  if (ssh.keyFile) args.push('-i', ssh.keyFile)
  args.push(`${ssh.user}@${ssh.host}`)
  const proc = spawn('ssh', args)
  tunnels.get(key)?.kill()
  tunnels.set(key, proc)
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => (err += d.toString()))
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`SSH tunnel failed: ${err.trim() || `ssh exited with ${proc.exitCode}`}`)
    const up = await new Promise<boolean>((res) => {
      const s = netConnect(local, '127.0.0.1', () => (s.end(), res(true)))
      s.on('error', () => res(false))
    })
    if (up) return { host: '127.0.0.1', port: local }
    await new Promise((r) => setTimeout(r, 250))
  }
  proc.kill()
  throw new Error('SSH tunnel did not come up within 15 seconds')
}

function closeTunnel(key: string): void {
  tunnels.get(key)?.kill()
  tunnels.delete(key)
}

// ------------------------------------------------------------------- connection config
async function workerCfg(root: string | undefined, ds: DataSource, tunnelKey: string): Promise<Record<string, unknown>> {
  const k = dbKind(ds.kind)
  const cfg: Record<string, unknown> = { ...ds, family: k.family, port: ds.port ?? k.port, database: ds.database || k.database }
  if (k.embedded && ds.file && !isAbsolute(ds.file) && !ds.file.startsWith('~') && root) cfg.file = join(root, ds.file)
  if (ds.ssh?.enabled && !k.embedded) Object.assign(cfg, await openTunnel(tunnelKey, ds))
  return cfg
}

const sidOf = (e: IpcMainInvokeEvent, id: string): string => `${e.sender.id}:${id}`
const watched = new WeakSet<WebContents>()
const windowSids = new Map<number, Set<string>>()

function track(e: IpcMainInvokeEvent, sid: string): void {
  const wc = e.sender
  const set = windowSids.get(wc.id) ?? new Set<string>()
  set.add(sid)
  windowSids.set(wc.id, set)
  if (watched.has(wc)) return
  watched.add(wc)
  const id = wc.id
  wc.once('destroyed', () => {
    // a closed window's connections must not stay open in the worker
    for (const s of windowSids.get(id) ?? []) {
      if (worker) void call('disconnect', { sid: s }).catch(() => undefined)
      closeTunnel(s)
    }
    windowSids.delete(id)
  })
}

const pass =
  (cmd: string) =>
  (e: IpcMainInvokeEvent, id: string, args: Record<string, unknown> = {}): Promise<unknown> =>
    call(cmd, { ...args, sid: sidOf(e, id) })

export const handlers = {
  'db:list': (_e: IpcMainInvokeEvent, root?: string) => allSources(root),
  'db:save': (_e: IpcMainInvokeEvent, root: string | undefined, ds: DataSource, password?: string | null) => {
    if (ds.scope === 'project' && !root) throw new Error('Open a project to save a project data source')
    for (const file of [root ? projectFile(root) : null, globalFile()]) {
      if (!file) continue
      const list = readList(file)
      const target = file === globalFile() ? 'global' : 'project'
      const i = list.findIndex((s) => s.id === ds.id)
      if (target === ds.scope) {
        if (i >= 0) list[i] = ds
        else list.push(ds)
        writeList(file, list)
      } else if (i >= 0) {
        list.splice(i, 1)
        writeList(file, list)
      }
    }
    if (typeof password === 'string') storePassword(ds, password)
    return ds
  },
  'db:delete': (_e: IpcMainInvokeEvent, root: string | undefined, id: string) => {
    for (const file of [root ? projectFile(root) : null, globalFile()]) {
      if (!file || !existsSync(file)) continue
      const list = readList(file)
      if (list.some((s) => s.id === id)) writeList(file, list.filter((s) => s.id !== id))
    }
    setSecret(pwKey(id), '')
    sessionPasswords.delete(id)
  },
  'db:hasPassword': (_e: IpcMainInvokeEvent, id: string) => !!passwordFor(id),
  'db:drivers': async () => {
    const installed = await call<Record<string, string | null>>('drivers', { kinds: DB_KINDS.map((k) => ({ kind: k.kind, module: k.module, dist: k.pip[0]?.replace(/\[.*$/, '') })) })
    return { installed, env: existsSync(envPython()), python: worker?.python ?? null }
  },
  'db:installDriver': async (e: IpcMainInvokeEvent, kind: string) => {
    const pkgs = dbKind(kind).pip
    if (!pkgs.length) return
    const log = (s: string): void => emit(e.sender, 'db:progress', s)
    if (!existsSync(envPython())) {
      const base = await bestSystemPython()
      if (!base) throw new Error('No Python 3.9+ was found to create the driver environment')
      log(`Creating the driver environment (${envDir()})…\n`)
      const r = await runProc(base, ['-m', 'venv', envDir()], { onData: log, timeout: 300000 })
      if (r.code !== 0) throw new Error(r.stderr || 'venv creation failed')
    }
    log(`$ pip install ${pkgs.join(' ')}\n`)
    // shortcut: drivers float to the newest release (they must match the user's server versions); pin if a release breaks
    const r = await runProc(envPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', ...pkgs], { onData: log, timeout: 900000 })
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').slice(-12).join('\n'))
    // a worker started on the system interpreter cannot import from the new environment: restart it,
    // and only answer once it has exited so the renderer sees db:reset before it reconnects
    if (worker && worker.python !== envPython()) {
      const old = worker.proc
      const gone = new Promise((res) => old.once('exit', res))
      old.kill()
      await gone
    }
  },
  'db:test': async (_e: IpcMainInvokeEvent, root: string | undefined, ds: DataSource, password?: string | null) => {
    const key = `test:${Date.now()}`
    try {
      const cfg = await workerCfg(root, ds, key)
      return await call<{ version: string; ms: number }>('test', { cfg, password: password ?? passwordFor(ds.id) })
    } finally {
      closeTunnel(key)
    }
  },
  'db:connect': async (e: IpcMainInvokeEvent, root: string | undefined, id: string, password?: string | null) => {
    const ds = findSource(root, id)
    const sid = sidOf(e, id)
    if (typeof password === 'string') sessionPasswords.set(id, password)
    const cfg = await workerCfg(root, ds, sid)
    track(e, sid)
    try {
      return await call<{ version: string; autocommit: boolean }>('connect', { sid, cfg, password: passwordFor(id) })
    } catch (err) {
      closeTunnel(sid)
      throw err
    }
  },
  'db:disconnect': async (e: IpcMainInvokeEvent, id: string) => {
    const sid = sidOf(e, id)
    closeTunnel(sid)
    if (worker) await call('disconnect', { sid })
  },
  'db:schemas': pass('schemas'),
  'db:objects': pass('objects'),
  'db:columns': pass('columns'),
  'db:details': pass('details'),
  'db:execute': pass('execute'),
  'db:explain': pass('explain'),
  'db:cancel': pass('cancel'),
  'db:tx': pass('tx'),
  'db:tableData': pass('table_data'),
  'db:applyEdits': pass('apply_edits'),
  'db:ddl': pass('ddl'),
  'db:export': pass('export'),
  'db:dump': pass('dump'),
  'db:importCsv': pass('import_csv'),
  'db:createDemo': async (e: IpcMainInvokeEvent, family: 'sqlite' | 'duckdb') => {
    if (family === 'duckdb') {
      const st = await call<Record<string, string | null>>('drivers', { kinds: [{ kind: 'duckdb', module: 'duckdb', dist: 'duckdb' }] })
      if (!st.duckdb) {
        await handlers['db:installDriver'](e, 'duckdb')
        await getWorker()
      }
    }
    const path = join(userDir(), 'demo', `music_store.${family === 'duckdb' ? 'duckdb' : 'sqlite'}`)
    await call('demo', { family, path })
    const ds: DataSource = { id: `demo-${family}`, name: family === 'duckdb' ? 'Demo DuckDB' : 'Demo SQLite', kind: family, scope: 'global', file: path, comment: 'Sample music-store database created by PyTechie' }
    writeList(globalFile(), [...readList(globalFile()).filter((s) => s.id !== ds.id), ds])
    return ds
  },
  'db:consoleLoad': (_e: IpcMainInvokeEvent, id: string) => {
    if (!/^[\w.-]+$/.test(id)) throw new Error('Invalid console id')
    const f = join(userDir(), 'db-consoles', `${id}.sql`)
    return existsSync(f) ? readFileSync(f, 'utf8') : ''
  },
  'db:consoleSave': (_e: IpcMainInvokeEvent, id: string, text: string) => {
    if (!/^[\w.-]+$/.test(id)) throw new Error('Invalid console id')
    const f = join(userDir(), 'db-consoles', `${id}.sql`)
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, text)
  }
}
