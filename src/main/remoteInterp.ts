import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { CONTAINER_DEBUGPY, checkRunOptions, dockerShim } from '../shared/remoteShim'
import type { DeployServer, Interpreter, RemoteInterpreter } from '../shared/types'
import { dockerBin } from './docker'
import { call, download, runRemote, sftpFor, sq, upload } from './remote'
import { toolsDir } from './python'
import { userDir } from './settings'
import { appResource, emit, runProc, shellEnv } from './util'

/** Docker / Compose interpreters: a generated `python` launcher per interpreter (see shared/remoteShim.ts), its
 *  spec.json, and a local copy of the image's site-packages so code insight knows the installed libraries. */
type Stored = RemoteInterpreter & { root: string; libs: string[]; serverConfig?: DeployServer }

const INFO = 'import sys,json;print(json.dumps([sys.version.split()[0],sys.prefix]))'
const shimsDir = (): string => join(userDir(), 'remote-interpreters')
const libsDir = (id: string): string => join(homedir(), 'Library', 'Caches', 'PyTechie', 'remote-libs', id)
const lastLines = (s: string): string => s.trim().split('\n').slice(-4).join('\n')

/** The stored spec when `python` is one of PyTechie's container launchers. */
export function remoteSpecFor(python: string | undefined): Stored | null {
  if (!python?.startsWith(shimsDir() + '/')) return null
  try {
    return JSON.parse(readFileSync(join(dirname(dirname(python)), 'spec.json'), 'utf8')) as Stored
  } catch {
    return null
  }
}

/** A local interpreter path for tools that run it themselves (type checkers); container launchers have none. */
export const localPython = (python: string | undefined): string | undefined => (remoteSpecFor(python) ? undefined : python)

const label = (s: Stored): string =>
  `Python ${s.version ?? '?'} (${s.type === 'ssh' ? `SSH: ${s.serverConfig?.user}@${s.serverConfig?.host}` : s.type === 'compose' ? `Compose: ${s.service}` : `Docker: ${s.image}`})`

export function remoteInterpreterInfo(path: string): Interpreter | null {
  const s = remoteSpecFor(path)
  return s ? { path, version: s.version ?? '', kind: s.type, prefix: s.prefix ?? '', label: label(s), sitePackages: s.libs[0] } : null
}

/** The container interpreters configured for a project. */
export function remoteInterpretersFor(root: string | undefined): Interpreter[] {
  if (!root || !existsSync(shimsDir())) return []
  return readdirSync(shimsDir())
    .map((id) => join(shimsDir(), id, 'bin', 'python'))
    .filter((p) => remoteSpecFor(p)?.root === root)
    .map((p) => remoteInterpreterInfo(p)!)
}

export function debugpyPackage(): string | null {
  const lib = join(toolsDir(), 'lib')
  for (const v of existsSync(lib) ? readdirSync(lib) : []) {
    const p = join(lib, v, 'site-packages', 'debugpy')
    if (existsSync(p)) return p
  }
  return null
}

function validate(spec: RemoteInterpreter, root: string, server?: DeployServer): void {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(spec.id)) throw new Error('Not a valid interpreter id')
  if (spec.type === 'ssh' && !server) throw new Error(`The Remote Host server of this interpreter is not configured (${spec.server ?? ''})`)
  if (spec.type === 'docker' && !/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(spec.image ?? '')) throw new Error(`Not an image reference: ${spec.image ?? ''}`)
  if (spec.type === 'compose') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(spec.service ?? '')) throw new Error(`Not a Compose service name: ${spec.service ?? ''}`)
    const file = isAbsolute(spec.composeFile ?? '') ? spec.composeFile! : join(root, spec.composeFile ?? '')
    if (!existsSync(file)) throw new Error(`The Compose file was not found: ${file}`)
  }
  if (!/^[A-Za-z0-9_./-]+$/.test(spec.python)) throw new Error(`Not an interpreter path: ${spec.python}`)
  const refused = spec.runOptions ? checkRunOptions(spec.runOptions) : null
  if (refused) throw new Error(refused)
}

