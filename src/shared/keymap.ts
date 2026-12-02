/**
 * Shortcuts are written for macOS (Cmd = ⌘, Ctrl = ⌃). On Windows and Linux Cmd becomes Ctrl, and the commands whose
 * shortcuts would then collide (or that have a long-standing Windows/Linux IDE convention) use the keys below.
 * An empty string means "no default shortcut there" (the command stays in Find Action and the menus).
 */
export const OTHER_KEYS: Record<string, string> = {
  // File
  'project.open': 'Ctrl+Alt+Shift+O',
  'file.saveAll': 'Ctrl+Shift+S',
  'scratch.new': 'Ctrl+Alt+Shift+Insert',
  'editor.closeTab': 'Ctrl+F4',
  'settings.open': 'Ctrl+Alt+S',
  // Navigate
  'goto.file': 'Ctrl+Shift+N',
  'goto.symbol': 'Ctrl+Alt+Shift+N',
  'goto.line': 'Ctrl+G',
  'nav.back': 'Ctrl+Alt+ArrowLeft',
  'nav.forward': 'Ctrl+Alt+ArrowRight',
  // Code and refactoring
  'refactor.this': 'Ctrl+Alt+Shift+T',
  'code.generate': 'Alt+Insert',
  'django.manageTask': 'Ctrl+Alt+R',
  // Bookmarks (F3 is Find Next on Windows and Linux)
  'bookmark.toggle': 'F11',
  'bookmark.mnemonic': 'Ctrl+F11',
  'bookmark.showAll': 'Shift+F11',
  // Run and debug
  'run.run': 'Shift+F10',
  'run.debug': 'Shift+F9',
  'run.runFile': 'Ctrl+Shift+F10',
  'run.debugFile': 'Ctrl+Shift+F9',
  'dbg.resume': 'F9',
  // Tool windows
  'tw.project': 'Alt+1',
  'tw.commit': 'Alt+0',
  'tw.run': 'Alt+4',
  'tw.debug': 'Alt+5',
  'tw.problems': 'Alt+6',
  'tw.structure': 'Alt+7',
  'tw.git': 'Alt+9'
}

/** The shortcut a command has on this platform. */
export function platformKeys(id: string, keys: string | undefined, mac: boolean): string | undefined {
  if (mac) return keys
  if (id in OTHER_KEYS) return OTHER_KEYS[id] || undefined
  if (!keys || keys === 'Shift+Shift') return keys
  return keys.replace(/\bCmd\b/g, 'Ctrl')
}

/** The same shortcut written as an Electron menu accelerator ("Cmd" is macOS-only there). */
export function acceleratorFor(id: string, keys: string | undefined, mac: boolean): string | undefined {
  const k = platformKeys(id, keys, mac)
  if (!k || k === 'Shift+Shift') return undefined
  return k.replace(/\bArrowLeft\b/, 'Left').replace(/\bArrowRight\b/, 'Right').replace(/\bArrowUp\b/, 'Up').replace(/\bArrowDown\b/, 'Down')
}
