import * as monaco from 'monaco-editor'
import { basename, extname, invoke, uid } from '../api'
import { errorText, getState, notify, setState, type Tab, type TabKind } from '../store'
import { getKernel } from './kernel'
import { minimalEdit } from '../../../shared/merge'
import { editorConfigSave } from '../../../shared/editorconfig'

interface Entry {
  model: monaco.editor.ITextModel
  saved: number
  head?: string | null
  headLoaded?: boolean
}

const entries = new Map<string, Entry>()
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>()
const pendingReveal = new Map<string, { line: number; column?: number; endLine?: number; endColumn?: number }>()
let activeEditor: monaco.editor.IStandaloneCodeEditor | null = null
const saveHooks = new Set<(path: string, content: string, auto: boolean) => void>()
const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const fileViewers = new Map<string, string>() // ext -> plugin viewer id

export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'])

const LANG: Record<string, string> = {
  py: 'python', pyi: 'python', pyw: 'python', pyx: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', json: 'json', jsonl: 'json', ipynb: 'json', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', feature: 'gherkin',
  css: 'css', scss: 'scss', less: 'less', yaml: 'yaml', yml: 'yaml', pml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', env: 'ini', sh: 'shell', bash: 'shell',
  zsh: 'shell', sql: 'sql', xml: 'xml', svg: 'xml', dockerfile: 'dockerfile', r: 'r', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', rb: 'ruby', php: 'php', swift: 'swift', lua: 'lua', txt: 'plaintext', csv: 'plaintext', rst: 'restructuredtext'
}

export function languageFor(path: string): string {
  const b = basename(path).toLowerCase()
  if (b === 'dockerfile' || b.startsWith('dockerfile.')) return 'dockerfile'
  if (b === 'makefile') return 'shell'
  if (b.startsWith('.env')) return 'ini'
  if (b === 'requirements.txt' || b.endsWith('.lock')) return 'ini'
  const lang = LANG[extname(path)] ?? 'plaintext'
  return lang === 'html' && getState().django ? 'django-html' : lang // HTML in a Django project is template code
}

export const setActiveEditor = (e: monaco.editor.IStandaloneCodeEditor | null): void => {
  activeEditor = e
}
export const getActiveEditor = (): monaco.editor.IStandaloneCodeEditor | null => activeEditor
let editorKeys = 0
const ownKeys = new WeakMap<monaco.editor.ICodeEditor, string>()
/** `editor.addCommand` registers a keybinding for every editor on the page (the last one registered wins),
 *  so each command is tied to its own editor through a context key that only that editor has. */
export function addEditorCommand(ed: monaco.editor.IStandaloneCodeEditor, keybinding: number, handler: () => void, when?: string): void {
  let own = ownKeys.get(ed)
  if (!own) {
    own = `pytechieEditor${++editorKeys}`
    ed.createContextKey(own, true)
    ownKeys.set(ed, own)
  }
  ed.addCommand(keybinding, handler, when ? `${own} && ${when}` : own)
}

/** Screen point just under an editor's caret, for popups opened at the caret. */
export function caretPoint(ed: monaco.editor.ICodeEditor): { clientX: number; clientY: number } {
  const vp = ed.getScrolledVisiblePosition(ed.getPosition() ?? { lineNumber: 1, column: 1 })
  const r = ed.getDomNode()!.getBoundingClientRect()
  return { clientX: r.left + (vp?.left ?? 0), clientY: r.top + (vp?.top ?? 0) + (vp?.height ?? 18) }
}
export const modelFor = (path: string): monaco.editor.ITextModel | undefined => entries.get(path)?.model
export const isDirty = (path: string): boolean => {
  const e = entries.get(path)
  return !!e && e.model.getAlternativeVersionId() !== e.saved
}
/** `auto`: an auto save after typing stopped (File Watchers and the like wait for a real save). */
export const onDidSave = (fn: (path: string, content: string, auto: boolean) => void): (() => void) => {
  saveHooks.add(fn)
  return () => saveHooks.delete(fn)
}
export const registerFileViewer = (ext: string, viewerId: string): void => {
  fileViewers.set(ext.toLowerCase(), viewerId)
}
export const saveViewState = (path: string, s: monaco.editor.ICodeEditorViewState | null): void => {
  viewStates.set(path, s)
}
export const getViewState = (path: string): monaco.editor.ICodeEditorViewState | null | undefined => viewStates.get(path)
export const takeReveal = (path: string): { line: number; column?: number; endLine?: number; endColumn?: number } | undefined => {
  const r = pendingReveal.get(path)
  pendingReveal.delete(path)
  return r
}

