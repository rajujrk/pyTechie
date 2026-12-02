import * as monaco from 'monaco-editor'
import { conf as twigConf, language as twigLanguage } from 'monaco-editor/languages/definitions/twig/twig.js'
import { invoke, uriPath } from '../api'
import { ensureModel } from '../services/editor'
import { getState } from '../store'

/** Django templates: a `django-html` language (Twig's grammar shares the {% %} {{ }} {# #} syntax; Monaco's HTML
 *  service adds tags and attributes), and template / URL name completion and navigation in templates and Python. */
export const DJANGO_HTML = 'django-html'

type Item = { label: string; insert: string; kind: string; detail: string }
const K = monaco.languages.CompletionItemKind
const KIND: Record<string, monaco.languages.CompletionItemKind> = { file: K.File, constant: K.Constant, keyword: K.Keyword, function: K.Function }

const params = (model: monaco.editor.ITextModel, pos: monaco.IPosition): Record<string, unknown> => ({
  source: model.getValue(),
  path: uriPath(model.uri),
  root: getState().project?.root,
  line: pos.lineNumber,
  column: pos.column - 1
})
const active = (model: monaco.editor.ITextModel): boolean => !!getState().django && model.uri.scheme === 'file'

/** Template names, URL names, tags and filters at the caret; empty outside a Django project or context. */
export async function djangoSuggestions(model: monaco.editor.ITextModel, pos: monaco.IPosition): Promise<monaco.languages.CompletionItem[]> {
  if (!active(model)) return []
  const items = await invoke<Item[]>('insight:request', 'django_complete', params(model, pos)).catch(() => [] as Item[])
  // template names hold / and ., URL names hold -: the word the editor sees is too short
  const typed = /[\w./-]*$/.exec(model.getLineContent(pos.lineNumber).slice(0, pos.column - 1))?.[0] ?? ''
  const range = new monaco.Range(pos.lineNumber, pos.column - typed.length, pos.lineNumber, pos.column)
  return items.map((x, i) => ({ label: { label: x.label, description: x.detail }, kind: KIND[x.kind] ?? K.Text, insertText: x.insert, detail: x.detail, range, sortText: '0' + String(i).padStart(4, '0') }))
}

/** Where the template name or URL name at the caret is defined. */
export async function djangoLocation(model: monaco.editor.ITextModel, pos: monaco.IPosition): Promise<monaco.languages.Location | null> {
  if (!active(model)) return null
  const t = await invoke<{ path: string; line: number } | null>('insight:request', 'django_target', params(model, pos)).catch(() => null)
  if (!t || !(await ensureModel(t.path).then(() => true, () => false))) return null
  return { uri: monaco.Uri.file(t.path), range: new monaco.Range(t.line, 1, t.line, 1) }
}

export function registerDjangoLanguage(): void {
  monaco.languages.register({ id: DJANGO_HTML, aliases: ['Django Template', 'django-html'] })
  monaco.languages.setMonarchTokensProvider(DJANGO_HTML, twigLanguage)
  monaco.languages.setLanguageConfiguration(DJANGO_HTML, twigConf)
  // the HTML formatter would reflow {% %} blocks, so formatting stays off
  monaco.html.registerHTMLLanguageService(DJANGO_HTML, {}, {
    completionItems: true, hovers: true, documentSymbols: true, links: true, documentHighlights: true, rename: true, colors: true,
    foldingRanges: true, selectionRanges: true, diagnostics: true, documentFormattingEdits: false, documentRangeFormattingEdits: false
  })
  monaco.languages.registerCompletionItemProvider(DJANGO_HTML, {
    triggerCharacters: ['%', '|', '"', "'", ' ', '/'],
    async provideCompletionItems(model, position) {
      return { suggestions: await djangoSuggestions(model, position) }
    }
  })
  monaco.languages.registerDefinitionProvider(DJANGO_HTML, {
    async provideDefinition(model, position) {
      const loc = await djangoLocation(model, position)
      return loc ? [loc] : []
    }
  })
}
