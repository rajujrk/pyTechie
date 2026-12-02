import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acceleratorFor, OTHER_KEYS, platformKeys } from '../shared/keymap'

// the shortcuts as App.tsx registers them: C({ id, title, category, keys }) and tw('id', 'Title', 'Keys')
const app = readFileSync(join(__dirname, '..', 'renderer', 'src', 'App.tsx'), 'utf8')
const commands = [
  ...[...app.matchAll(/C\(\{\s*id:\s*'([^']+)',\s*title:\s*'(?:[^'\\]|\\.)*',\s*category:\s*'[^']+'(?:,\s*keys:\s*'([^']+)')?/g)].map((m) => ({ id: m[1], keys: m[2] })),
  ...[...app.matchAll(/\btw\('([^']+)',\s*'[^']+'(?:,\s*'([^']+)')?\)/g)].map((m) => ({ id: `tw.${m[1]}`, keys: m[2] }))
]
// one shortcut, two commands that are never available at the same time (New File in the tree, Generate in a class)
const CONTEXTUAL = [['file.new', 'code.generate']]

function clashes(mac: boolean): string[] {
  const by = new Map<string, string[]>()
  for (const c of commands) {
    const k = platformKeys(c.id, c.keys, mac)
    if (k) by.set(k, [...(by.get(k) ?? []), c.id])
  }
  return [...by.entries()]
    .filter(([, ids]) => ids.length > 1 && !CONTEXTUAL.some((pair) => ids.every((id) => pair.includes(id))))
    .map(([k, ids]) => `${k}: ${ids.join(', ')}`)
}

describe('keymap', () => {
  it('reads the registered commands', () => expect(commands.length).toBeGreaterThan(140))
  it('every Windows/Linux override names a real command', () => {
    for (const id of Object.keys(OTHER_KEYS)) expect(commands.map((c) => c.id)).toContain(id)
  })
  it('no two commands share a shortcut on macOS', () => expect(clashes(true)).toEqual([]))
  it('no two commands share a shortcut on Windows and Linux', () => expect(clashes(false)).toEqual([]))
  it('maps Cmd to Ctrl and keeps the macOS keys on macOS', () => {
    expect(platformKeys('editor.gotoDefinition', 'Cmd+B', false)).toBe('Ctrl+B')
    expect(platformKeys('run.run', 'Ctrl+R', false)).toBe('Shift+F10')
    expect(platformKeys('run.run', 'Ctrl+R', true)).toBe('Ctrl+R')
    expect(platformKeys('search.everywhere', 'Shift+Shift', false)).toBe('Shift+Shift')
    expect(platformKeys('plugin.cmd', 'Cmd+Alt+H', false)).toBe('Ctrl+Alt+H')
  })
  it('writes menu accelerators Electron understands', () => {
    expect(acceleratorFor('nav.back', 'Cmd+[', false)).toBe('Ctrl+Alt+Left')
    expect(acceleratorFor('settings.open', 'Cmd+,', true)).toBe('Cmd+,')
    expect(acceleratorFor('search.everywhere', 'Shift+Shift', false)).toBeUndefined()
  })
})
