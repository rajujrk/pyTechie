import { platformKeys } from '../../shared/keymap'
import { isMac } from './api'
import { getState } from './store'

export interface Command {
  id: string
  title: string
  category?: string
  keys?: string
  when?: () => boolean
  run: (...args: unknown[]) => unknown
}

const registry = new Map<string, Command>()
const listeners = new Set<() => void>()

export function registerCommand(cmd: Command): () => void {
  // shortcuts are written for macOS; on Windows and Linux each command gets that platform's keys (shared/keymap.ts)
  registry.set(cmd.id, isMac ? cmd : { ...cmd, keys: platformKeys(cmd.id, cmd.keys, false) })
  listeners.forEach((l) => l())
  return () => {
    registry.delete(cmd.id)
    listeners.forEach((l) => l())
  }
}

export const allCommands = (): Command[] => [...registry.values()]
export const getCommand = (id: string): Command | undefined => registry.get(id)
export const onCommandsChanged = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export async function executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
  const c = registry.get(id)
  if (!c) {
    console.warn('unknown command', id)
    return undefined
  }
  return c.run(...args)
}

const ORDER = ['Ctrl', 'Cmd', 'Alt', 'Shift']

export function normalizeKeys(keys: string): string {
  const parts = keys.split('+').map((p) => p.trim())
  const mods = ORDER.filter((m) => parts.some((p) => p.toLowerCase() === m.toLowerCase() || (m === 'Cmd' && /^(meta|mod)$/i.test(p)) || (m === 'Alt' && /^option$/i.test(p))))
  const key = parts.find((p) => !/^(ctrl|cmd|meta|mod|alt|option|shift)$/i.test(p)) ?? ''
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+')
}

const CODE_MAP: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
  Backquote: '`',
  Semicolon: ';',
  Quote: "'",
  Space: 'Space'
}

export function eventKeys(e: KeyboardEvent): string {
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.metaKey) mods.push('Cmd')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  let k: string
  if (e.code.startsWith('Key')) k = e.code.slice(3)
  else if (e.code.startsWith('Digit')) k = e.code.slice(5)
  else if (CODE_MAP[e.code]) k = CODE_MAP[e.code]
  else k = e.key.length === 1 ? e.key.toUpperCase() : e.key
  return [...mods, k].join('+')
}

export function keysFor(cmd: Command): string | undefined {
  const o = getState().settings?.keymapOverrides?.[cmd.id]
  return o !== undefined ? o || undefined : cmd.keys
}

export function prettyKeys(keys?: string): string {
  if (!keys) return ''
  if (!isMac) return keys === 'Shift+Shift' ? 'Shift Shift' : normalizeKeys(keys).replace(/\bArrow(Left|Right|Up|Down)\b/g, '$1')
  if (keys === 'Shift+Shift') return '⇧⇧'
  const sym: Record<string, string> = { Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Escape: '⎋', ArrowUp: '↑', ArrowDown: '↓', Space: '␣', Backspace: '⌫' }
  return normalizeKeys(keys)
    .split('+')
    .map((p) => sym[p] ?? p)
    .join('')
}

let lastShift = 0
let shiftChord = false // Shift was held while another key was pressed (e.g. typing a capital)

/** Global IDE keymap. Runs in the capture phase so IDE shortcuts win over Monaco's defaults. */
export function installKeymap(): () => void {
  const down = (e: KeyboardEvent): void => {
    if (e.key !== 'Shift') {
      lastShift = 0 // any other key breaks a double-Shift sequence
      if (e.shiftKey) shiftChord = true
    }
    if (e.key === 'Shift' || e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt') return
    const inTerminal = (e.target as HTMLElement | null)?.closest?.('.xterm')
    const combo = eventKeys(e)
    // let the shell receive Ctrl/Alt/F-keys; only IDE chords stay global inside the terminal (Cmd on macOS;
    // Ctrl+Shift and Alt+digit tool-window keys on Windows and Linux, where Ctrl+C and friends belong to the shell)
    if (inTerminal && !(isMac ? e.metaKey : (e.ctrlKey && e.shiftKey) || (e.altKey && /^Digit\d$/.test(e.code)))) return
    for (const cmd of registry.values()) {
      const k = keysFor(cmd)
      if (!k || k === 'Shift+Shift') continue
      if (normalizeKeys(k) === combo && (!cmd.when || cmd.when())) {
        e.preventDefault()
        e.stopPropagation()
        void Promise.resolve(cmd.run()).catch((err) => console.error(err))
        return
      }
    }
  }
  const up = (e: KeyboardEvent): void => {
    if (e.key !== 'Shift') return
    const now = Date.now()
    if (shiftChord) {
      shiftChord = false
      lastShift = 0
    } else if (now - lastShift < 350) {
      lastShift = 0
      void executeCommand('search.everywhere')
    } else lastShift = now
  }
  window.addEventListener('keydown', down, true)
  window.addEventListener('keyup', up, true)
  return () => {
    window.removeEventListener('keydown', down, true)
    window.removeEventListener('keyup', up, true)
  }
}
