import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { app, type WebContents } from 'electron'
import { isMac, isWin, prefixOf, slashDeep } from './platform'

// events that carry file paths: on Windows they reach the renderer with forward slashes, like IPC results
const PATH_EVENTS = new Set(['fs:changed', 'git:changed', 'run:coverage', 'run:tests', 'menu:openPath'])

export function emit(wc: WebContents | undefined | null, channel: string, payload: unknown): void {
  if (wc && !wc.isDestroyed()) wc.send(channel, isWin && PATH_EVENTS.has(channel) ? slashDeep(payload) : payload)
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
      if (isWin && /\.(cmd|bat)$/i.test(cmd)) {
        const q = (a: string): string => `"${a.replace(/"/g, '""')}"`
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[cmd, ...args].map(q).join(' ')}"`], { env: shellEnv(), windowsVerbatimArguments: true, ...spawnOpts })
      } else child = spawn(cmd, args, { env: shellEnv(), ...spawnOpts })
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
 * GUI apps on macOS (and Linux desktop launchers) get a minimal PATH. Resolve the user's login-shell environment
 * once (like VS Code) so Homebrew/pyenv/conda/uv interpreters are discoverable. Windows apps inherit the user's
 * environment already; there PATH is only normalised to one key.
 */
export async function resolveShellEnv(): Promise<void> {
  if (cachedEnv) return
  const env: NodeJS.ProcessEnv = { ...process.env }
  const home = process.env.HOME || process.env.USERPROFILE || ''
  let extra: string[]
  if (isWin) {
    // the Windows environment is case-insensitive (Path / PATH); a plain copy is not, so keep exactly one key
    const path = process.env.PATH ?? ''
    for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k]
    env.PATH = path
    extra = [join(home, '.local', 'bin'), join(home, '.cargo', 'bin'), join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Launcher')]
  } else {
    const shell = process.env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash')
    const mark = '__PYTECHIE_ENV__'
    const res = await runProc(shell, ['-ilc', `echo ${mark}; env; echo ${mark}`], { timeout: 8000, env: process.env })
    const part = res.stdout.split(mark)[1]
    if (part) {
      for (const line of part.split('\n')) {
        const i = line.indexOf('=')
        if (i > 0) env[line.slice(0, i)] = line.slice(i + 1)
      }
    }
    extra = [...(isMac ? ['/opt/homebrew/bin'] : []), '/usr/local/bin', join(home, '.local/bin'), join(home, '.cargo/bin')]
  }
  const parts = (env.PATH ?? '').split(delimiter)
  for (const p of extra) if (!parts.includes(p) && existsSync(p)) parts.push(p)
  env.PATH = parts.filter(Boolean).join(delimiter)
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

/** The full path of a program on PATH; on Windows also with the PATHEXT extensions (.exe, .cmd, …). */
export function which(cmd: string): string | null {
  const env = shellEnv()
  const exts = isWin && !/\.\w+$/.test(cmd) ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const p = join(dir, cmd + ext.toLowerCase())
      if (existsSync(p)) return p
    }
  }
  return null
}

/** Environment for running a project interpreter: activates its venv like `source bin/activate`. */
export function pythonEnv(python: string | undefined, extra: Record<string, string> = {}, projectRoot?: string): NodeJS.ProcessEnv {
  // PYTECHIE_ENV names the variables a container interpreter's launcher passes into the container
  const env: NodeJS.ProcessEnv = { ...shellEnv(), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...extra, PYTECHIE_ENV: Object.keys(extra).join(' ') }
  if (python) {
    const bin = dirname(python)
    const prefix = prefixOf(python)
    if (existsSync(join(prefix, 'pyvenv.cfg'))) {
      env.VIRTUAL_ENV = prefix
      env.PATH = `${bin}${delimiter}${env.PATH ?? ''}`
      delete env.PYTHONHOME
    } else if (existsSync(join(prefix, 'conda-meta'))) {
      env.CONDA_PREFIX = prefix
      // a Windows conda prefix keeps python.exe at its root and the other tools in Scripts / Library\bin
      env.PATH = [bin, ...(isWin ? [join(prefix, 'Scripts'), join(prefix, 'Library', 'bin')] : []), env.PATH ?? ''].join(delimiter)
    }
  }
  if (projectRoot) env.PYTHONPATH = [projectRoot, extra.PYTHONPATH ?? env.PYTHONPATH].filter(Boolean).join(delimiter)
  return env
}
