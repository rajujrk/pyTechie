import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { shell, type IpcMainInvokeEvent } from 'electron'
import type { PluginManifest } from '../shared/types'
import { loadSettings, userDir } from './settings'
import { appResource, emit, runProc, pythonEnv } from './util'

const userPluginDir = (): string => {
  const d = join(userDir(), 'plugins')
  mkdirSync(d, { recursive: true })
  return d
}

function readManifest(dir: string, bundled: boolean, disabled: string[]): PluginManifest | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')) as Partial<PluginManifest>
    if (!m.id || !m.name || !m.main) return null
    const mainFile = join(dir, m.main)
    if (!mainFile.startsWith(dir) || !existsSync(mainFile)) return null
    return {
      id: m.id,
      name: m.name,
      version: m.version ?? '0.0.0',
      description: m.description ?? '',
      author: m.author,
      main: m.main,
      bundled,
      enabled: !disabled.includes(m.id),
      dir,
      source: readFileSync(mainFile, 'utf8')
    }
  } catch {
    return null
  }
}

export function listPlugins(): PluginManifest[] {
  const disabled = loadSettings().disabledPlugins
  const out: PluginManifest[] = []
  const seen = new Set<string>()
  for (const [base, bundled] of [
    [userPluginDir(), false],
    [appResource('plugins'), true]
  ] as const) {
    if (!existsSync(base)) continue
    for (const name of readdirSync(base)) {
      const m = readManifest(join(base, name), bundled, disabled)
      if (m && !seen.has(m.id)) {
        seen.add(m.id)
        out.push(m)
      }
    }
  }
  return out.sort((a, b) => Number(b.bundled) - Number(a.bundled) || a.name.localeCompare(b.name))
}

export const handlers = {
  'plugins:list': () => listPlugins(),
  'plugins:install': (_e: IpcMainInvokeEvent, from: string) => {
    const m = readManifest(from, false, [])
    if (!m) throw new Error('Not a PyTechie plugin: plugin.json with id, name and main is required')
    const dest = join(userPluginDir(), m.id.replace(/[^\w.-]/g, '_'))
    cpSync(from, dest, { recursive: true, force: true })
    return m.id
  },
  'plugins:uninstall': async (_e: IpcMainInvokeEvent, id: string) => {
    const m = listPlugins().find((p) => p.id === id)
    if (!m) throw new Error('Plugin not found')
    if (m.bundled) throw new Error('Bundled plugins can be disabled but not uninstalled')
    await shell.trashItem(m.dir)
  },
  'plugins:openFolder': () => shell.openPath(userPluginDir()),
  // capabilities exposed to plugins (plugins are trusted local code, like editor extensions)
  'plugins:http': async (_e: IpcMainInvokeEvent, url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    if (!/^https?:\/\//.test(url)) throw new Error('Only http(s) requests are allowed')
    const started = Date.now()
    const res = await fetch(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body })
    const text = await res.text()
    return { status: res.status, statusText: res.statusText, headers: Object.fromEntries(res.headers.entries()), body: text, time: Date.now() - started }
  },
  'plugins:exec': (_e: IpcMainInvokeEvent, cmd: string, args: string[], opts: { cwd?: string; input?: string; python?: string; timeout?: number } = {}) =>
    runProc(cmd, args, { cwd: opts.cwd, input: opts.input, timeout: opts.timeout ?? 120000, env: pythonEnv(opts.python) }),
  // long-running background processes owned by a plugin (e.g. TensorBoard)
  'plugins:spawn': (e: IpcMainInvokeEvent, id: string, cmd: string, args: string[], opts: { cwd?: string; python?: string } = {}) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, env: pythonEnv(opts.python) })
    bg.set(id, p)
    p.stdout.on('data', (d: Buffer) => emit(e.sender, 'plugins:proc', { id, type: 'out', data: d.toString() }))
    p.stderr.on('data', (d: Buffer) => emit(e.sender, 'plugins:proc', { id, type: 'out', data: d.toString() }))
    p.on('error', (err) => emit(e.sender, 'plugins:proc', { id, type: 'out', data: `${err.message}\n` }))
    p.on('close', (code) => {
      bg.delete(id)
      emit(e.sender, 'plugins:proc', { id, type: 'exit', code })
    })
  },
  'plugins:kill': (_e: IpcMainInvokeEvent, id: string) => {
    bg.get(id)?.kill('SIGTERM')
  }
}

const bg = new Map<string, ChildProcessWithoutNullStreams>()
export const killPluginProcesses = (): void => bg.forEach((p) => p.kill('SIGKILL'))
