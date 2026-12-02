import { basename, invoke, uriPath } from '../api'
import { askForm } from '../components/dialogs/Ask'
import { monaco } from '../monaco/setup'
import { errorText, getState, notify, setState, showTool, type SearchResults } from '../store'
import { applyFileText, currentFile, saveFile } from './editor'
import { reasonOf } from './refactor'

/** Structural Search & Replace (python/pytechie_ssr.py): a code pattern with $variables$ matched on syntax trees;
 *  the matches are listed in the Find tool window, whose Replace All fills a replacement template. */
type Match = { path: string; line: number; column: number; endLine: number; endColumn: number; text: string; lineText: string }
type Structural = NonNullable<SearchResults['structural']>

/** var=regex pairs, separated by ; or new lines. */
const parseFilters = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split(/[;\n]/)
      .map((f) => f.trim())
      .filter((f) => f.includes('='))
      .map((f) => [f.slice(0, f.indexOf('=')).trim().replace(/^\$|\$$/g, ''), f.slice(f.indexOf('=') + 1).trim()])
  )

const openSources = (): Record<string, string> =>
  Object.fromEntries(monaco.editor.getModels().filter((m) => m.uri.scheme === 'file' && uriPath(m.uri).endsWith('.py')).map((m) => [uriPath(m.uri), m.getValue()]))

async function find(s: Structural): Promise<void> {
  setState({ search: { query: s.pattern, opts: {}, hits: [], busy: true, structural: s } })
  showTool('find')
  try {
    const r = await invoke<{ matches: Match[]; truncated: boolean }>('insight:request', 'ssr_search', { root: getState().project?.root, paths: s.paths, pattern: s.pattern, filters: s.filters, sources: openSources() })
    const hits = r.matches.map((m) => ({
      path: m.path,
      line: m.line,
      column: m.column + 1,
      length: (m.endLine === m.line ? m.endColumn : m.lineText.length) - m.column,
      text: m.lineText
    }))
    setState({ search: { query: s.pattern, opts: {}, hits, structural: s } })
    if (r.truncated) notify('info', 'Many matches', 'The first 2000 are listed.')
  } catch (e) {
    setState({ search: null })
    notify('error', 'Structural search', reasonOf(e) || errorText(e))
  }
}

/** Edit → Search Structurally…: the pattern, filters for its variables, and the scope. */
export async function searchStructurally(): Promise<void> {
  const root = getState().project?.root
  if (!root) return
  const last = getState().search?.structural
  const file = currentFile()
  const r = await askForm({
    title: 'Search Structurally',
    width: 560,
    message: '$x$ matches any expression or name, the same $x$ twice the same code, and $x*$ any number of arguments or statements. Example: len($seq$) == 0',
    fields: [
      { key: 'pattern', label: 'Pattern', type: 'textarea', value: last?.pattern ?? '', placeholder: '$obj$.$method$($args*$)' },
      { key: 'filters', label: 'Filters', value: last ? Object.entries(last.filters).map(([k, v]) => `${k}=${v}`).join('; ') : '', placeholder: 'method=^(save|delete)$; obj=^self$' },
      {
        key: 'scope', label: 'Scope', type: 'select', value: 'project',
        options: [{ value: 'project', label: 'Whole project' }, ...(file?.endsWith('.py') ? [{ value: 'file', label: basename(file) }] : [])]
      }
    ],
    okLabel: 'Find'
  })
  const pattern = String(r?.pattern ?? '').trim()
  if (!r || !pattern) return
  await find({ pattern, filters: parseFilters(String(r.filters ?? '')), paths: r.scope === 'file' && file ? [file] : [root] })
}

/** Replace All for a structural search: every match replaced by `template` with its $variables$ filled in. */
export async function replaceStructurally(s: Structural, template: string): Promise<void> {
  try {
    const r = await invoke<{ changes: Record<string, string>; count: number }>('insight:request', 'ssr_replace', { root: getState().project?.root, paths: s.paths, pattern: s.pattern, filters: s.filters, replacement: template, sources: openSources() })
    for (const [path, text] of Object.entries(r.changes)) {
      await applyFileText(path, text) // an open file keeps its undo history
      if (getState().dirty[path]) await saveFile(path, { silent: true })
    }
    notify('success', `Replaced ${r.count} match${r.count === 1 ? '' : 'es'} in ${Object.keys(r.changes).length} file${Object.keys(r.changes).length === 1 ? '' : 's'}`)
    await find(s)
  } catch (e) {
    notify('error', 'Structural replace', reasonOf(e) || errorText(e))
  }
}
