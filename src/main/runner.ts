import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { coverageArgs, coverageSummary, parseJunit, splitArgs } from '../shared/parse'
import type { RunConfig } from '../shared/types'
import { call, execRemote, remoteOf, sftpFor, sq, syncProject } from './remote'
import { containerTempDir, remoteSpecFor } from './remoteInterp'
import { shellArgv } from './platform'
import { appResource, emit, pythonEnv, runProc, shellEnv } from './util'

interface RunProc {
  proc: { stdin: NodeJS.WritableStream | null; kill(signal: 'SIGTERM' | 'SIGKILL'): unknown }
  wc: WebContents
  started: number
  junit?: string
}

const procs = new Map<string, RunProc>()

export function commandFor(cfg: RunConfig, python: string, root: string, junit?: string): { cmd: string; args: string[]; cwd: string } {
  const cwd = cfg.cwd ? (isAbsolute(cfg.cwd) ? cfg.cwd : join(root, cfg.cwd)) : root
  const args = splitArgs(cfg.args || '')
  switch (cfg.type) {
    case 'module':
      return { cmd: python, args: ['-u', '-m', cfg.target, ...args], cwd }
    case 'pytest':
      return {
        cmd: python,
        args: ['-m', 'pytest', ...(cfg.target ? [cfg.target] : []), '-v', '--color=no', '-o', 'junit_family=xunit1', `--junitxml=${junit}`, ...args],
        cwd
      }
    case 'shell':
      return { ...shellArgv(cfg.target + (cfg.args ? ' ' + cfg.args : ''), shellEnv()), cwd }
    default:
      return { cmd: python, args: ['-u', isAbsolute(cfg.target) ? cfg.target : join(root, cfg.target), ...args], cwd }
  }
}

function run(wc: WebContents, id: string, cfg: RunConfig, python: string, root: string, opts: { coverage?: boolean } = {}): { cmd: string; args: string[] } {
  if (cfg.type !== 'shell' && (!python || !existsSync(python))) throw new Error('No Python interpreter configured for this project')
  // a container interpreter writes these files: it gets its own temp folder, not this machine's
  const tmp = remoteSpecFor(cfg.interpreter || python) ? containerTempDir() : tmpdir()
  const junit = cfg.type === 'pytest' ? join(tmp, `pytechie-junit-${id}.xml`) : undefined
  const { cmd, args: plainArgs, cwd } = commandFor(cfg, cfg.interpreter || python, root, junit)
  // Run with Coverage: coverage.py records line coverage of the project's files
  const covData = opts.coverage && cfg.type !== 'shell' ? join(tmp, `pytechie-cov-${id}`) : undefined
  const args = covData ? coverageArgs(plainArgs, covData, root) : plainArgs
  // "Show plots in tool window": a matplotlib backend writes figures into a watched folder
  const plotDir = join(tmp, `pytechie-plots-${id}`)
  mkdirSync(plotDir, { recursive: true })
  const env = pythonEnv(
    cfg.interpreter || python,
    // keep the configuration's own PYTHONPATH; the plot backend's folder is added in front of it
    // PYTECHIE_RUN: a container interpreter adds its run options (published ports) for runs only
    { MPLBACKEND: 'module://pytechie_mpl_backend', PYTECHIE_PLOT_DIR: plotDir, FORCE_COLOR: '0', PYTECHIE_RUN: '1', ...cfg.env, PYTHONPATH: [appResource('python', 'mpl'), cfg.env.PYTHONPATH].filter(Boolean).join(delimiter) },
    root
  )
  const plotWatcher = watch(plotDir, (_ev, f) => {
    const file = f?.toString()
    if (!file?.endsWith('.png')) return
    const p = join(plotDir, file)
    if (!existsSync(p)) return
    try {
      emit(wc, 'run:plot', { id, png: readFileSync(p).toString('base64') })
      rmSync(p, { force: true })
    } catch {
      /* raced with a second event for the same file */
    }
  })
  const proc = spawn(cmd, args, { cwd, env })
  const r: RunProc = { proc, wc, started: Date.now(), junit }
  procs.set(id, r)
  proc.stdout?.on('data', (d: Buffer) => emit(wc, 'run:output', { id, stream: 'stdout', text: d.toString() }))
  proc.stderr?.on('data', (d: Buffer) => emit(wc, 'run:output', { id, stream: 'stderr', text: d.toString() }))
  proc.on('error', (e) => emit(wc, 'run:output', { id, stream: 'stderr', text: `Failed to start: ${e.message}\n` }))
  proc.on('close', async (code, signal) => {
    procs.delete(id)
    if (covData && existsSync(covData)) {
      const json = `${covData}.json`
      try {
        const r = await runProc(cmd, ['-m', 'coverage', 'json', '--data-file', covData, '-o', json, '-q'], { cwd, env, timeout: 120000 })
        if (r.code === 0) emit(wc, 'run:coverage', { id, ...coverageSummary(JSON.parse(readFileSync(json, 'utf8')), cwd) })
        else emit(wc, 'run:output', { id, stream: 'stderr', text: `coverage report failed: ${r.stderr.trim()}\n` })
      } catch (e) {
        emit(wc, 'run:output', { id, stream: 'stderr', text: `coverage report failed: ${e instanceof Error ? e.message : String(e)}\n` })
      } finally {
        rmSync(covData, { force: true })
        rmSync(json, { force: true })
      }
    }
    setTimeout(() => {
      plotWatcher.close()
      rmSync(plotDir, { recursive: true, force: true })
    }, 1500)
    if (junit && existsSync(junit)) {
      try {
        emit(wc, 'run:tests', { id, tests: parseJunit(readFileSync(junit, 'utf8')) })
      } finally {
        rmSync(junit, { force: true })
      }
    }
    emit(wc, 'run:exit', { id, code, signal, duration: Date.now() - r.started })
  })
  return { cmd, args }
}