/** The only folder outside the project a container may write: run output files (plots, test and coverage reports). */
export function containerTempDir(): string {
  const dir = join(tmpdir(), 'pytechie-containers')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Writes the launcher and its spec.json; returns the launcher's path. Over SSH PyTechie itself runs the commands
 *  (the connection, its pinned host key and the password are PyTechie's), so that launcher only says so. */
export function writeShim(spec: RemoteInterpreter, root: string, servers: DeployServer[] = []): string {
  const server = spec.type === 'ssh' ? servers.find((x) => x.id === spec.server) : undefined
  validate(spec, root, server)
  if (server) {
    const dir = join(shimsDir(), spec.id)
    mkdirSync(join(dir, 'bin'), { recursive: true })
    const shim = join(dir, 'bin', 'python')
    writeFileSync(shim, `#!/bin/sh\necho ${sq(`This interpreter runs on ${server.user}@${server.host} over SSH: run it from PyTechie (Run, Debug, Python Packages).`)} >&2\nexit 2\n`)
    chmodSync(shim, 0o755)
    const stored: Stored = { ...spec, root, libs: [join(libsDir(spec.id), 'site-packages')], serverConfig: server }
    writeFileSync(join(dir, 'spec.json'), JSON.stringify(stored, null, 2))
    return shim
  }
  const docker = dockerBin()
  if (!docker) throw new Error('The Docker CLI was not found. Install Docker Desktop, OrbStack or Colima.')
  const dir = join(shimsDir(), spec.id)
  mkdirSync(join(dir, 'bin'), { recursive: true })
  const dbg = debugpyPackage()
  // writable: the project and the container temp folder only; PyTechie's scripts (some run on this machine) read-only
  const mounts = [...new Set([root, containerTempDir()])]
  const scripts = appResource('python')
  const readOnly: Array<[string, string]> = [[scripts, scripts], ...(dbg ? [[dbg, `${CONTAINER_DEBUGPY}/debugpy`] as [string, string]] : [])]
  const shim = join(dir, 'bin', 'python')
  writeFileSync(shim, dockerShim(spec, { docker, root, mounts, readOnly }))
  chmodSync(shim, 0o755)
  const stored: Stored = { ...spec, root, libs: [join(libsDir(spec.id), 'site-packages')] }
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(stored, null, 2))
  return shim
}

/**
 * The copied libraries were written by a container or come from a server: only Python sources stay. A compiled
 * module would be loaded by code insight to inspect it (code from the image running here), and a link could lead
 * anywhere on this machine.
 */
export function keepSourcesOnly(dir: string): void {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) rmSync(p, { force: true })
    else if (e.isDirectory()) keepSourcesOnly(p)
    else if (!/\.(py|pyi)$|^py\.typed$/.test(e.name)) rmSync(p, { force: true })
  }
}

