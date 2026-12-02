import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'

const EVENTS = new Set([
  'menu:command',
  'mcp:call',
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
  // paths reach the renderer with forward slashes on Windows too (C:/a/b), like every IPC result
  pathForFile: (file: File) => {
    const p = webUtils.getPathForFile(file)
    return process.platform === 'win32' ? p.replace(/\\/g, '/') : p
  },
  platform: process.platform,
  // the system spell checker (on macOS the one in System Settings, with its languages and learned words)
  spell: {
    misspelled: (words: string[]) => words.map((w) => webFrame.isWordMisspelled(w)),
    suggest: (word: string) => webFrame.getWordSuggestions(word)
  }
})
