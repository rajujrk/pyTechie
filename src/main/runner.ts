import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, watch } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { coverageArgs, coverageSummary, parseJunit, splitArgs } from '../shared/parse'
import type { RunConfig } from '../shared/types'
import { appResource, emit, pythonEnv, runProc, shellEnv } from './util'

interface RunProc {
  proc: ChildProcess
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
      return { cmd: shellEnv().SHELL || '/bin/zsh', args: ['-lc', cfg.target + (cfg.args ? ' ' + cfg.args : '')], cwd }
    default:
      return { cmd: python, args: ['-u', isAbsolute(cfg.target) ? cfg.target : join(root, cfg.target), ...args], cwd }
  }
}

function run(wc: WebContents, id: string, cfg: RunConfig, python: string, root: string, opts: { coverage?: boolean } = {}): { cmd: string; args: string[] } {
  if (cfg.type !== 'shell' && (!python || !existsSync(python))) throw new Error('No Python interpreter configured for this project')
  const junit = cfg.type === 'pytest' ? join(tmpdir(), `pytechie-junit-${id}.xml`) : undefined
  const { cmd, args: plainArgs, cwd } = commandFor(cfg, cfg.interpreter || python, root, junit)
  // Run with Coverage: coverage.py records line coverage of the project's files
  const covData = opts.coverage && cfg.type !== 'shell' ? join(tmpdir(), `pytechie-cov-${id}`) : undefined
  const args = covData ? coverageArgs(plainArgs, covData, root) : plainArgs
  // "Show plots in tool window": a matplotlib backend writes figures into a watched folder
  const plotDir = join(tmpdir(), `pytechie-plots-${id}`)
  mkdirSync(plotDir, { recursive: true })
  const env = pythonEnv(
    cfg.interpreter || python,
    // keep the configuration's own PYTHONPATH; the plot backend's folder is added in front of it
    { MPLBACKEND: 'module://pytechie_mpl_backend', PYTECHIE_PLOT_DIR: plotDir, FORCE_COLOR: '0', ...cfg.env, PYTHONPATH: [appResource('python', 'mpl'), cfg.env.PYTHONPATH].filter(Boolean).join(':') },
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
  'run:start': (e: IpcMainInvokeEvent, id: string, cfg: RunConfig, python: string, root: string, opts?: { coverage?: boolean }) => run(e.sender, id, cfg, python, root, opts),
  'run:stop': (_e: IpcMainInvokeEvent, id: string) => stop(id),
  'run:input': (_e: IpcMainInvokeEvent, id: string, text: string) => {
    procs.get(id)?.proc.stdin?.write(text)
  }
}
