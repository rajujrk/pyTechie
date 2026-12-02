/// <reference path="../../preload/index.d.ts" />

/** Thin typed wrapper over the preload bridge. All main-process failures surface as rejected promises. */
export const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => window.api.invoke<T>(channel, ...args)

export function on<T>(channel: string, cb: (payload: T) => void): () => void {
  return window.api.on(channel, cb as (p: never) => void)
}

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

/** The platform the app runs on. Paths in the renderer always use forward slashes (C:/a/b on Windows). */
export const platform = window.api?.platform ?? 'darwin'
export const isMac = platform === 'darwin'
export const isWin = platform === 'win32'
/** The separator of PATH-like variables (PYTHONPATH): ; on Windows, : elsewhere. */
export const pathListSep = isWin ? ';' : ':'
/** argv that runs one command line in the platform shell (File Watchers, before-launch tasks). */
export const shellArgv = (line: string): [string, string[]] =>
  isWin ? ['cmd.exe', ['/d', '/s', '/c', line]] : isMac ? ['/bin/zsh', ['-lc', line]] : ['/bin/sh', ['-lc', line]]
/** An absolute path: /a/b, C:/a/b or //server/share. */
export const isAbsPath = (p: string): boolean => /^(?:\/|[A-Za-z]:[\\/])/.test(p)
/** The file path of a Monaco file URI: Uri.file('C:/a/b.py').path is /C:/a/b.py, this gives C:/a/b.py back. */
export const uriPath = (uri: { path: string }): string => uri.path.replace(/^\/([A-Za-z]:)/, '$1')

export const basename = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p
export const dirname = (p: string): string => p.replace(/[\\/][^\\/]+[\\/]?$/, '') || '/'
export const extname = (p: string): string => {
  const b = basename(p)
  const i = b.lastIndexOf('.')
  return i > 0 ? b.slice(i + 1).toLowerCase() : ''
}
export const joinPath = (...parts: string[]): string => parts.join('/').replace(/\/+/g, '/')
export const relPath = (root: string, p: string): string => (p.startsWith(root + '/') ? p.slice(root.length + 1) : p)
