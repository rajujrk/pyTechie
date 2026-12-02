import * as monaco from 'monaco-editor'
import { codeContext, DEFAULT_LIVE_TEMPLATES, escapeSnippet, fits, POSTFIX, postfixAt, snippetPreview, surroundSnippet, SURROUNDERS, type LiveTemplate } from '../../../shared/liveTemplates'
import { showMenu, type MenuItem } from '../components/common'
import { addEditorCommand, caretPoint } from '../services/editor'
import { getState, notify } from '../store'

/** Live templates (abbreviation + Tab, or from completion), postfix templates (`expr.if` + Tab), Surround With. */
type Ed = monaco.editor.ICodeEditor
type Model = monaco.editor.ITextModel
type SnippetController = { insert(template: string, opts?: { adjustWhitespace?: boolean }): void }

const K = monaco.languages.CompletionItemKind
const AS_SNIPPET = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet

export const liveTemplates = (): LiveTemplate[] =>
  (getState().settings?.liveTemplates ?? DEFAULT_LIVE_TEMPLATES).filter((t) => t.enabled !== false && t.abbr && t.body)

const contextAt = (model: Model, lineNumber: number): ReturnType<typeof codeContext> =>
  codeContext((i) => (i >= 0 && i < model.getLineCount() ? model.getLineContent(i + 1) : ''), lineNumber - 1)

const snippets = (ed: Ed): SnippetController | null => ed.getContribution('snippetController2') as unknown as SnippetController | null

/** Multi-line templates only where the abbreviation starts the line; one-liners anywhere. */
const usable = (t: LiveTemplate, ctx: ReturnType<typeof codeContext>, lineStart: boolean): boolean => fits(t, ctx) && (lineStart || !t.body.includes('\n'))

/** What Tab expands at the caret: a postfix template or a live template abbreviation. */
export function expansionAt(model: Model, pos: monaco.IPosition): { range: monaco.Range; snippet: string } | null {
  const text = model.getLineContent(pos.lineNumber)
  const before = text.slice(0, pos.column - 1)
  if (/^\w/.test(text.slice(pos.column - 1))) return null // in the middle of a word
  const pf = postfixAt(before)
  if (pf) {
    const t = POSTFIX.find((p) => p.key === pf.key && (!p.statement || pf.statementStart))
    return t ? { range: new monaco.Range(pos.lineNumber, pf.start + 1, pos.lineNumber, pos.column), snippet: t.body(escapeSnippet(pf.expr)) } : null
  }
  const m = /(?:^|[^\w.])([A-Za-z_]\w*)$/.exec(before)
  if (!m) return null
  const lineStart = !before.slice(0, before.length - m[1].length).trim()
  const ctx = contextAt(model, pos.lineNumber)
  const t = liveTemplates().find((x) => x.abbr === m[1] && usable(x, ctx, lineStart))
  return t ? { range: new monaco.Range(pos.lineNumber, pos.column - m[1].length, pos.lineNumber, pos.column), snippet: t.body } : null
}

function expandAt(ed: Ed): void {
  const model = ed.getModel()
  const pos = ed.getPosition()
  const x = model && pos ? expansionAt(model, pos) : null
  if (!x) return void ed.trigger('keyboard', 'tab', null)
  ed.setSelection(x.range)
  snippets(ed)?.insert(x.snippet)
}

/** Tab right after a template abbreviation or `expr.key` expands it; everywhere else Tab is unchanged. */
export function installTemplateKeys(ed: monaco.editor.IStandaloneCodeEditor): monaco.IDisposable[] {
  const key = ed.createContextKey<boolean>('pytechieTemplateAtCaret', false)
  const update = (): void => {
    const model = ed.getModel()
    const pos = ed.getPosition()
    key.set(!!model && !!pos && model.getLanguageId() === 'python' && !!ed.getSelection()?.isEmpty() && !!expansionAt(model, pos))
  }
  addEditorCommand(ed, monaco.KeyCode.Tab, () => expandAt(ed), 'pytechieTemplateAtCaret && !inSnippetMode && !suggestWidgetVisible')
  return [ed.onDidChangeCursorPosition(update), ed.onDidChangeModelContent(update), ed.onDidChangeModel(update)]
}