export async function ensureModel(path: string, content?: string): Promise<monaco.editor.ITextModel> {
  const e = entries.get(path)
  if (e) return e.model
  const text = content ?? (await invoke<string>('fs:readFile', path))
  void invoke('history:save', path, text).catch(() => undefined) // Local History keeps the pre-edit version
  const uri = monaco.Uri.file(path)
  const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, languageFor(path), uri)
  model.updateOptions({ tabSize: getState().settings?.tabSize ?? 4, insertSpaces: true })
  void applyEditorConfig(path, model)
  const entry: Entry = { model, saved: model.getAlternativeVersionId() }
  entries.set(path, entry)
  model.onDidChangeContent(() => {
    const d = model.getAlternativeVersionId() !== entry.saved
    if (!!getState().dirty[path] !== d) setState((s) => ({ dirty: { ...s.dirty, [path]: d } }))
    scheduleAutoSave(path)
  })
  return model
}

/** Auto save after changes: the file is written once typing has stopped for the configured delay. */
function scheduleAutoSave(path: string): void {
  clearTimeout(autoSaveTimers.get(path))
  autoSaveTimers.delete(path)
  const st = getState().settings
  if (!st?.autoSaveOnChange) return
  autoSaveTimers.set(
    path,
    setTimeout(() => {
      autoSaveTimers.delete(path)
      if (isDirty(path)) void saveFile(path, { silent: true, auto: true })
    }, Math.max(0.3, st.autoSaveDelay || 1) * 1000)
  )
}

export async function headContent(path: string, refresh = false): Promise<string | null> {
  const e = entries.get(path)
  const root = getState().project?.root
  if (!e || !root || !getState().git.isRepo) return null
  if (!e.headLoaded || refresh) {
    e.head = await invoke<string | null>('git:show', root, path).catch(() => null)
    e.headLoaded = true
  }
  return e.head ?? null
}

/** Reload models from disk after external changes (unless the user has unsaved edits). */
/** Re-reads files from disk; `force` also replaces unsaved buffers (as an undoable edit: ⌘Z restores them). */
export async function reloadFromDisk(paths: string[], force = false): Promise<void> {
  for (const p of paths) {
    const e = entries.get(p)
    if (!e || (isDirty(p) && !force)) continue
    try {
      const version = e.model.getAlternativeVersionId()
      const text = await invoke<string>('fs:readFile', p)
      // typed while the file was being read (e.g. the change event of an auto save): the editor's text wins
      if (!force && (e.model.getAlternativeVersionId() !== version || isDirty(p))) continue
      if (text !== e.model.getValue()) {
        e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text }], () => null)
        e.saved = e.model.getAlternativeVersionId()
        setState((s) => ({ dirty: { ...s.dirty, [p]: false } }))
      }
    } catch {
      /* deleted */
    }
  }
}

export function kindFor(path: string): TabKind {
  const ext = extname(path)
  if (ext === 'ipynb') return 'notebook'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (fileViewers.has(ext)) return 'plugin'
  return 'code'
}

// --- navigation history (Back / Forward) -------------------------------------------------
const back: Array<{ path: string; line: number; column: number }> = []
const fwd: Array<{ path: string; line: number; column: number }> = []

function recordNav(): void {
  const s = getState()
  const tab = s.tabs.find((t) => t.id === s.activeTab)
  if (tab?.kind === 'code') {
    back.push({ path: tab.path, line: s.cursor.line, column: s.cursor.column })
    if (back.length > 100) back.shift()
    fwd.length = 0
  }
}

export async function navigate(dir: 'back' | 'forward'): Promise<void> {
  const from = dir === 'back' ? back : fwd
  const to = dir === 'back' ? fwd : back
  const s = getState()
  const tab = s.tabs.find((t) => t.id === s.activeTab)
  const target = from.pop()
  if (!target) return
  if (tab) to.push({ path: tab.path, line: s.cursor.line, column: s.cursor.column })
  await openFile(target.path, { line: target.line, column: target.column, noHistory: true })
}

export interface OpenOpts {
  line?: number
  column?: number
  endLine?: number
  endColumn?: number
  preview?: boolean
  noHistory?: boolean
  asText?: boolean // bypass plugin/image viewers and open in the code editor
}

