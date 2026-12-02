import { createElement } from 'react'
import { invoke, relPath, uriPath } from '../api'
import { executeCommand } from '../commands'
import { showMenu, type MenuItem } from '../components/common'
import { askForm, askText, openModal } from '../components/dialogs/Ask'
import { insightParams, monaco } from '../monaco/setup'
import { suggestVariableName } from '../../../shared/parse'
import { errorText, getState, notify } from '../store'
import { applyFileText, applyModelText, caretPoint, getActiveEditor, openFile, saveAll } from './editor'

/** Refactorings backed by the code-insight helper (python/pytechie_refactor.py). */
type Ctx = { ed: monaco.editor.IStandaloneCodeEditor; model: monaco.editor.ITextModel }
type Expr = { text: string; line: number; column: number; endLine: number; endColumn: number }
export type ParamKind = 'posonly' | 'normal' | 'varargs' | 'kwonly' | 'varkw'
export type SigParam = { name: string; kind: ParamKind; default: string | null; annotation: string | null }
export type Signature = { name: string; path: string | null; line: number; className: string | null; self: SigParam | null; params: SigParam[] }
/** A parameter of the new signature; `old` is its current name, null for a new one. */
export type NewParam = SigParam & { old: string | null; callValue: string | null }
type SigResult = { files: Record<string, string>; skipped: Array<{ path: string; line: number; reason: string }>; calls: number; overrides: string[]; differentOverrides: string[] }

const insight = <T>(method: string, params: unknown): Promise<T> => invoke<T>('insight:request', method, params)
/** Helper errors arrive as "RefactorError: <reason>". */
export const reasonOf = (e: unknown): string => errorText(e).replace(/^(\w*Error): /, '')

function pythonEditor(): Ctx | null {
  const ed = getActiveEditor()
  const model = ed?.getModel()
  if (!ed || !model || model.getLanguageId() !== 'python') {
    notify('info', 'Refactorings work in Python files')
    return null
  }
  return { ed, model }
}

/** Writes the changed files: open ones get one undoable edit, closed ones are written on disk. The key
 *  '' or 'None' is the current buffer when it has no file (a notebook cell). Returns the changed paths. */
export async function applyChanges(files: Record<string, string>, current: monaco.editor.ITextModel): Promise<string[]> {
  const out: string[] = []
  for (const [path, text] of Object.entries(files)) {
    if (!path || path === 'None' || (current.uri.scheme === 'file' && path === uriPath(current.uri))) applyModelText(current, text)
    else await applyFileText(path, text)
    out.push(path || uriPath(current.uri))
  }
  return out
}

async function run(c: Ctx, title: string, kind: 'extract_variable' | 'extract_method' | 'inline', r: monaco.IRange, name?: string): Promise<void> {
  try {
    const files = await insight<Record<string, string>>('refactor', {
      ...insightParams(c.model, { lineNumber: r.startLineNumber, column: r.startColumn }),
      kind,
      new_name: name,
      until_line: r.endLineNumber,
      until_column: r.endColumn - 1
    })
    if (!(await applyChanges(files, c.model)).length) notify('info', `${title}: nothing to change`)
  } catch (e) {
    notify('warning', `${title} is not possible here`, reasonOf(e))
  }
  c.ed.focus()
}

async function extractRange(c: Ctx, r: monaco.IRange, kind: 'extract_variable' | 'extract_method'): Promise<void> {
  const method = kind === 'extract_method'
  const title = method ? 'Extract Method' : 'Extract Variable'
  const name = await askText(title, method ? 'Function name' : 'Variable name', method ? 'extracted' : suggestVariableName(c.model.getValueInRange(r)))
  if (!name) return void c.ed.focus()
  if (!/^[A-Za-z_]\w*$/.test(name)) return void notify('warning', `"${name}" is not a valid Python name`)
  await run(c, title, kind, r, name)
}

/** Extract Variable: the selection, or one of the expressions around the caret. */
export async function extractVariable(): Promise<void> {
  const c = pythonEditor()
  if (!c) return
  const sel = c.ed.getSelection()!
  if (!sel.isEmpty()) return extractRange(c, sel, 'extract_variable')
  const exprs = await insight<Expr[]>('expressions', insightParams(c.model, sel.getPosition())).catch(() => [])
  if (!exprs.length) return void notify('info', 'No expression at the caret to extract')
  const pick = (x: Expr): void => {
    const r = new monaco.Selection(x.line, x.column + 1, x.endLine, x.endColumn + 1)
    c.ed.setSelection(r)
    void extractRange(c, r, 'extract_variable')
  }
  if (exprs.length === 1) return pick(exprs[0])
  showMenu(caretPoint(c.ed), exprs.map((x) => ({ label: x.text, run: () => pick(x) })))
}

