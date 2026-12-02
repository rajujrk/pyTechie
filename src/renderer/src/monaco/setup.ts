import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker?worker'
import CssWorker from 'monaco-editor/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker'
import { invoke, uid, uriPath } from '../api'
import { executeCommand } from '../commands'
import { pipName } from '../../../shared/parse'
import { getState } from '../store'
import { ensureModel, openFile, modelFor } from '../services/editor'
import { djangoLocation, djangoSuggestions, registerDjangoLanguage } from './django'
import { registerSpelling } from './spelling'
import { registerGherkin } from './gherkin'
import { kernelForCell } from '../services/kernel'
import { registerTemplateProviders } from './templates'
import { ACCEPTED_COMMAND, rankedSort, registerCompletionExtras } from './completion'
import { FORMAT_SPECS, inFormatSpec } from '../../../shared/completion'

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    return new EditorWorker()
  }
}

export { monaco }

const K = monaco.languages.CompletionItemKind
const KIND: Record<string, monaco.languages.CompletionItemKind> = {
  module: K.Module, class: K.Class, instance: K.Variable, function: K.Function, param: K.Variable, path: K.File,
  keyword: K.Keyword, property: K.Property, statement: K.Variable, name: K.Reference, method: K.Method,
  constant: K.Constant, variable: K.Variable
}
/** A completion from python/pytechie_complete.py (auto-import, overrides, docstrings, noqa codes). */
type Extra = { label: string; kind: string; detail?: string; doc?: string; insert: string; snippet?: boolean; group: string; rank?: number; importEdit?: { line: number; column: number; text: string } }
const SYM = monaco.languages.SymbolKind
const SYMKIND: Record<string, monaco.languages.SymbolKind> = { class: SYM.Class, function: SYM.Function, method: SYM.Method, property: SYM.Property, field: SYM.Field, variable: SYM.Variable }

/** Parameters for the jedi helper; cell models analyse their own source without a file path. */
export function insightParams(model: monaco.editor.ITextModel, pos: monaco.IPosition): Record<string, unknown> {
  const s = getState()
  const isFile = model.uri.scheme === 'file'
  return {
    source: model.getValue(),
    path: isFile ? uriPath(model.uri) : null,
    root: s.project?.root,
    python: s.interpreter?.path,
    line: pos.lineNumber,
    column: pos.column - 1
  }
}

const insight = <T>(method: string, params: unknown): Promise<T> => invoke<T>('insight:request', method, params)

interface Loc {
  path: string | null
  line: number
  column: number
  name: string
  code: string
}

async function toLocations(locs: Loc[]): Promise<monaco.languages.Location[]> {
  const out: monaco.languages.Location[] = []
  for (const l of locs) {
    if (!l.path) continue
    try {
      await ensureModel(l.path)
    } catch {
      continue
    }
    out.push({ uri: monaco.Uri.file(l.path), range: new monaco.Range(l.line, l.column + 1, l.line, l.column + 1 + (l.name?.length ?? 0)) })
  }
  return out
}

let installed = false

