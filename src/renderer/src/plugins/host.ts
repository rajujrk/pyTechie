import DOMPurify from 'dompurify'
import { icons, Puzzle } from 'lucide-react'
import { marked } from 'marked'
import { createElement, useEffect, useRef, type ComponentType } from 'react'
import type { PluginManifest } from '../../../shared/types'
import { basename, invoke, on } from '../api'
import { registerCommand } from '../commands'
import { errorText, getState, notify, setState, showTool, type ToolSide } from '../store'
import { registerTheme, type UiTheme } from '../themes'
import { currentFile, getActiveEditor, modelFor, onDidSave, openFile, registerFileViewer, selectedText } from '../services/editor'
import { installPackages } from '../services/python'

export interface StatusItem {
  id: string
  plugin: string
  text: string
  tooltip?: string
  onClick?: () => void
}

export interface FileViewer {
  id: string
  extensions: string[]
  render: (el: HTMLElement, ctx: { path: string; api: PluginApi }) => void | (() => void)
}

const viewers = new Map<string, FileViewer>()
let statusItems: StatusItem[] = []
const statusListeners = new Set<() => void>()
const loaded = new Map<string, Array<() => void>>()
export const pluginErrors = new Map<string, string>()

export const getViewer = (id: string): FileViewer | undefined => viewers.get(id)
export const getStatusItems = (): StatusItem[] => statusItems
export const onStatusItems = (fn: () => void): (() => void) => {
  statusListeners.add(fn)
  return () => statusListeners.delete(fn)
}
const emitStatus = (): void => statusListeners.forEach((f) => f())

export const sanitize = (html: string): string => DOMPurify.sanitize(html, { ADD_ATTR: ['target'] })

type Child = Node | string | number | null | undefined | false | Child[]
/** Safe DOM builder for plugins: strings become text nodes, never HTML. */
export function h(tag: string, attrs: Record<string, unknown> | null = null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener)
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k === 'className') el.className = String(v)
    else if (k === 'value' && 'value' in el) (el as HTMLInputElement).value = String(v)
    else if (k === 'checked' && 'checked' in el) (el as HTMLInputElement).checked = !!v
    else el.setAttribute(k, String(v))
  }
  const add = (c: Child): void => {
    if (c == null || c === false) return
    if (Array.isArray(c)) c.forEach(add)
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
  children.forEach(add)
  return el
}
export const renderMarkdown = (md: string): string => sanitize(marked.parse(md, { async: false }) as string)

function iconFor(name?: string): ComponentType<{ size?: number }> {
  return ((name && (icons as Record<string, ComponentType<{ size?: number }>>)[name]) || Puzzle) as ComponentType<{ size?: number }>
}

/** Mounts imperative plugin UI into a React-managed container. */
function mountComponent(render: (el: HTMLElement) => void | (() => void)): ComponentType {
  return function PluginMount() {
    const ref = useRef<HTMLDivElement>(null)
    useEffect(() => {
      if (!ref.current) return
      try {
        const dispose = render(ref.current)
        return () => {
          if (typeof dispose === 'function') dispose()
        }
      } catch (e) {
        ref.current.textContent = `Plugin error: ${errorText(e)}`
      }
    }, [])
    return createElement('div', { ref, className: 'plugin-host', style: { height: '100%', overflow: 'auto' } })
  }
}

export type PluginApi = ReturnType<typeof makeApi>

