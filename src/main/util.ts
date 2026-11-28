import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, type WebContents } from 'electron'

export function emit(wc: WebContents | undefined | null, channel: string, payload: unknown): void {
  if (wc && !wc.isDestroyed()) wc.send(channel, payload)
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface ExecOptions extends SpawnOptions {
  input?: string
  timeout?: number
  onData?: (chunk: string, stream: 'stdout' | 'stderr') => void
}

/** Run a process to completion, collecting output. Never rejects on non-zero exit. */
export function runProc(cmd: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    const { input, timeout, onData, ...spawnOpts } = opts
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawn(cmd, args, { env: shellEnv(), ...spawnOpts })
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e) })
      return
    }
    const timer = timeout ? setTimeout(() => child.kill('SIGKILL'), timeout) : undefined
    child.stdout?.on('data', (d: Buffer) => {
      const s = d.toString()
      stdout += s
      onData?.(s, 'stdout')
    })
    child.stderr?.on('data', (d: Buffer) => {
      const s = d.toString()
      stderr += s
      onData?.(s, 'stderr')
    })
    child.on('error', (e) => {
      if (timer) clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: stderr + String(e) })
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
    if (input !== undefined) child.stdin?.end(input)
  })
}

let cachedEnv: NodeJS.ProcessEnv | null = null

/**
 * GUI apps on macOS get a minimal PATH. Resolve the user's login-shell environment once
 * (like VS Code) so Homebrew/pyenv/conda/uv interpreters are discoverable.
 */
export async function resolveShellEnv(): Promise<void> {
  if (cachedEnv) return
  const shell = process.env.SHELL || '/bin/zsh'
  const mark = '__PYTECHIE_ENV__'
  const res = await runProc(shell, ['-ilc', `echo ${mark}; env; echo ${mark}`], { timeout: 8000, env: process.env })
  const env: NodeJS.ProcessEnv = { ...process.env }
  const part = res.stdout.split(mark)[1]
  if (part) {
    for (const line of part.split('\n')) {
      const i = line.indexOf('=')
      if (i > 0) env[line.slice(0, i)] = line.slice(i + 1)
    }
  }
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', join(process.env.HOME ?? '', '.local/bin'), join(process.env.HOME ?? '', '.cargo/bin')]
  const parts = (env.PATH ?? '').split(':')
  for (const p of extra) if (!parts.includes(p) && existsSync(p)) parts.push(p)
  env.PATH = parts.filter(Boolean).join(':')
  delete env.ELECTRON_RUN_AS_NODE
  cachedEnv = env
}

export function shellEnv(): NodeJS.ProcessEnv {
  return cachedEnv ?? process.env
}

/** Resolve a path inside the app (works both in dev and in the packaged, asar-unpacked app). */
export function appResource(...p: string[]): string {
  // dev: __dirname is always <repo>/out/main, regardless of how Electron was launched
  const base = app.isPackaged ? app.getAppPath().replace('app.asar', 'app.asar.unpacked') : join(__dirname, '..', '..')
  return join(base, ...p)
}

export function which(cmd: string): string | null {
  for (const dir of (shellEnv().PATH ?? '').split(':')) {
    const p = join(dir, cmd)
    if (dir && existsSync(p)) return p
  }
  return null
}

/** Environment for running a project interpreter: activates its venv like `source bin/activate`. */
export function pythonEnv(python: string | undefined, extra: Record<string, string> = {}, projectRoot?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...shellEnv(), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...extra }
  if (python) {
    const bin = python.replace(/\/[^/]+$/, '')
    const prefix = bin.replace(/\/bin$/, '')
    if (existsSync(join(prefix, 'pyvenv.cfg'))) {
      env.VIRTUAL_ENV = prefix
      env.PATH = `${bin}:${env.PATH ?? ''}`
      delete env.PYTHONHOME
    } else if (existsSync(join(prefix, 'conda-meta'))) {
      env.CONDA_PREFIX = prefix
      env.PATH = `${bin}:${env.PATH ?? ''}`
    }
  }
  if (projectRoot) env.PYTHONPATH = [projectRoot, extra.PYTHONPATH ?? env.PYTHONPATH].filter(Boolean).join(':')
  return env
}
