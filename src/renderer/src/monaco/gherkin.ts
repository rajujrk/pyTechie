import * as monaco from 'monaco-editor'
import { featureSteps, findDefinition, type StepDef } from '../../../shared/gherkin'
import { basename, invoke, relPath, uriPath } from '../api'
import { applyFileText, ensureModel, openFile, saveFile } from '../services/editor'
import { run } from '../services/run'
import { errorText, getState, notify } from '../store'

/** BDD: Gherkin .feature files with their Python step definitions (python/pytechie_bdd.py, behave and pytest-bdd):
 *  highlighting, ⌘B from a step to its definition, undefined steps marked with Create Step Definition, step
 *  completion, and Run Feature File. */
export const GHERKIN = 'gherkin'
const OWNER = 'bdd'
type Steps = { steps: StepDef[]; bindings: Array<{ test: string; feature: string; line: number }>; framework: 'behave' | 'pytest-bdd' | null }

let cache: { root: string; p: Promise<Steps> } | null = null
const timers = new WeakMap<monaco.editor.ITextModel, ReturnType<typeof setTimeout>>()

/** The project's step definitions (read again after a Python file is saved). */
function bddSteps(): Promise<Steps> {
  const root = getState().project?.root ?? ''
  if (!cache || cache.root !== root)
    cache = { root, p: invoke<Steps>('insight:request', 'bdd_steps', { root }).catch(() => ({ steps: [], bindings: [], framework: null })) }
  return cache.p
}

/** A Python file changed: step definitions are read again and the open feature files checked again. */
export function invalidateBdd(): void {
  cache = null
  for (const m of monaco.editor.getModels()) if (m.getLanguageId() === GHERKIN) schedule(m, 200)
}

async function check(model: monaco.editor.ITextModel): Promise<void> {
  if (model.isDisposed() || model.getLanguageId() !== GHERKIN) return
  const s = await bddSteps()
  if (model.isDisposed()) return
  // without behave or pytest-bdd in the project there is nothing to define steps with
  const markers = !s.framework
    ? []
    : featureSteps(model.getValue())
        .filter((step) => !findDefinition(step, s.steps))
        .map((step) => ({
          severity: monaco.MarkerSeverity.Warning,
          message: `Undefined step reference: ${step.keyword} ${step.text}`,
          source: 'BDD',
          startLineNumber: step.line,
          startColumn: step.column,
          endLineNumber: step.line,
          endColumn: step.column + step.text.length
        }))
  monaco.editor.setModelMarkers(model, OWNER, markers)
}

function schedule(model: monaco.editor.ITextModel, delay = 500): void {
  clearTimeout(timers.get(model))
  timers.set(model, setTimeout(() => void check(model), delay))
}

/** Create Step Definition: a stub in the framework's steps file, opened at the new function. */
async function createStep(uri: string, line: number): Promise<void> {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri))
  const step = model && featureSteps(model.getValue()).find((x) => x.line === line)
  if (!model || !step) return
  try {
    const s = await bddSteps()
    const e = await invoke<{ path: string; text: string; line: number }>('insight:request', 'bdd_create_step', {
      root: getState().project?.root, framework: s.framework ?? 'behave', keyword: step.type, text: step.variants[0], feature: uriPath(model.uri)
    })
    await applyFileText(e.path, e.text)
    if (getState().dirty[e.path]) await saveFile(e.path, { silent: true })
    await openFile(e.path, { line: e.line })
    invalidateBdd()
  } catch (err) {
    notify('error', 'The step definition was not created', errorText(err))
  }
}

/** Run Feature File: behave runs the file; pytest-bdd runs the test module whose scenarios() loads it. */
export async function runFeature(path: string): Promise<void> {
  const root = getState().project?.root ?? ''
  const s = await bddSteps()
  if (s.framework === 'pytest-bdd') {
    const b = s.bindings.find((x) => x.feature === path)
    if (!b) return void notify('info', 'No test module loads this feature', `Add scenarios("${relPath(root, path)}") to a pytest test module.`)
    await run({ id: `bdd:${path}`, name: `pytest ${basename(b.test)}`, type: 'pytest', target: relPath(root, b.test), args: '', env: {}, cwd: '' })
  } else {
    await run({ id: `bdd:${path}`, name: `behave ${basename(path)}`, type: 'module', target: 'behave', args: JSON.stringify(relPath(root, path)), env: {}, cwd: '' })
  }
}