/** Extract Method: the selection, or the statement on the caret's line. */
export async function extractMethod(): Promise<void> {
  const c = pythonEditor()
  if (!c) return
  let sel: monaco.IRange = c.ed.getSelection()!
  if (monaco.Range.isEmpty(sel)) {
    const ln = sel.startLineNumber
    const text = c.model.getLineContent(ln)
    if (!text.trim()) return void notify('info', 'Select the code to extract into a function')
    sel = new monaco.Selection(ln, text.length - text.trimStart().length + 1, ln, text.trimEnd().length + 1)
    c.ed.setSelection(sel)
  }
  await extractRange(c, sel, 'extract_method')
}

type InlineResult = { files: Record<string, string>; inlined: number; skipped: Array<{ path: string; line: number; reason: string }>; removed: boolean; kept: string }

/** Inline (⌥⌘N): a function or method at the caret (all calls, or the one at the caret), else a variable. */
export async function inlineAtCaret(): Promise<void> {
  const c = pythonEditor()
  if (!c) return
  const p = c.ed.getPosition()!
  const t = await insight<{ kind: 'function' | 'variable'; name?: string; atCall?: boolean }>('inline_target', insightParams(c.model, p)).catch(() => ({ kind: 'variable' as const }))
  if (t.kind !== 'function') return run(c, 'Inline', 'inline', monaco.Range.fromPositions(p, p))
  const choice = await askForm({
    title: `Inline ${t.name}()`,
    message: 'Each call is replaced with the body of the function: arguments become its parameters, and its last return becomes the value of the call.',
    fields: [
      {
        key: 'mode',
        label: 'Inline',
        type: 'select',
        value: 'all',
        options: [
          { value: 'all', label: 'All calls, then remove the function' },
          ...(t.atCall ? [{ value: 'this', label: 'Only this call, keep the function' }] : [])
        ]
      }
    ],
    okLabel: 'Inline'
  })
  if (!choice) return void c.ed.focus()
  await saveAll() // calls in other files are read from disk
  try {
    const r = await insight<InlineResult>('inline_function', { ...insightParams(c.model, p), mode: choice.mode })
    const changed = await applyChanges(r.files, c.model)
    const root = getState().project?.root
    const skipped = r.skipped.map((s) => `${root ? relPath(root, s.path) : s.path}:${s.line} — ${s.reason}`)
    const body = [`${r.inlined} call${r.inlined === 1 ? '' : 's'} inlined in ${changed.length} file${changed.length === 1 ? '' : 's'}.`, r.removed ? `${t.name}() was removed.` : r.kept, skipped.length ? `Left as they were:\n${skipped.join('\n')}` : '']
    notify(skipped.length || !r.inlined ? 'warning' : 'success', `Inlined ${t.name}()`, body.filter(Boolean).join('\n'),
      r.skipped[0] ? [{ label: 'Show First', run: () => void openFile(r.skipped[0].path, { line: r.skipped[0].line }) }] : undefined)
  } catch (e) {
    notify('warning', `${t.name}() cannot be inlined`, reasonOf(e))
  }
  c.ed.focus()
}

/** Change Signature: edit the parameters of the function at the caret; its calls follow. */
export async function changeSignature(): Promise<void> {
  const c = pythonEditor()
  if (!c) return
  await saveAll() // calls in other files are read from disk
  const pos = c.ed.getPosition()!
  let sig: Signature
  try {
    sig = await insight<Signature>('signature', insightParams(c.model, pos))
  } catch (e) {
    return void notify('warning', 'Change Signature is not possible here', reasonOf(e))
  }
  const { ChangeSignatureDialog } = await import('../components/dialogs/ChangeSignatureDialog')
  const apply = async (name: string, params: NewParam[]): Promise<void> => {
    const r = await insight<SigResult>('change_signature', { ...insightParams(c.model, pos), name, params })
    const changed = await applyChanges(r.files, c.model)
    const root = getState().project?.root
    const where = (p: string): string => (root ? relPath(root, p) : p)
    const skipped = r.skipped.map((s) => `${where(s.path)}:${s.line} — ${s.reason}`)
    notify(
      skipped.length || r.differentOverrides.length ? 'warning' : 'success',
      `Changed the signature of ${name || sig.name}()`,
      [
        `${r.calls} call${r.calls === 1 ? '' : 's'} updated in ${changed.length} file${changed.length === 1 ? '' : 's'}.`,
        r.overrides.length ? `Overriding methods changed too: ${r.overrides.join(', ')}` : '',
        r.differentOverrides.length ? `Not changed (they take other parameters): ${r.differentOverrides.join(', ')}` : '',
        skipped.length ? `Calls left unchanged:\n${skipped.join('\n')}` : ''
      ].filter(Boolean).join('\n'),
      r.skipped[0] ? [{ label: 'Show First', run: () => void openFile(r.skipped[0].path, { line: r.skipped[0].line }) }] : undefined
    )
    c.ed.focus()
  }
  openModal(createElement(ChangeSignatureDialog, { sig, apply }))
}