export async function openFile(path: string, opts: OpenOpts = {}): Promise<void> {
  // a line to go to (search hits, problems) needs the text, not a file viewer
  const kind = opts.asText || (opts.line !== undefined && kindFor(path) === 'plugin') ? 'code' : kindFor(path)
  if (!opts.noHistory) recordNav()
  try {
    if (kind === 'code') await ensureModel(path)
  } catch (e) {
    notify('error', `Cannot open ${basename(path)}`, errorText(e))
    return
  }
  if (opts.line) pendingReveal.set(path, { line: opts.line, column: opts.column, endLine: opts.endLine, endColumn: opts.endColumn })
  setState((s) => {
    let tabs = s.tabs
    let tab = tabs.find((t) => t.path === path && t.kind === kind)
    if (tab && tab.preview && !opts.preview) tabs = tabs.map((t) => (t === tab ? { ...t, preview: false } : t))
    if (!tab) {
      tab = { id: uid(), path, title: basename(path), kind, preview: opts.preview, data: kind === 'plugin' ? { viewer: fileViewers.get(extname(path)) } : undefined }
      const prevIdx = opts.preview ? tabs.findIndex((t) => t.preview && !s.dirty[t.path]) : -1
      const activeIdx = tabs.findIndex((t) => t.id === s.activeTab)
      if (prevIdx >= 0) tabs = tabs.map((t, i) => (i === prevIdx ? tab! : t))
      else tabs = [...tabs.slice(0, activeIdx + 1), tab, ...tabs.slice(activeIdx + 1)]
    }
    const recentFiles = [path, ...s.recentFiles.filter((p) => p !== path)].slice(0, 50)
    return { tabs, activeTab: tab.id, recentFiles }
  })
  // if the editor already shows this file, reveal immediately
  const ed = activeEditor
  if (ed && opts.line && ed.getModel()?.uri.path === monaco.Uri.file(path).path) revealNow(ed, path)
  void invoke('window:setRepresentedFile', path)
}

export function revealNow(ed: monaco.editor.IStandaloneCodeEditor, path: string): void {
  const r = takeReveal(path)
  if (!r) return
  const range = new monaco.Range(r.line, r.column ?? 1, r.endLine ?? r.line, r.endColumn ?? r.column ?? 1)
  ed.setSelection(range)
  ed.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth)
  ed.focus()
}

export function openVirtualTab(kind: TabKind, title: string, data: Record<string, unknown>, key: string): void {
  setState((s) => {
    const existing = s.tabs.find((t) => t.path === key && t.kind === kind)
    if (existing) return { tabs: s.tabs.map((t) => (t === existing ? { ...t, data, title } : t)), activeTab: existing.id }
    const tab: Tab = { id: uid(), path: key, title, kind, data }
    return { tabs: [...s.tabs, tab], activeTab: tab.id }
  })
}

/** EditorConfig properties of open files (from the .editorconfig files above them). */
const editorConfigs = new Map<string, Record<string, string>>()

/** Indentation from .editorconfig, for a file being opened; the save rules are applied by saveFile. */
async function applyEditorConfig(path: string, model: monaco.editor.ITextModel): Promise<void> {
  const props = await invoke<Record<string, string>>('editorconfig:resolve', path).catch(() => ({}) as Record<string, string>)
  if (!Object.keys(props).length || model.isDisposed()) return
  editorConfigs.set(path, props)
  const size = Number(props.indent_size === 'tab' ? props.tab_width : props.indent_size)
  model.updateOptions({
    ...(props.indent_style === 'tab' || props.indent_style === 'space' ? { insertSpaces: props.indent_style === 'space' } : {}),
    ...(size > 0 ? { tabSize: size, indentSize: size } : {})
  })
}

export async function saveFile(path: string, opts: { silent?: boolean; auto?: boolean } = {}): Promise<boolean> {
  const e = entries.get(path)
  if (!e) return true
  const s = getState()
  if (!opts.auto) {
    clearTimeout(autoSaveTimers.get(path))
    autoSaveTimers.delete(path)
  }
  try {
    // an auto save while typing writes the text as typed: reformatting or trimming would move the text under the caret
    if (!opts.auto && languageFor(path) === 'python' && s.toolsReady) {
      let text = e.model.getValue()
      if (s.settings?.optimizeImportsOnSave) text = await invoke<string>('ruff:fix', path, text, '', true)
      if (s.settings?.formatOnSave) text = await invoke<string>('ruff:format', path, text).catch(() => text)
      if (text !== e.model.getValue()) {
        const ed = activeEditor?.getModel() === e.model ? activeEditor : null
        if (ed) ed.executeEdits('format-on-save', [{ range: e.model.getFullModelRange(), text }])
        else e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text }], () => null)
      }
    }
    // .editorconfig: line endings, trailing whitespace, the final newline (applied to the buffer, so it shows)
    const ec = opts.auto ? undefined : editorConfigs.get(path)
    if (ec) {
      if (ec.end_of_line === 'lf' || ec.end_of_line === 'crlf') e.model.pushEOL(ec.end_of_line === 'lf' ? monaco.editor.EndOfLineSequence.LF : monaco.editor.EndOfLineSequence.CRLF)
      const text = editorConfigSave(e.model.getValue(), ec)
      if (text !== e.model.getValue()) applyModelText(e.model, text)
    }
    const content = e.model.getValue()
    const version = e.model.getAlternativeVersionId()
    await invoke('fs:writeFile', path, content)
    // edits typed while the file was being written are not on disk: the file stays dirty, so the change
    // event of this write cannot reload the older text over them
    e.saved = version
    const dirty = e.model.getAlternativeVersionId() !== version
    setState((st) => ({ dirty: { ...st.dirty, [path]: dirty } }))
    void invoke('history:save', path, content).catch(() => undefined)
    saveHooks.forEach((h) => h(path, content, !!opts.auto))
    return true
  } catch (err) {
    if (!opts.silent) notify('error', `Could not save ${basename(path)}`, errorText(err))
    return false
  }
}

