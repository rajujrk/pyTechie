/// <reference path="../../preload/index.d.ts" />

/** Thin typed wrapper over the preload bridge. All main-process failures surface as rejected promises. */
export const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => window.api.invoke<T>(channel, ...args)

export function on<T>(channel: string, cb: (payload: T) => void): () => void {
  return window.api.on(channel, cb as (p: never) => void)
}

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

export const basename = (p: string): string => p.split('/').filter(Boolean).pop() ?? p
export const dirname = (p: string): string => p.replace(/\/[^/]+\/?$/, '') || '/'
export const extname = (p: string): string => {
  const b = basename(p)
  const i = b.lastIndexOf('.')
  return i > 0 ? b.slice(i + 1).toLowerCase() : ''
}
export const joinPath = (...parts: string[]): string => parts.join('/').replace(/\/+/g, '/')
export const relPath = (root: string, p: string): string => (p.startsWith(root + '/') ? p.slice(root.length + 1) : p)