/** Applies a context action (python/pytechie_intentions.py) chosen from the Alt+Enter list. */
export async function applyIntention(id: string, uri: string, line: number, column: number): Promise<void> {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri))
  if (!model) return
  const ed = getActiveEditor()
  try {
    const r = await insight<{ text?: string; caret?: [number, number]; clipboard?: string }>('apply_intention', {
      ...insightParams(model, { lineNumber: line, column }),
      id,
      docstring_format: getState().settings?.docstringFormat ?? 'rest'
    })
    if (r.clipboard !== undefined) {
      await navigator.clipboard.writeText(r.clipboard)
      notify('info', 'Copied to the clipboard', r.clipboard.length > 120 ? `${r.clipboard.slice(0, 120)}…` : r.clipboard)
    }
    if (r.text !== undefined) applyModelText(model, r.text)
    if (r.caret && ed?.getModel() === model) {
      ed.setPosition({ lineNumber: r.caret[0], column: r.caret[1] + 1 })
      ed.revealPositionInCenterIfOutsideViewport({ lineNumber: r.caret[0], column: 1 })
    }
  } catch (e) {
    notify('warning', 'The action could not be applied', reasonOf(e))
  }
  ed?.focus()
}

/** Move (F6): top-level functions, classes and variables to another module; imports everywhere follow. */
export async function moveSymbols(): Promise<void> {
  const c = pythonEditor()
  if (!c) return
  const root = getState().project?.root
  if (!root || c.model.uri.scheme !== 'file') return void notify('info', 'Move works on saved files in the project')
  await saveAll()
  const pos = c.ed.getPosition()!
  const info = await insight<{ symbols: Array<{ name: string; kind: string; line: number }>; selected: string | null }>('move_info', insightParams(c.model, pos)).catch(() => null)
  if (!info?.symbols.length) return void notify('info', 'Nothing to move', 'Move works on top-level functions, classes and variables.')
  const here = relPath(root, uriPath(c.model.uri))
  const r = await askForm({
    title: `Move from ${here}`,
    message: 'The code goes to the other module with the imports it needs; imports of it across the project follow.',
    fields: [{ key: 'target', label: 'To module (in the project; created when missing)', value: here.replace(/[^/]+$/, 'moved.py') }],
    checks: info.symbols.map((s) => ({ key: `sym:${s.name}`, label: `${s.kind} ${s.name}`, value: s.name === info.selected })),
    okLabel: 'Refactor'
  })
  if (!r) return void c.ed.focus()
  const names = info.symbols.filter((s) => r[`sym:${s.name}`]).map((s) => s.name)
  const target = String(r.target).trim().replace(/^\.?\//, '')
  if (!names.length || !target) return void notify('info', 'Choose what to move and where')
  try {
    const res = await insight<{ files: Record<string, string>; created: boolean; note: string }>('move_symbols', { ...insightParams(c.model, pos), names, target: `${root}/${target}` })
    await applyChanges(res.files, c.model)
    notify(res.note ? 'warning' : 'success', `Moved ${names.join(', ')} to ${target}`, [res.created ? `${target} was created.` : '', res.note].filter(Boolean).join('\n') || undefined,
      [{ label: `Open ${target.split('/').pop()}`, run: () => void openFile(`${root}/${target}`) }])
  } catch (e) {
    notify('warning', 'Move is not possible', reasonOf(e))
  }
  c.ed.focus()
}

/** Refactor This: the refactorings for the caret, as a popup there. */
export function refactorThis(): void {
  const c = pythonEditor()
  if (!c) return
  const go = (fn: () => unknown) => (): void => {
    c.ed.focus()
    void fn()
  }
  const items: MenuItem[] = [
    { label: 'Rename…', keys: '⇧F6', run: go(() => executeCommand('editor.rename')) },
    { label: 'Change Signature…', keys: '⌘F6', run: go(changeSignature) },
    { label: 'Move…', keys: 'F6', run: go(moveSymbols) },
    'sep',
    { label: 'Extract Variable…', keys: '⌥⌘V', run: go(extractVariable) },
    { label: 'Extract Method…', keys: '⌥⌘M', run: go(extractMethod) },
    { label: 'Inline…', keys: '⌥⌘N', run: go(inlineAtCaret) }
  ]
  showMenu(caretPoint(c.ed), items)
}
