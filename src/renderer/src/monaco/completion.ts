import * as monaco from 'monaco-editor'
import { completeStatement, expansions, requirementAt } from '../../../shared/completion'
import { invoke, uriPath } from '../api'
import { getState } from '../store'

/** Completion extras on the editor side: usage-based ranking, requirements files, Complete Current
 *  Statement (⇧⌘↩) and cyclic word expansion (⌥/). */
const K = monaco.languages.CompletionItemKind

// ---------------------------------------------------------------- ranking learned from use
const statsKey = (): string => `pytechie.completionStats:${getState().project?.root ?? ''}`
let stats: { key: string; counts: Record<string, number> } | null = null

function loadStats(): Record<string, number> {
  const key = statsKey()
  if (stats?.key === key) return stats.counts
  let counts: Record<string, number> = {}
  try {
    counts = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, number>
  } catch {
    /* unreadable: start again */
  }
  stats = { key, counts }
  return counts
}

/** Counts an accepted completion (the 500 most used labels are kept per project). */
export function recordAccepted(label: string): void {
  let counts = loadStats()
  counts[label] = (counts[label] ?? 0) + 1
  if (Object.keys(counts).length > 600) counts = Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 500))
  stats = { key: statsKey(), counts }
  try {
    localStorage.setItem(stats.key, JSON.stringify(counts))
  } catch {
    /* storage full or unavailable */
  }
}

/** Sort text: names picked before come first, then jedi's order; private names last. */
export function rankedSort(label: string, index: number): string {
  const used = Math.min(loadStats()[label] ?? 0, 9999)
  return `${label.startsWith('_') ? 2 : 1}${String(9999 - used).padStart(4, '0')}${String(index).padStart(4, '0')}`
}

export const ACCEPTED_COMMAND = 'pytechie.completionAccepted'

// ------------------------------------------------------------------------- requirements files
const REQUIREMENTS = /(^|\/)(requirements|constraints)[^/]*\.(txt|in)$/i
let packages: { python: string; names: Array<{ name: string; version: string }> } | null = null
const versions = new Map<string, string[]>()

async function installed(python: string): Promise<Array<{ name: string; version: string }>> {
  if (packages?.python !== python) packages = { python, names: await invoke<Array<{ name: string; version: string }>>('python:packages', python).catch(() => []) }
  return packages.names
}

export function registerCompletionExtras(): void {
  monaco.editor.registerCommand(ACCEPTED_COMMAND, (_acc, label: string) => recordAccepted(label))
  for (const lang of ['ini', 'plaintext']) {
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['=', '>', '<', '~'],
      async provideCompletionItems(model, position) {
        if (!REQUIREMENTS.test(uriPath(model.uri))) return { suggestions: [] }
        const python = getState().interpreter?.path
        const at = requirementAt(model.getLineContent(position.lineNumber).slice(0, position.column - 1))
        if (!at || !python) return { suggestions: [] }
        const range = new monaco.Range(position.lineNumber, position.column - at.prefix.length, position.lineNumber, position.column)
        if (at.kind === 'name') {
          const have = await installed(python)
          return { suggestions: have.map((p) => ({ label: { label: p.name, description: p.version }, kind: K.Module, insertText: p.name, range, detail: `installed ${p.version}` })) }
        }
        const key = at.name.toLowerCase()
        if (!versions.has(key)) versions.set(key, await invoke<string[]>('python:indexVersions', python, at.name).catch(() => []))
        const list = versions.get(key) ?? []
        return { suggestions: list.map((v, i) => ({ label: v, kind: K.Constant, insertText: v, range, sortText: String(i).padStart(5, '0'), detail: i === 0 ? 'latest' : undefined })) }
      }
    })
  }
}

// --------------------------------------------------------------- Complete Current Statement
/** ⇧⌘↩: closes what is open on the line, adds the block colon and starts the next line. */
export function completeCurrentStatement(ed: monaco.editor.ICodeEditor): void {
  const model = ed.getModel()
  const pos = ed.getPosition()
  if (!model || !pos) return
  const o = model.getOptions()
  const unit = o.insertSpaces ? ' '.repeat(o.indentSize) : '\t'
  const line = model.getLineContent(pos.lineNumber)
  const r = completeStatement(line, unit)
  ed.pushUndoStop()
  ed.executeEdits('completeStatement', [{ range: new monaco.Range(pos.lineNumber, 1, pos.lineNumber, line.length + 1), text: `${r.line}\n${r.nextIndent}` }])
  ed.setPosition({ lineNumber: pos.lineNumber + 1, column: r.nextIndent.length + 1 })
  ed.pushUndoStop()
  ed.focus()
}

// ------------------------------------------------------------------- cyclic word expansion
let cycle: { uri: string; version: number; line: number; start: number; prefix: string; list: string[]; i: number } | null = null

/** ⌥/: completes the word at the caret from the words in the open files; pressing again cycles. */
export function cyclicExpandWord(ed: monaco.editor.ICodeEditor): void {
  const model = ed.getModel()
  const pos = ed.getPosition()
  if (!model || !pos) return
  const again = !!cycle && cycle.uri === model.uri.toString() && cycle.version === model.getVersionId() && cycle.line === pos.lineNumber
  if (!again) {
    const word = model.getWordUntilPosition(pos)
    if (!word.word) return
    const others = monaco.editor.getModels().filter((m) => m !== model).slice(0, 20).map((m) => m.getValue())
    const list = expansions(model.getValue(), model.getOffsetAt(pos), word.word, others)
    if (!list.length) return
    cycle = { uri: model.uri.toString(), version: 0, line: pos.lineNumber, start: word.startColumn, prefix: word.word, list, i: -1 }
  }
  const c = cycle!
  c.i = (c.i + 1) % (c.list.length + 1)
  const text = c.i === c.list.length ? c.prefix : c.list[c.i] // after the last one, back to what was typed
  ed.executeEdits('cyclicExpandWord', [{ range: new monaco.Range(pos.lineNumber, c.start, pos.lineNumber, pos.column), text }])
  ed.setPosition({ lineNumber: pos.lineNumber, column: c.start + text.length })
  c.version = model.getVersionId()
}
