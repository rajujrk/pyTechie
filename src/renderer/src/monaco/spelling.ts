import * as monaco from 'monaco-editor'
import { spellWords } from '../../../shared/spelling'
import { getState, updateProjectCfg, updateSettings } from '../store'

/** The Spelling inspection: typos marked in Python, Markdown and text files (words from shared/spelling.ts, checked
 *  with the system spell checker), with quick fixes: a correction, Rename for a name, or a dictionary. */
const OWNER = 'spelling'
const LANGS = ['python', 'markdown', 'plaintext']
const known = new Map<string, boolean>() // word → misspelled (the spell checker's answer, kept)
const timers = new WeakMap<monaco.editor.ITextModel, ReturnType<typeof setTimeout>>()

function misspelled(words: string[]): boolean[] {
  const ask = [...new Set(words.filter((w) => !known.has(w)))]
  if (ask.length) window.api.spell.misspelled(ask).forEach((bad, i) => known.set(ask[i], bad))
  return words.map((w) => known.get(w) ?? false)
}

const accepted = (): Set<string> => {
  const s = getState()
  return new Set([...(s.cfg.dictionary ?? []), ...(s.settings?.userDictionary ?? [])])
}

function check(model: monaco.editor.ITextModel): void {
  if (model.isDisposed()) return
  if (getState().settings?.spellcheck === false || !LANGS.includes(model.getLanguageId())) {
    monaco.editor.setModelMarkers(model, OWNER, [])
    return
  }
  const ok = accepted()
  const words = spellWords(model.getValue(), model.getLanguageId()).filter((w) => !ok.has(w.word.toLowerCase()))
  const bad = misspelled(words.map((w) => w.word))
  const markers = words
    .filter((_, i) => bad[i])
    .slice(0, 500)
    .map((w) => ({
      severity: monaco.MarkerSeverity.Info,
      message: `Typo: In word '${w.word}'`,
      source: 'Spelling',
      code: w.kind,
      startLineNumber: w.line,
      startColumn: w.column,
      endLineNumber: w.line,
      endColumn: w.column + w.word.length
    }))
  monaco.editor.setModelMarkers(model, OWNER, markers)
}

function schedule(model: monaco.editor.ITextModel, delay = 600): void {
  clearTimeout(timers.get(model))
  timers.set(model, setTimeout(() => check(model), delay))
}

/** Checks every open file again (after a dictionary or the setting changed). */
export function recheckSpelling(): void {
  for (const m of monaco.editor.getModels()) if (m.uri.scheme === 'file') check(m)
}

async function save(word: string, where: 'project' | 'user'): Promise<void> {
  const w = word.toLowerCase()
  if (where === 'project') await updateProjectCfg({ dictionary: [...new Set([...(getState().cfg.dictionary ?? []), w])].sort() })
  else await updateSettings({ userDictionary: [...new Set([...(getState().settings?.userDictionary ?? []), w])].sort() })
  recheckSpelling()
}

/** The correction in the case of the word it replaces (Teh → The, TEH → THE). */
const sameCase = (word: string, fix: string): string =>
  word === word.toUpperCase() ? fix.toUpperCase() : word[0] === word[0].toUpperCase() ? fix[0].toUpperCase() + fix.slice(1) : fix

export function registerSpelling(): void {
  const watch = (m: monaco.editor.ITextModel): void => {
    if (m.uri.scheme !== 'file') return
    schedule(m, 300)
    m.onDidChangeContent(() => schedule(m))
    m.onDidChangeLanguage(() => schedule(m, 0))
    m.onWillDispose(() => clearTimeout(timers.get(m)))
  }
  monaco.editor.getModels().forEach(watch)
  monaco.editor.onDidCreateModel(watch)
  monaco.editor.registerCommand('pytechie.spellSave', (_acc, word: string, where: 'project' | 'user') => void save(word, where))
  monaco.languages.registerCodeActionProvider(LANGS, {
    provideCodeActions(model, _range, context) {
      const actions: monaco.languages.CodeAction[] = []
      for (const m of context.markers.filter((x) => x.source === 'Spelling')) {
        const word = model.getValueInRange(m)
        if (m.code === 'identifier') {
          // a name: renaming it changes its uses too
          actions.push({ title: `Rename '${word}'…`, kind: 'quickfix', diagnostics: [m], command: { id: 'editor.action.rename', title: 'Rename' } })
        } else {
          window.api.spell.suggest(word).slice(0, 5).forEach((fix, i) =>
            actions.push({
              title: `Change to '${sameCase(word, fix)}'`,
              kind: 'quickfix',
              diagnostics: [m],
              isPreferred: i === 0,
              edit: { edits: [{ resource: model.uri, versionId: model.getVersionId(), textEdit: { range: m, text: sameCase(word, fix) } }] }
            })
          )
        }
        actions.push({ title: `Save '${word}' to project dictionary`, kind: 'quickfix', diagnostics: [m], command: { id: 'pytechie.spellSave', title: 'Save', arguments: [word, 'project'] } })
        actions.push({ title: `Save '${word}' to user dictionary`, kind: 'quickfix', diagnostics: [m], command: { id: 'pytechie.spellSave', title: 'Save', arguments: [word, 'user'] } })
      }
      return { actions, dispose() {} }
    }
  })
}