function makeApi(m: PluginManifest, disposers: Array<() => void>) {
  const track = <T extends () => void>(d: T): T => {
    disposers.push(d)
    return d
  }
  const api = {
    id: m.id,
    version: m.version,
    registerCommand(id: string, title: string, run: () => unknown, keys?: string) {
      return track(registerCommand({ id: `${m.id}.${id}`, title, category: m.name, keys, run }))
    },
    registerToolWindow(def: { id: string; title: string; icon?: string; side?: ToolSide; render: (el: HTMLElement) => void | (() => void) }) {
      const id = `${m.id}.${def.id}`
      const tw = { id, title: def.title, icon: iconFor(def.icon), side: def.side ?? 'right', component: mountComponent(def.render), plugin: m.id }
      setState((s) => ({ toolDefs: [...s.toolDefs.filter((t) => t.id !== id), tw] }))
      return track(() => setState((s) => ({ toolDefs: s.toolDefs.filter((t) => t.id !== id), tool: Object.fromEntries(Object.entries(s.tool).map(([k, v]) => [k, v === id ? null : v])) as typeof s.tool })))
    },
    showToolWindow: (id: string) => showTool(`${m.id}.${id}`),
    /** Runs when the plugin is disabled or uninstalled (timers, global listeners, …). */
    onDispose: (fn: () => void) => {
      track(fn)
    },
    registerFileViewer(def: { id: string; extensions: string[]; render: FileViewer['render'] }) {
      const id = `${m.id}.${def.id}`
      viewers.set(id, { ...def, id, render: (el, c) => def.render(el, { ...c, api }) })
      for (const ext of def.extensions) registerFileViewer(ext.replace(/^\./, ''), id)
      return track(() => viewers.delete(id))
    },
    registerStatusBarItem(item: { id: string; text: string; tooltip?: string; onClick?: () => void }) {
      const it: StatusItem = { ...item, id: `${m.id}.${item.id}`, plugin: m.id }
      statusItems = [...statusItems.filter((s) => s.id !== it.id), it]
      emitStatus()
      track(() => {
        statusItems = statusItems.filter((s) => s.id !== it.id)
        emitStatus()
      })
      return {
        update(text: string, tooltip?: string) {
          statusItems = statusItems.map((s) => (s.id === it.id ? { ...s, text, tooltip: tooltip ?? s.tooltip } : s))
          emitStatus()
        }
      }
    },
    registerTheme: (t: UiTheme) => registerTheme(t),
    workspace: {
      root: () => getState().project?.root ?? null,
      currentFile,
      selectedText,
      openFile: (path: string, line?: number) => openFile(path, { line }),
      currentText: () => {
        const f = currentFile()
        return f ? (modelFor(f)?.getValue() ?? null) : null
      },
      openAsText: (path: string, line?: number) => openFile(path, { line, asText: true }),
      /** the text of a file open in an editor (with unsaved edits), or null */
      textOf: (path: string) => modelFor(path)?.getValue() ?? null,
      readFile: (path: string) => invoke<string>('fs:readFile', path),
      readBase64: (path: string) => invoke<string>('fs:readBase64', path),
      writeFile: (path: string, content: string) => invoke('fs:writeFile', path, content),
      listFiles: () => invoke<string[]>('fs:listFiles', getState().project?.root),
      /** the IDE's Scratches folder (shared by all projects) */
      scratchDir: async () => `${(await invoke<{ userData: string }>('app:info')).userData}/scratches`,
      insertText(text: string) {
        const ed = getActiveEditor()
        const sel = ed?.getSelection()
        if (!ed || !sel) return notify('info', 'Place the caret in an editor first')
        ed.executeEdits(m.id, [{ range: sel, text, forceMoveMarkers: true }])
        ed.focus()
      },
      onDidSave: (cb: (path: string, content: string) => void) => track(onDidSave(cb))
    },
    python: {
      interpreter: () => getState().interpreter?.path ?? null,
      install: (pkgs: string[]) => installPackages(pkgs),
      run: (code: string, args: string[] = [], input?: string) => {
        const py = getState().interpreter?.path
        if (!py) throw new Error('No Python interpreter configured')
        return invoke<{ code: number; stdout: string; stderr: string }>('plugins:exec', py, ['-c', code, ...args], { cwd: getState().project?.root, python: py, input })
      }
    },
    ui: {
      notify: (kind: 'info' | 'success' | 'warning' | 'error', title: string, body?: string) => notify(kind, title, body),
      confirm: async (message: string, detail?: string) => (await invoke<number>('dialog:confirm', message, detail, ['OK', 'Cancel'])) === 0,
      openExternal: (url: string) => invoke('shell:openExternal', url)
    },
    http: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
      invoke<{ status: number; statusText: string; headers: Record<string, string>; body: string; time: number }>('plugins:http', url, init),
    exec: (cmd: string, args: string[], opts?: { cwd?: string; input?: string; timeout?: number }) =>
      invoke<{ code: number; stdout: string; stderr: string }>('plugins:exec', cmd, args, { cwd: getState().project?.root, python: getState().interpreter?.path, ...opts }),
    process: {
      spawn(cmd: string, args: string[], opts: { cwd?: string } = {}) {
        const id = `${m.id}:${Math.random().toString(36).slice(2)}`
        const outs = new Set<(s: string) => void>()
        const exits = new Set<(code: number | null) => void>()
        const off = on<{ id: string; type: 'out' | 'exit'; data?: string; code?: number | null }>('plugins:proc', (ev) => {
          if (ev.id !== id) return
          if (ev.type === 'out') outs.forEach((f) => f(ev.data ?? ''))
          else {
            exits.forEach((f) => f(ev.code ?? null))
            off()
          }
        })
        void invoke('plugins:spawn', id, cmd, args, { cwd: opts.cwd ?? getState().project?.root, python: getState().interpreter?.path })
        const kill = (): void => void invoke('plugins:kill', id)
        track(kill)
        return { onOutput: (f: (s: string) => void) => outs.add(f), onExit: (f: (c: number | null) => void) => exits.add(f), kill }
      }
    },
    terminal: {
      run: (command: string) => window.dispatchEvent(new CustomEvent('pytechie:terminalRun', { detail: command }))
    },
    console: {
      run: (code: string) => {
        showTool('console')
        window.dispatchEvent(new CustomEvent('pytechie:consoleRun', { detail: code }))
      }
    },
    ai: { ask: (prompt: string) => import('../services/ai').then((a) => a.ask(prompt)) },
    // renderDiagrams(el): Mermaid diagrams for ```mermaid blocks already rendered into `el`
    lib: { marked: renderMarkdown, sanitize, basename, h, renderDiagrams: (el: HTMLElement) => import('../components/common').then((m) => m.renderMermaidIn(el)) },
    storage: {
      get: <T>(key: string, fallback: T): T => {
        try {
          const v = localStorage.getItem(`plugin:${m.id}:${key}`)
          return v === null ? fallback : (JSON.parse(v) as T)
        } catch {
          return fallback
        }
      },
      set: (key: string, value: unknown) => localStorage.setItem(`plugin:${m.id}:${key}`, JSON.stringify(value))
    }
  }
  return api
}

export function unloadPlugin(id: string): void {
  const d = loaded.get(id)
  if (!d) return
  d.forEach((fn) => {
    try {
      fn()
    } catch {
      /* ignore */
    }
  })
  loaded.delete(id)
}

export function loadPlugin(m: PluginManifest): void {
  unloadPlugin(m.id)
  const disposers: Array<() => void> = []
  loaded.set(m.id, disposers)
  try {
    // Plugins are trusted local code (same model as editor extensions); they get the documented API object.
    const tag = `${m.id}/${m.main}`.replace(/[^\w./-]/g, '_') // manifest values must not escape the comment
    new Function('pytechie', `"use strict";\n${m.source}\n//# sourceURL=pytechie-plugin://${tag}`)(makeApi(m, disposers))
    pluginErrors.delete(m.id)
  } catch (e) {
    pluginErrors.set(m.id, errorText(e))
    notify('error', `Plugin "${m.name}" failed to load`, errorText(e))
  }
}

export async function loadPlugins(): Promise<PluginManifest[]> {
  const list = await invoke<PluginManifest[]>('plugins:list').catch(() => [])
  for (const m of list) if (m.enabled) loadPlugin(m)
  return list
}

export const isLoaded = (id: string): boolean => loaded.has(id)
