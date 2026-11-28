import { contextBridge, ipcRenderer, webUtils } from 'electron'

const EVENTS = new Set([
  'menu:command',
  'fs:changed',
  'git:changed',
  'git:progress',
  'python:log',
  'tools:log',
  'tools:ready',
  'kernel:msg',
  'run:output',
  'run:exit',
  'run:tests',
  'run:coverage',
  'run:plot',
  'pty:data',
  'pty:exit',
  'dbg:event',
  'ai:delta',
  'ai:done',
  'plugins:proc',
  'db:progress',
  'db:reset'
])

contextBridge.exposeInMainWorld('api', {
  invoke: async (channel: string, ...args: unknown[]) => {
    const r = (await ipcRenderer.invoke(channel, ...args)) as { ok: boolean; value?: unknown; error?: string }
    if (!r.ok) throw new Error(r.error)
    return r.value
  },
  on: (channel: string, cb: (payload: unknown) => void) => {
    if (!EVENTS.has(channel)) throw new Error(`unknown event channel ${channel}`)
    const fn = (_e: unknown, payload: unknown): void => cb(payload)
    ipcRenderer.on(channel, fn)
    return () => ipcRenderer.removeListener(channel, fn)
  },
  pathForFile: (file: File) => webUtils.getPathForFile(file)
})