export async function saveAll(): Promise<void> {
  for (const p of [...entries.keys()]) if (isDirty(p)) await saveFile(p, { silent: true })
  // open notebooks push their save promise so callers (e.g. closing the window) can wait for them
  const pending: Array<Promise<unknown>> = []
  window.dispatchEvent(new CustomEvent('pytechie:saveAll', { detail: pending }))
  await Promise.all(pending)
}

export async function closeTab(id: string, force = false): Promise<boolean> {
  const s = getState()
  const tab = s.tabs.find((t) => t.id === id)
  if (!tab) return true
  let discard = false
  if (!force && tab.kind === 'code' && isDirty(tab.path)) {
    const choice = await invoke<number>('dialog:confirm', `Save changes to ${tab.title}?`, 'Your changes will be lost if you don’t save them.', ['Save', 'Don’t Save', 'Cancel'])
    if (choice === 2) return false
    if (choice === 0 && !(await saveFile(tab.path))) return false
    discard = choice === 1
  }
  if (!force && tab.kind === 'notebook' && s.dirty[tab.path]) {
    const choice = await invoke<number>('dialog:confirm', `Save changes to ${tab.title}?`, undefined, ['Save', 'Don’t Save', 'Cancel'])
    if (choice === 2) return false
    if (choice === 0) window.dispatchEvent(new CustomEvent('pytechie:saveNotebook', { detail: tab.path }))
  }
  // a notebook's Python process can hold GBs (models, DataFrames): stop it with its tab
  if (tab.kind === 'notebook') void getKernel(`nb:${tab.path}`)?.stop().catch(() => undefined)
  setState((st) => {
    const idx = st.tabs.findIndex((t) => t.id === id)
    const tabs = st.tabs.filter((t) => t.id !== id)
    const activeTab = st.activeTab === id ? (tabs[Math.min(idx, tabs.length - 1)]?.id ?? null) : st.activeTab
    return { tabs, activeTab, dirty: { ...st.dirty, [tab.path]: false } }
  })
  if (tab.kind === 'code' && !getState().tabs.some((t) => t.path === tab.path)) {
    const e = entries.get(tab.path)
    // after "Don't Save" the buffer must go too, or save-on-blur would write the discarded edits
    if (e && (!isDirty(tab.path) || discard)) {
      e.model.dispose()
      entries.delete(tab.path)
      viewStates.delete(tab.path)
    }
  }
  return true
}

export function hasUnsaved(): boolean {
  return [...entries.keys()].some(isDirty) || Object.values(getState().dirty).some(Boolean)
}

export function currentFile(): string | null {
  const s = getState()
  const tab = s.tabs.find((t) => t.id === s.activeTab)
  return tab && (tab.kind === 'code' || tab.kind === 'notebook') ? tab.path : null
}

export function selectedText(): string {
  const ed = activeEditor
  const m = ed?.getModel()
  const sel = ed?.getSelection()
  if (!ed || !m || !sel || sel.isEmpty()) return ''
  return m.getValueInRange(sel)
}

/** After a file was moved on disk: its open tab (with any unsaved text) follows it to the new path. */
export async function followMove(from: string, to: string): Promise<void> {
  const tab = getState().tabs.find((t) => t.path === from)
  if (!tab) return
  const content = modelFor(from)?.getValue()
  await closeTab(tab.id, true)
  if (content !== undefined) await applyFileText(to, content).catch(() => undefined)
  await openFile(to)
}

/** Replace a model's text with one undoable edit of only the changed part (keeps caret and folds). */
export function applyModelText(m: monaco.editor.ITextModel, text: string): void {
  const e = minimalEdit(m.getValue(), text)
  if (e.start === e.end && !e.text) return
  const range = monaco.Range.fromPositions(m.getPositionAt(e.start), m.getPositionAt(e.end))
  m.pushStackElement()
  m.pushEditOperations(null, [{ range, text: e.text }], () => null)
  m.pushStackElement()
}

/** Apply new full-file text to a file: through its open model when present, otherwise on disk. */
export async function applyFileText(path: string, text: string): Promise<void> {
  const m = modelFor(path)
  if (m) return applyModelText(m, text)
  await invoke('fs:writeFile', path, text)
}
