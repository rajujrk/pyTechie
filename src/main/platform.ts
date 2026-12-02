import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * What differs between macOS, Windows and Linux, in one place: where a virtual environment keeps its interpreter,
 * which shell runs a command line, and how paths travel to the renderer (always with forward slashes, which
 * Windows accepts too, so the UI code handles one path form).
 */
export const isWin = process.platform === 'win32'
export const isMac = process.platform === 'darwin'
export const isLinux = process.platform === 'linux'

/** The folder of a virtual environment that holds its executables: Scripts on Windows, bin elsewhere. */
export const envBinDir = (prefix: string, win = isWin): string => join(prefix, win ? 'Scripts' : 'bin')

/** An executable inside a virtual environment (python, ruff, basedpyright…), with .exe on Windows. */
export const envExe = (prefix: string, name: string, win = isWin): string => join(envBinDir(prefix, win), win ? `${name}.exe` : name)

/** The interpreter of a venv or conda prefix. On Windows a venv has Scripts\python.exe and a conda prefix python.exe. */
export function envPython(prefix: string, win = isWin): string {
  if (!win) return join(prefix, 'bin', 'python')
  const venv = join(prefix, 'Scripts', 'python.exe')
  const conda = join(prefix, 'python.exe')
  return existsSync(venv) || !existsSync(conda) ? venv : conda
}

/** The environment prefix of an interpreter path (the inverse of envPython). */
export function prefixOf(python: string, win = isWin): string {
  const parts = python.split(/[\\/]/)
  parts.pop() // python / python.exe
  const last = parts[parts.length - 1]?.toLowerCase()
  if (last === (win ? 'scripts' : 'bin')) parts.pop()
  return parts.join(win ? '\\' : '/')
}

/** argv that runs one command line in the platform shell: cmd.exe on Windows, a login sh elsewhere. */
export function shellArgv(line: string, env: NodeJS.ProcessEnv = process.env, win = isWin): { cmd: string; args: string[] } {
  if (win) return { cmd: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', line] }
  return { cmd: env.SHELL || '/bin/sh', args: ['-lc', line] }
}

/** The interactive shell for terminals: PowerShell on Windows, the user's shell elsewhere. */
export function terminalShell(env: NodeJS.ProcessEnv = process.env, win = isWin): { cmd: string; args: string[] } {
  if (win) return { cmd: 'powershell.exe', args: ['-NoLogo'] }
  return { cmd: env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash'), args: ['-l'] }
}

/** A Windows path for the renderer: C:\a\b → C:/a/b (Windows APIs accept both). Other paths are unchanged. */
export const slash = (p: string): string => (/^(?:[A-Za-z]:\\|\\\\)/.test(p) ? p.replace(/\\/g, '/') : p)

/**
 * Converts every Windows path inside an IPC result (strings, arrays, plain objects) to forward slashes. Only whole
 * strings that are a path (a drive or UNC prefix, one line) change, so file contents and messages are left alone.
 */
export function slashDeep<T>(v: T): T {
  if (typeof v === 'string') return (v.length < 4096 && !v.includes('\n') ? slash(v) : v) as T
  if (Array.isArray(v)) return v.map(slashDeep) as T
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = slashDeep(x)
    return out as T
  }
  return v
}