/** A parse-format step text as a snippet: {count:d} → ${1:count}. */
const snippet = (d: StepDef): string => {
  let n = 0
  return d.text.replace(/\$/g, '\\$').replace(/\{\{|\}\}|\{([^{}]*)\}/g, (m, field?: string) => (field === undefined ? m[0] : `\${${++n}:${field.split(':')[0] || 'value'}}`))
}

export function registerGherkin(): void {
  monaco.languages.register({ id: GHERKIN, extensions: ['.feature'], aliases: ['Gherkin', 'feature'] })
  monaco.languages.setLanguageConfiguration(GHERKIN, {
    comments: { lineComment: '#' },
    autoClosingPairs: [{ open: '"', close: '"' }, { open: '<', close: '>' }],
    folding: { offSide: true }
  })
  monaco.languages.setMonarchTokensProvider(GHERKIN, {
    defaultToken: '',
    tokenizer: {
      root: [
        [/^\s*#.*$/, 'comment'],
        [/@[\w.:-]+/, 'annotation'],
        [/^(\s*)(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Example|Examples|Scenarios)(:)/, ['', 'keyword', 'delimiter']],
        [/^(\s*)(Given|When|Then|And|But|\*)(?=\s)/, ['', 'keyword']],
        [/^\s*("""|```)/, 'string', '@docString'],
        [/"[^"]*"/, 'string'],
        [/<[^>]+>/, 'variable'],
        [/\|/, 'delimiter'],
        [/-?\b\d+(\.\d+)?\b/, 'number']
      ],
      docString: [
        [/^\s*("""|```)\s*$/, 'string', '@pop'],
        [/.*$/, 'string']
      ]
    }
  })
  monaco.languages.registerDefinitionProvider(GHERKIN, {
    async provideDefinition(model, position) {
      const step = featureSteps(model.getValue()).find((s) => s.line === position.lineNumber)
      const d = step && findDefinition(step, (await bddSteps()).steps)
      if (!d || !(await ensureModel(d.path).then(() => true, () => false))) return null
      return [{ uri: monaco.Uri.file(d.path), range: new monaco.Range(d.line, 1, d.line, 1) }]
    }
  })
  monaco.languages.registerCompletionItemProvider(GHERKIN, {
    triggerCharacters: [' '],
    async provideCompletionItems(model, position) {
      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1)
      const m = /^(\s*)(Given|When|Then|And|But|\*)\s+(.*)$/.exec(before)
      const step = featureSteps(model.getValue().split('\n').slice(0, position.lineNumber).join('\n')).pop()
      if (!m || !step || step.line !== position.lineNumber) return { suggestions: [] }
      const range = new monaco.Range(position.lineNumber, position.column - m[3].length, position.lineNumber, model.getLineMaxColumn(position.lineNumber))
      const defs = (await bddSteps()).steps.filter((d) => d.kind !== 're' && (d.keyword === step.type || d.keyword === 'step'))
      return {
        suggestions: defs.map((d) => ({
          label: { label: d.text, description: basename(d.path) },
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: snippet(d),
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range
        }))
      }
    }
  })
  monaco.editor.registerCommand('pytechie.bddCreateStep', (_acc, uri: string, line: number) => void createStep(uri, line))
  monaco.languages.registerCodeActionProvider(GHERKIN, {
    provideCodeActions(model, _range, context) {
      const actions = context.markers
        .filter((m) => m.source === 'BDD')
        .map((m) => ({ title: 'Create step definition', kind: 'quickfix', diagnostics: [m], isPreferred: true, command: { id: 'pytechie.bddCreateStep', title: 'Create step definition', arguments: [model.uri.toString(), m.startLineNumber] } }))
      return { actions, dispose() {} }
    }
  })
  const watch = (m: monaco.editor.ITextModel): void => {
    if (m.uri.scheme !== 'file') return
    if (m.getLanguageId() === GHERKIN) schedule(m, 200)
    m.onDidChangeContent(() => m.getLanguageId() === GHERKIN && schedule(m))
  }
  monaco.editor.getModels().forEach(watch)
  monaco.editor.onDidCreateModel(watch)
}