/** Copies the image's site-packages out of a container, for code insight (compiled modules are left out). */
async function mirrorLibs(wc: WebContents | null, shim: string, root: string, id: string): Promise<void> {
  const dest = libsDir(id)
  rmSync(join(dest, 'site-packages'), { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  const code = "import shutil,sysconfig;shutil.copytree(sysconfig.get_paths()['purelib'],'/pytechie-mirror/site-packages',dirs_exist_ok=True,ignore=shutil.ignore_patterns('__pycache__','*.pyc','*.so','*.dist-info'))"
  const r = await runProc(shim, ['-c', code], { cwd: root, env: { ...shellEnv(), PYTECHIE_MIRROR: dest }, timeout: 900000 })
  keepSourcesOnly(dest)
  if (r.code !== 0) throw new Error(`The libraries could not be copied: ${lastLines(r.stderr || r.stdout)}`)
  if (wc) emit(wc, 'python:log', '✔ Libraries copied for code insight\n')
}

/**
 * debugpy and the debug bootstrap in ~/.pytechie on the server, uploaded from PyTechie's tools once per debugpy
 * build. Returns the folder.
 */
export async function debugpyOnServer(server: DeployServer): Promise<string> {
  const pkg = debugpyPackage()
  if (!pkg) throw new Error('The debugger (debugpy) is not installed in PyTechie tools yet')
  const sftp = await sftpFor(server)
  const home = await call<string>((cb) => sftp.realpath('.', cb))
  const dir = `${home}/.pytechie`
  const stamp = String(Math.floor(statSync(pkg).mtimeMs))
  const have = await call<Buffer>((cb) => sftp.readFile(`${dir}/debugpy.stamp`, cb)).then((b) => b.toString(), () => '')
  if (have !== stamp) {
    await upload(sftp, pkg, `${dir}/dbg/debugpy`)
    await call<void>((cb) => sftp.writeFile(`${dir}/debugpy.stamp`, stamp, cb))
  }
  await scriptsOnServer(server, ['pytechie_debug_remote.py'])
  return dir
}

/** PyTechie's helper scripts (the console kernel, the debug bootstrap) in ~/.pytechie on the server; returns it. */
export async function scriptsOnServer(server: DeployServer, names: string[]): Promise<string> {
  const sftp = await sftpFor(server)
  const dir = `${await call<string>((cb) => sftp.realpath('.', cb))}/.pytechie`
  for (const n of names) await upload(sftp, appResource('python', n), `${dir}/${n}`)
  return dir
}

const skipLib = (n: string): boolean => n === '__pycache__' || n.endsWith('.pyc') || n.endsWith('.so') || n.endsWith('.dist-info')

/** Downloads a server interpreter's site-packages over SFTP, for code insight. */
async function mirrorSsh(server: DeployServer, python: string, id: string): Promise<void> {
  const r = await runRemote(server, `exec ${sq(python)} -c ${sq('import sysconfig;print(sysconfig.get_paths()["purelib"])')}`)
  const purelib = r.stdout.trim().split('\n').pop()
  if (r.code !== 0 || !purelib?.startsWith('/')) throw new Error(`The library folder was not found: ${lastLines(r.stderr)}`)
  const dest = join(libsDir(id), 'site-packages')
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  await download(await sftpFor(server), purelib, dest, dest, skipLib)
  keepSourcesOnly(dest)
}

/** Adds an SSH interpreter: Python's version on the server, and its libraries for code insight. */
async function addSsh(e: IpcMainInvokeEvent, spec: RemoteInterpreter, root: string, servers: DeployServer[]): Promise<{ interpreter: Interpreter; spec: RemoteInterpreter }> {
  const log = (s: string): void => emit(e.sender, 'python:log', s)
  const shim = writeShim(spec, root, servers)
  const server = remoteSpecFor(shim)!.serverConfig!
  log(`$ ssh ${server.user}@${server.host} ${spec.python} --version\n`)
  const r = await runRemote(server, `exec ${sq(spec.python)} -c ${sq(INFO)}`)
  if (r.code !== 0) {
    rmSync(dirname(dirname(shim)), { recursive: true, force: true })
    throw new Error(lastLines(r.stderr || r.stdout) || `exit ${r.code}`)
  }
  const [version, prefix] = JSON.parse(r.stdout.trim().split('\n').pop()!) as [string, string]
  const full: RemoteInterpreter = { ...spec, version, prefix }
  writeShim(full, root, servers)
  log(`✔ Python ${version} in ${prefix}\nDownloading the installed libraries for code insight…\n`)
  await mirrorSsh(server, spec.python, spec.id).then(() => log('✔ Libraries downloaded\n'), (err: Error) => log(`✖ ${err.message}\n`))
  return { interpreter: remoteInterpreterInfo(shim)!, spec: full }
}

export const handlers = {
  /** Adds a container or SSH interpreter: the launcher, the Python version found, its libraries. */
  'remote:addInterpreter': async (e: IpcMainInvokeEvent, spec: RemoteInterpreter, root: string, servers: DeployServer[] = []): Promise<{ interpreter: Interpreter; spec: RemoteInterpreter }> => {
    // shortcut: the launcher is a POSIX shell script; Windows needs a .cmd launcher before these can work there
    if (process.platform === 'win32') throw new Error('Docker and SSH interpreters need macOS or Linux for now. On Windows, run PyTechie inside WSL or use a local interpreter.')
    if (spec.type === 'ssh') return addSsh(e, spec, root, servers)
    const log = (s: string): void => emit(e.sender, 'python:log', s)
    const shim = writeShim(spec, root)
    log(`$ ${spec.type === 'compose' ? `docker compose run ${spec.service}` : `docker run ${spec.image}`} ${spec.python} (the image is pulled or built first when needed)\n`)
    const r = await runProc(shim, ['-c', INFO], { cwd: root, timeout: 900000, onData: (s, stream) => stream === 'stderr' && log(s) })
    if (r.code !== 0) {
      rmSync(dirname(dirname(shim)), { recursive: true, force: true })
      throw new Error(lastLines(r.stderr || r.stdout) || `exit ${r.code}`)
    }
    const [version, prefix] = JSON.parse(r.stdout.trim().split('\n').pop()!) as [string, string]
    const full: RemoteInterpreter = { ...spec, version, prefix }
    writeShim(full, root)
    log(`✔ Python ${version} in ${prefix}\nCopying the installed libraries for code insight…\n`)
    await mirrorLibs(e.sender, shim, root, spec.id).catch((err: Error) => log(`✖ ${err.message}\n`)) // insight only: not fatal
    return { interpreter: remoteInterpreterInfo(shim)!, spec: full }
  },
  /** Rewrites the launchers of a project's container interpreters (on project open); returns id → launcher path. */
  'remote:ensure': (_e: IpcMainInvokeEvent, specs: RemoteInterpreter[], root: string, servers: DeployServer[] = []): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const s of specs ?? []) {
      try {
        out[s.id] = writeShim(s, root, servers)
      } catch {
        /* no Docker CLI, or a spec that does not validate: that interpreter is unavailable */
      }
    }
    return out
  },
  /** Copies the libraries again (after the image changed). */
  'remote:refreshLibs': async (e: IpcMainInvokeEvent, python: string): Promise<void> => {
    const s = remoteSpecFor(python)
    if (!s) throw new Error('Not a Docker or SSH interpreter')
    if (s.serverConfig) await mirrorSsh(s.serverConfig, s.python, s.id)
    else await mirrorLibs(e.sender, python, s.root, s.id)
  }
}