export function setupMonaco(): void {
  if (installed) return
  installed = true

  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      if (resource.scheme !== 'file') return false
      const sel = selectionOrPosition as monaco.IRange | monaco.IPosition | undefined
      const line = sel ? ('startLineNumber' in sel ? sel.startLineNumber : sel.lineNumber) : undefined
      const column = sel ? ('startColumn' in sel ? sel.startColumn : sel.column) : undefined
      void openFile(resource.path, { line, column })
      return true
    }
  })

  // bridge Monaco code actions to the IDE command registry
  monaco.editor.registerCommand('pytechie.exec', (_acc, id: string, ...args: unknown[]) => executeCommand(id, ...args))
  monaco.editor.registerCommand('pytechie.intention', (_acc, id: string, uri: string, line: number, column: number) => {
    void import('../services/refactor').then((m) => m.applyIntention(id, uri, line, column))
  })

  registerTemplateProviders()
  registerCompletionExtras()
  registerDjangoLanguage()
  registerSpelling()
  registerGherkin()

  monaco.languages.registerCompletionItemProvider('python', {
    triggerCharacters: ['.'],
    async provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position)
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
      const kernel = kernelForCell(model.uri.toString())
      if (kernel) {
        const offset = model.getOffsetAt(position)
        const items = await kernel.complete(model.getValue(), offset).catch(() => [])
        return { suggestions: items.map((c, i) => ({ label: c.label, kind: KIND[c.kind] ?? K.Variable, insertText: c.label, range, sortText: String(i).padStart(4, '0') })) }
      }
      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1)
      if (inFormatSpec(before)) {
        const at = new monaco.Range(position.lineNumber, before.lastIndexOf(':') + 2, position.lineNumber, position.column)
        return { suggestions: FORMAT_SPECS.map(([spec, what], i) => ({ label: { label: spec, description: what }, kind: K.Value, insertText: spec, range: at, sortText: String(i).padStart(3, '0') })) }
      }
      const params = insightParams(model, position)
      const [items, extra, django] = await Promise.all([
        insight<Array<{ label: string; kind: string; detail: string; doc?: string }>>('complete', params).catch(() => []),
        model.uri.scheme === 'file' ? insight<Extra[]>('complete_more', params).catch(() => [] as Extra[]) : Promise.resolve([] as Extra[]),
        djangoSuggestions(model, position) // template / URL names in render(...) / reverse(...), settings.<name>
      ])
      const ours = new Set(django.map((d) => (d.label as monaco.languages.CompletionItemLabel).label))
      const jedi = new Set(items.map((c) => c.label))
      const accepted = (label: string): monaco.languages.Command => ({ id: ACCEPTED_COMMAND, title: '', arguments: [label] })
      return {
        suggestions: [
          ...django, // sorted first ('0…')
          ...items.filter((c) => !ours.has(c.label)).map((c, i) => ({
            label: c.label,
            kind: KIND[c.kind] ?? K.Text,
            detail: c.detail,
            documentation: c.doc ? { value: '```text\n' + c.doc + '\n```' } : undefined,
            insertText: c.label,
            range,
            sortText: rankedSort(c.label, i),
            command: accepted(c.label)
          })),
          ...extra
            .filter((x) => x.group !== 'import' || !jedi.has(x.label))
            .map((x, i) => ({
              label: { label: x.label, description: x.detail },
              kind: KIND[x.kind] ?? K.Text,
              detail: x.group === 'import' ? `${x.detail} (the import is added)` : x.detail,
              documentation: x.doc,
              insertText: x.insert,
              insertTextRules: x.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              additionalTextEdits: x.importEdit ? [{ range: new monaco.Range(x.importEdit.line, x.importEdit.column, x.importEdit.line, x.importEdit.column), text: x.importEdit.text }] : undefined,
              range,
              // overrides, docstring fields and noqa codes lead; names still to import follow jedi's
              sortText: (x.group === 'import' ? `3${x.rank ?? 2}` : '0') + String(i).padStart(4, '0'),
              command: accepted(x.label)
            }))
        ]
      }
    }
  })

  monaco.languages.registerHoverProvider('python', {
    async provideHover(model, position) {
      if (!model.getWordAtPosition(position)) return null
      const h = await insight<{ signature: string; doc: string; module: string } | null>('hover', insightParams(model, position)).catch(() => null)
      if (!h) return null
      const contents: monaco.IMarkdownString[] = [{ value: '```python\n' + h.signature + '\n```' }]
      if (h.doc?.trim()) contents.push({ value: h.doc.length > 2500 ? h.doc.slice(0, 2500) + '…' : h.doc })
      if (h.module && h.module !== '__main__') contents.push({ value: `*${h.module}*` })
      return { contents }
    }
  })

  monaco.languages.registerSignatureHelpProvider('python', {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [','],
    async provideSignatureHelp(model, position) {
      const sigs = await insight<Array<{ label: string; params: string[]; index: number | null; doc: string }>>('signatures', insightParams(model, position)).catch(() => [])
      if (!sigs.length) return null
      return {
        value: {
          signatures: sigs.map((s) => ({ label: s.label, documentation: s.doc, parameters: s.params.map((p) => ({ label: p })) })),
          activeSignature: 0,
          activeParameter: sigs[0].index ?? 0
        },
        dispose() {}
      }
    }
  })

  monaco.languages.registerDefinitionProvider('python', {
    async provideDefinition(model, position) {
      const [locs, django] = await Promise.all([insight<Loc[]>('definition', insightParams(model, position)).catch(() => []), djangoLocation(model, position)])
      return django ? [django] : toLocations(locs)
    }
  })

  monaco.languages.registerReferenceProvider('python', {
    async provideReferences(model, position) {
      const locs = await insight<Loc[]>('references', insightParams(model, position)).catch(() => [])
      return toLocations(locs)
    }
  })

  monaco.languages.registerRenameProvider('python', {
    async provideRenameEdits(model, position, newName) {
      if (!/^[A-Za-z_]\w*$/.test(newName)) return { edits: [], rejectReason: `"${newName}" is not a valid Python identifier` }
      const changes = await insight<Record<string, string>>('rename', { ...insightParams(model, position), new_name: newName })
      const edits: monaco.languages.IWorkspaceTextEdit[] = []
      for (const [path, text] of Object.entries(changes)) {
        const m = modelFor(path)
        if (m) edits.push({ resource: m.uri, versionId: undefined, textEdit: { range: m.getFullModelRange(), text } })
        else await invoke('fs:writeFile', path, text) // files that are not open are updated on disk directly
      }
      return { edits }
    },
    async resolveRenameLocation(model, position) {
      const w = model.getWordAtPosition(position)
      if (!w) return { range: new monaco.Range(1, 1, 1, 1), text: '', rejectReason: 'Nothing to rename here' }
      return { range: new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn), text: w.word }
    }
  })

  monaco.languages.registerDocumentSymbolProvider('python', {
    async provideDocumentSymbols(model) {
      const o = await insight<{ items: Array<{ name: string; kind: string; line: number; column: number; endLine: number; children: unknown[] }> }>('outline', { source: model.getValue() }).catch(() => ({ items: [] }))
      type It = { name: string; kind: string; line: number; column: number; endLine: number; children: It[] }
      const conv = (it: It): monaco.languages.DocumentSymbol => ({
        name: it.name,
        detail: '',
        kind: SYMKIND[it.kind] ?? SYM.Variable,
        tags: [],
        range: new monaco.Range(it.line, 1, it.endLine, model.getLineMaxColumn(Math.min(it.endLine, model.getLineCount()))),
        selectionRange: new monaco.Range(it.line, it.column + 1, it.line, it.column + 1 + it.name.length),
        children: it.children.map(conv)
      })
      return (o.items as It[]).map(conv)
    }
  })

  monaco.languages.registerDocumentFormattingEditProvider('python', {
    async provideDocumentFormattingEdits(model) {
      try {
        const text = await invoke<string>('ruff:format', uriPath(model.uri), model.getValue())
        return [{ range: model.getFullModelRange(), text }]
      } catch (e) {
        const { notify, errorText } = await import('../store')
        notify('warning', 'Reformat failed', errorText(e))
        return []
      }
    }
  })

  monaco.languages.registerCodeActionProvider('python', {
    async provideCodeActions(model, range, context) {
      const actions: monaco.languages.CodeAction[] = []
      for (const m of context.markers) {
        if (m.source === 'ruff' && m.code) {
          const code = typeof m.code === 'string' ? m.code : m.code.value
          actions.push({
            title: `Ruff: fix ${code}`,
            kind: 'quickfix',
            diagnostics: [m],
            isPreferred: true,
            command: { id: 'pytechie.exec', title: 'fix', arguments: ['editor.ruffFixCode', code] }
          })
          const lineText = model.getLineContent(m.startLineNumber)
          if (!/#\s*noqa/.test(lineText))
            actions.push({
              title: `Suppress ${code} for this line (# noqa)`,
              kind: 'quickfix',
              diagnostics: [m],
              edit: {
                edits: [{ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: new monaco.Range(m.startLineNumber, lineText.length + 1, m.startLineNumber, lineText.length + 1), text: `  # noqa: ${code}` } }]
              }
            })
        }
        if (m.source === 'imports') {
          const mod = String(typeof m.code === 'string' ? m.code : m.code?.value)
          actions.push({
            title: `Install package '${pipName(mod)}'`,
            kind: 'quickfix',
            diagnostics: [m],
            isPreferred: true,
            command: { id: 'pytechie.exec', title: 'install', arguments: ['python.installPackage', pipName(mod)] }
          })
        }
        actions.push({
          title: 'Fix with AI Assistant',
          kind: 'quickfix',
          diagnostics: [m],
          command: { id: 'pytechie.exec', title: 'ai', arguments: ['ai.fixProblem', uriPath(model.uri), m.startLineNumber, m.message] }
        })
      }
      if (!range.isEmpty()) {
        actions.push({ title: 'AI: Explain selection', kind: 'refactor', command: { id: 'pytechie.exec', title: 'ai', arguments: ['ai.explain'] } })
        actions.push({ title: 'AI: Refactor selection', kind: 'refactor', command: { id: 'pytechie.exec', title: 'ai', arguments: ['ai.refactor'] } })
      }
      // context actions (intentions) for the code at the caret
      const pos = range.getStartPosition()
      const intentions = await insight<Array<{ id: string; title: string }>>('intentions', insightParams(model, pos)).catch(() => [])
      for (const it of intentions)
        actions.push({ title: it.title, kind: 'refactor.rewrite', command: { id: 'pytechie.intention', title: it.title, arguments: [it.id, model.uri.toString(), pos.lineNumber, pos.column] } })
      return { actions, dispose() {} }
    }
  })

  // AI inline completion (ghost text), opt-in via Settings → AI Assistant
  monaco.languages.registerInlineCompletionsProvider(
    { pattern: '**' },
    {
      async provideInlineCompletions(model, position, _ctx, token) {
        const s = getState()
        if (!s.settings?.ai.inlineCompletion || model.uri.scheme !== 'file') return { items: [] }
        await new Promise((r) => setTimeout(r, 450))
        if (token.isCancellationRequested) return { items: [] }
        const full = model.getValue()
        const offset = model.getOffsetAt(position)
        // stop the request (and its cost) as soon as Monaco no longer wants this suggestion
        const id = uid()
        const cancel = token.onCancellationRequested(() => void invoke('ai:abort', id))
        try {
          const text = await invoke<string>('ai:inline', uriPath(model.uri), full.slice(0, offset), full.slice(offset), id)
          if (token.isCancellationRequested || !text.trim()) return { items: [] }
          return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] }
        } catch {
          return { items: [] }
        } finally {
          cancel.dispose()
        }
      },
      disposeInlineCompletions() {}
    }
  )
}