export function registerTemplateProviders(): void {
  // live templates in the completion list (snippets are listed first)
  monaco.languages.registerCompletionItemProvider('python', {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position)
      const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1)
      if (!word.word || /\.\s*$/.test(before) || /#/.test(before)) return { suggestions: [] }
      const ctx = contextAt(model, position.lineNumber)
      const lineStart = !before.trim()
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
      return {
        suggestions: liveTemplates()
          .filter((t) => usable(t, ctx, lineStart))
          .map((t) => ({
            label: { label: t.abbr, description: t.description },
            kind: K.Snippet,
            insertText: t.body,
            insertTextRules: AS_SNIPPET,
            range,
            detail: 'Live template',
            documentation: { value: '```python\n' + snippetPreview(t.body) + '\n```' }
          }))
      }
    }
  })
  // postfix templates after `expr.`
  monaco.languages.registerCompletionItemProvider('python', {
    triggerCharacters: ['.'],
    provideCompletionItems(model, position) {
      const pf = postfixAt(model.getLineContent(position.lineNumber).slice(0, position.column - 1))
      if (!pf) return { suggestions: [] }
      const range = new monaco.Range(position.lineNumber, pf.start + 1, position.lineNumber, position.column)
      const expr = escapeSnippet(pf.expr)
      return {
        suggestions: POSTFIX.filter((p) => !p.statement || pf.statementStart).map((p, i) => ({
          label: { label: p.key, description: p.description },
          kind: K.Keyword,
          insertText: p.body(expr),
          insertTextRules: AS_SNIPPET,
          range,
          filterText: `${pf.expr}.${p.key}`,
          sortText: `~${String(i).padStart(2, '0')}`,
          detail: 'Postfix template',
          documentation: { value: '```python\n' + snippetPreview(p.body(pf.expr)) + '\n```' }
        }))
      }
    }
  })
}

function pythonEditor(ed: Ed | null): { ed: Ed; model: Model } | null {
  const model = ed?.getModel()
  if (!ed || !model || model.getLanguageId() !== 'python') {
    notify('info', 'Templates work in Python files')
    return null
  }
  return { ed, model }
}

/** Insert Live Template (⌘J): the templates that fit the caret, as a popup. */
export function insertLiveTemplate(editor: Ed | null): void {
  const c = pythonEditor(editor)
  if (!c) return
  const pos = c.ed.getPosition()!
  const before = c.model.getLineContent(pos.lineNumber).slice(0, pos.column - 1)
  const ctx = contextAt(c.model, pos.lineNumber)
  const list = liveTemplates().filter((t) => usable(t, ctx, !before.trim()))
  if (!list.length) return void notify('info', 'No live template fits here')
  showMenu(caretPoint(c.ed), list.map((t) => ({ label: `${t.abbr} — ${t.description}`, run: () => (c.ed.focus(), snippets(c.ed)?.insert(t.body)) })))
}

/** Surround With (⌥⌘T): wraps the selected lines (or the caret line) in a block, or a selected expression. */
export function surroundWith(editor: Ed | null): void {
  const c = pythonEditor(editor)
  if (!c) return
  const { ed, model } = c
  const sel = ed.getSelection()!
  const inline = !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber && model.getValueInRange(sel).trim() !== model.getLineContent(sel.startLineNumber).trim()
  const put = (range: monaco.IRange, snippet: string, adjustWhitespace = true) => (): void => {
    ed.focus()
    ed.setSelection(range)
    snippets(ed)?.insert(snippet, { adjustWhitespace })
  }
  let items: MenuItem[]
  if (inline) {
    const expr = escapeSnippet(model.getValueInRange(sel))
    items = [
      { label: '(expr)', run: put(sel, `(${expr})$0`) },
      { label: 'not (expr)', run: put(sel, `not (${expr})$0`) },
      { label: 'str(expr)', run: put(sel, `str(${expr})$0`) }
    ]
  } else {
    const first = sel.startLineNumber
    const last = sel.endColumn === 1 && sel.endLineNumber > first ? sel.endLineNumber - 1 : sel.endLineNumber
    const lines: string[] = []
    for (let l = first; l <= last; l++) lines.push(model.getLineContent(l))
    const o = model.getOptions()
    const unit = o.insertSpaces ? ' '.repeat(o.indentSize) : '\t'
    const range = new monaco.Range(first, 1, last, model.getLineMaxColumn(last))
    items = SURROUNDERS.map(([kind, label]) => ({ label, run: put(range, surroundSnippet(kind, lines, unit), false) }))
  }
  showMenu(caretPoint(ed), items)
}