/**
 * A run with an SSH interpreter: changed project files are uploaded to the server's mapped folder, the command runs
 * there with paths mapped to it, and paths in the output are mapped back so tracebacks lead to the local files.
 */
async function runSsh(wc: WebContents, id: string, cfg: RunConfig, python: string, root: string, opts: { coverage?: boolean }): Promise<{ cmd: string; args: string[] }> {
  const spec = remoteSpecFor(python)!
  const server = spec.serverConfig!
  if (opts.coverage) throw new Error('Run with Coverage needs a local or Docker interpreter')
  const say = (text: string): void => emit(wc, 'run:output', { id, stream: 'stdout', text })
  say(`Uploading changed files to ${server.user}@${server.host}:${server.root}…\n`)
  const n = await syncProject(server, root)
  say(`${n} file${n === 1 ? '' : 's'} uploaded\n`)
  const remote = (p: string): string => (isAbsolute(p) ? remoteOf(server, root, p) : p)
  const junit = cfg.type === 'pytest' ? `/tmp/pytechie-junit-${id}.xml` : undefined
  const { cmd, args, cwd } = commandFor({ ...cfg, target: cfg.type === 'script' ? remote(cfg.target) : cfg.target, cwd: cfg.cwd ? remote(cfg.cwd) : '' }, spec.python, server.root, junit)
  const env: Record<string, string> = { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', MPLBACKEND: 'Agg', ...cfg.env, PYTHONPATH: [server.root, cfg.env.PYTHONPATH].filter(Boolean).join(':') }
  for (const k of Object.keys(env)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`Not an environment variable name: ${k}`)
  const line = `cd ${sq(cwd)} && exec env ${Object.entries(env).map(([k, v]) => sq(`${k}=${v}`)).join(' ')} ${[cmd, ...args].map(sq).join(' ')}`
  const proc = await execRemote(server, line)
  const started = Date.now()
  procs.set(id, { proc, wc, started })
  const local = (t: string): string => t.split(`${server.root}/`).join(`${root}/`)
  proc.stdout.on('data', (d: Buffer) => emit(wc, 'run:output', { id, stream: 'stdout', text: local(d.toString()) }))
  proc.stderr.on('data', (d: Buffer) => emit(wc, 'run:output', { id, stream: 'stderr', text: local(d.toString()) }))
  proc.on('close', async (code: number | null, signal: string | null) => {
    procs.delete(id)
    if (junit) {
      try {
        const sftp = await sftpFor(server)
        const xml = await call<Buffer>((cb) => sftp.readFile(junit, cb))
        emit(wc, 'run:tests', { id, tests: parseJunit(local(xml.toString('utf8'))) })
        await call<void>((cb) => sftp.unlink(junit, cb))
      } catch {
        /* pytest did not get as far as writing its report */
      }
    }
    emit(wc, 'run:exit', { id, code, signal, duration: Date.now() - started })
  })
  return { cmd: `ssh ${server.user}@${server.host}`, args: [cmd, ...args] }
}

function stop(id: string): void {
  const r = procs.get(id)
  if (!r) return
  r.proc.kill('SIGTERM')
  setTimeout(() => {
    if (procs.has(id)) r.proc.kill('SIGKILL')
  }, 3000)
}

export function stopAll(): void {
  for (const r of procs.values()) r.proc.kill('SIGKILL')
}

export const handlers = {
  'run:start': (e: IpcMainInvokeEvent, id: string, cfg: RunConfig, python: string, root: string, opts?: { coverage?: boolean }) =>
    cfg.type !== 'shell' && remoteSpecFor(cfg.interpreter || python)?.serverConfig ? runSsh(e.sender, id, cfg, cfg.interpreter || python, root, opts ?? {}) : run(e.sender, id, cfg, python, root, opts),
  'run:stop': (_e: IpcMainInvokeEvent, id: string) => stop(id),
  'run:input': (_e: IpcMainInvokeEvent, id: string, text: string) => {
    procs.get(id)?.proc.stdin?.write(text)
  }
}
