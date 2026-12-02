import {
  ArrowUpCircle, ChartColumnBig, ChevronLeft, ChevronRight, Download, Eraser, ExternalLink, FileDown, Image as ImageIcon, Package,
  PackagePlus, RefreshCw, RotateCcw, Search, Square, Table2, Trash2, Variable as VarIcon, CircleDot, Terminal, History, Settings2, Bug
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { basename, invoke, on } from '../../api'
import { monaco } from '../../monaco/setup'
import { addEditorCommand, openVirtualTab } from '../../services/editor'
import { bindCell, consoleKernel, getKernel, refreshVariables, type MimeBundle } from '../../services/kernel'
import { installPackages } from '../../services/python'
import { errorText, getState, notify, openDialog, setState, showTool, updateProjectCfg, useStore, type Variable } from '../../store'
import { Empty, Markdown, MimeView, Modal, PanelHead, useDebounced } from '../common'
import { closeModal, openModal } from '../dialogs/Ask'

// ============================================================================ Python Console
type Out = { kind: 'stream'; name: string; text: string } | { kind: 'mime'; data: MimeBundle } | { kind: 'error'; text: string }
interface Entry {
  id: number
  code: string
  outs: Out[]
  status: 'running' | 'ok' | 'error'
  input?: { prompt: string; resolve: (v: string) => void }
}

let entryId = 0
let consoleEntries: Entry[] = []
const consoleListeners = new Set<() => void>()
const setEntries = (fn: (e: Entry[]) => Entry[]): void => {
  consoleEntries = fn(consoleEntries)
  consoleListeners.forEach((l) => l())
}
const history: string[] = []
let historyRoot = ''
const historyKey = (root: string): string => `pytechie.consoleHistory:${root}`
/** Console history is kept per project across restarts (newest last, at most 300 entries). A command
 *  run again moves to the end instead of being listed twice. */
function loadHistory(root: string): void {
  if (historyRoot === root) return
  historyRoot = root
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey(root)) || '[]') as string[]
    history.splice(0, history.length, ...saved.filter((c, i) => saved.lastIndexOf(c) === i))
  } catch {
    history.length = 0
  }
}
function remember(code: string): void {
  const at = history.lastIndexOf(code)
  if (at >= 0) history.splice(at, 1)
  history.push(code)
  if (history.length > 300) history.splice(0, history.length - 300)
  try {
    if (historyRoot) localStorage.setItem(historyKey(historyRoot), JSON.stringify(history))
  } catch {
    /* storage full or unavailable */
  }
}

/** Browse Console History (⌥⌘E): search, put a command back into the console, or run it again. */
export function openConsoleHistory(): void {
  openModal(<ConsoleHistory />)
}
function ConsoleHistory(): JSX.Element {
  const [q, setQ] = useState('')
  const items = [...history].reverse().filter((h) => !q || h.toLowerCase().includes(q.toLowerCase()))
  const [sel, setSel] = useState(0)
  const insert = (code: string): void => {
    const m = monaco.editor.getModel(monaco.Uri.from({ scheme: 'cell', path: '/python-console' }))
    m?.setValue(code)
    closeModal()
    showTool('console')
  }
  const pick = items[Math.min(sel, items.length - 1)]
  return (
    <Modal title="Console History" onClose={closeModal} width={680} footer={<><span className="faint grow" style={{ fontSize: 12 }}>{history.length} entries · ↩ insert · ⌘↩ execute</span><button className="btn" disabled={!pick} onClick={() => pick && insert(pick)}>Insert</button><button className="btn primary" disabled={!pick} onClick={() => { if (pick) { closeModal(); void runInConsole(pick) } }}>Execute</button></>}>
      <input
        className="input"
        autoFocus
        placeholder="Search history"
        value={q}
        onChange={(e) => { setQ(e.target.value); setSel(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, items.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)) }
          else if (e.key === 'Enter' && pick) { e.preventDefault(); if (e.metaKey) { closeModal(); void runInConsole(pick) } else insert(pick) }
        }}
      />
      <div className="console-history">
        {!items.length && <div className="faint" style={{ padding: 10 }}>No matching commands</div>}
        {items.slice(0, 200).map((h, i) => (
          <pre key={i} className={`console-history-item${i === sel ? ' sel' : ''}`} onClick={() => setSel(i)} onDoubleClick={() => insert(h)}>{h}</pre>
        ))}
      </div>
    </Modal>
  )
}

/** Run File in Python Console: runs a file as __main__ and leaves its top-level names in the console. */
export async function runFileInConsole(path: string): Promise<void> {
  const dir = path.slice(0, path.lastIndexOf('/')) || '/'
  await runInConsole(`runfile(${JSON.stringify(path)}, wdir=${JSON.stringify(dir)})`)
}

export async function runInConsole(code: string): Promise<void> {
  if (!code.trim()) return
  if (!getState().interpreter) {
    notify('warning', 'No interpreter', 'Select a Python interpreter to use the console.')
    return
  }
  remember(code)
  const id = ++entryId
  setEntries((e) => [...e, { id, code, outs: [], status: 'running' }])
  const push = (o: Out): void =>
    setEntries((es) =>
      es.map((x) => {
        if (x.id !== id) return x
        const outs = x.outs.slice()
        const last = outs[outs.length - 1]
        if (o.kind === 'stream' && last?.kind === 'stream' && last.name === o.name) outs[outs.length - 1] = { ...last, text: last.text + o.text }
        else outs.push(o)
        return { ...x, outs }
      })
    )
  if (!getState().variablesSource) setState({ variablesSource: consoleKernel.id })
  const status = await consoleKernel
    .execute(code, {
      onStream: (name, text) => push({ kind: 'stream', name, text }),
      onDisplay: (data) => push({ kind: 'mime', data }),
      onResult: (data) => push({ kind: 'mime', data }),
      onError: (_n, _v, tb) => push({ kind: 'error', text: tb.join('') }),
      onInput: (prompt) => new Promise((resolve) => setEntries((es) => es.map((x) => (x.id === id ? { ...x, input: { prompt, resolve } } : x))))
    })
    .catch((e) => {
      push({ kind: 'error', text: errorText(e) })
      return 'error' as const
    })
  setEntries((es) => es.map((x) => (x.id === id ? { ...x, status, input: undefined } : x)))
}

window.addEventListener('pytechie:consoleRun', (e) => void runInConsole((e as CustomEvent).detail as string))

function needsMoreInput(code: string): boolean {
  const lines = code.split('\n')
  const last = lines[lines.length - 1]
  if (/[:\\,]\s*$/.test(last) || /^\s*@/.test(last)) return true
  let depth = 0
  for (const ch of code.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '')) {
    if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
  }
  if (depth > 0) return true
  return lines.length > 1 && last.trim() !== '' && /^\s+/.test(last)
}

function ConsoleInput(): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const settings = useStore((s) => s.settings)!
  useEffect(() => {
    const uri = monaco.Uri.from({ scheme: 'cell', path: '/python-console' })
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel('', 'python', uri)
    bindCell(uri.toString(), consoleKernel)
    const lh = Math.round(settings.editorFontSize * 1.5)
    const ed = monaco.editor.create(host.current!, {
      model,
      minimap: { enabled: false },
      lineNumbers: (n) => (n === 1 ? '>>>' : '...'),
      lineNumbersMinChars: 3,
      glyphMargin: false,
      folding: false,
      scrollBeyondLastLine: false,
      overviewRulerLanes: 0,
      renderLineHighlight: 'none',
      fontFamily: settings.editorFontFamily,
      fontSize: settings.editorFontSize,
      lineHeight: lh,
      scrollbar: { vertical: 'hidden' },
      automaticLayout: true,
      fixedOverflowWidgets: true,
      padding: { top: 6, bottom: 6 }
    })
    let hi = history.length
    const resize = (): void => {
      host.current!.style.height = `${Math.min(Math.max(ed.getContentHeight(), lh + 12), 220)}px`
      ed.layout()
    }
    ed.onDidContentSizeChange(resize)
    resize()
    const submit = (): void => {
      const code = model.getValue()
      model.setValue('')
      hi = history.length + 1
      void runInConsole(code)
    }
    addEditorCommand(ed, monaco.KeyCode.Enter, () => {
      const code = model.getValue()
      if (code.trim() && !needsMoreInput(code)) submit()
      else ed.trigger('kb', 'type', { text: '\n' })
    }, '!suggestWidgetVisible')
    addEditorCommand(ed, monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, submit)
    addEditorCommand(ed, monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyE, openConsoleHistory)
    addEditorCommand(ed, monaco.KeyCode.UpArrow, () => {
      if (ed.getPosition()!.lineNumber === 1 && history.length) {
        hi = Math.max(0, hi - 1)
        model.setValue(history[hi] ?? '')
      } else ed.trigger('kb', 'cursorUp', null)
    }, '!suggestWidgetVisible')
    addEditorCommand(ed, monaco.KeyCode.DownArrow, () => {
      if (ed.getPosition()!.lineNumber === model.getLineCount() && history.length) {
        hi = Math.min(history.length, hi + 1)
        model.setValue(history[hi] ?? '')
      } else ed.trigger('kb', 'cursorDown', null)
    }, '!suggestWidgetVisible')
    setTimeout(() => ed.focus(), 50)
    return () => {
      ed.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <div ref={host} style={{ borderTop: '1px solid var(--border)', flexShrink: 0 }} />
}

function OutBlock({ o }: { o: Out }): JSX.Element {
  if (o.kind === 'mime') return <MimeView data={o.data} />
  return <pre className={o.kind === 'error' ? 'traceback' : o.name === 'stderr' ? 'err' : ''}>{o.kind === 'error' ? o.text.replace(/\x1b\[[0-9;]*m/g, '') : o.text}</pre>
}

export function ConsoleView(): JSX.Element {
  const [, force] = useState(0)
  const [showVars, setShowVars] = useState(true)
  const interpreter = useStore((s) => s.interpreter)
  const logRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const l = (): void => force((n) => n + 1)
    consoleListeners.add(l)
    const off = consoleKernel.subscribe(l)
    if (getState().interpreter && consoleKernel.status === 'stopped') void consoleKernel.ensure().then(() => setState({ variablesSource: consoleKernel.id })).catch((e) => notify('error', 'Python Console', errorText(e)))
    return () => {
      consoleListeners.delete(l)
      off()
    }
  }, [])
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  })
  const root = useStore((s) => s.project?.root ?? '')
  const debugging = useStore((s) => !!s.debug.sessionId && s.runs.some((r) => r.id === s.debug.sessionId && r.config.id === 'attach:console'))
  loadHistory(root)
  const st = consoleKernel.status
  return (
    <>
      <PanelHead>
        <span className="row faint" style={{ fontSize: 12, gap: 5 }}>
          <CircleDot size={10} style={{ color: st === 'busy' ? 'var(--warn)' : st === 'idle' ? 'var(--ok)' : 'var(--text-faint)' }} />
          {interpreter ? `Python ${consoleKernel.pythonVersion || interpreter.version}` : 'No interpreter'}
        </span>
        <button className="icon-btn sm" title="Interrupt" disabled={st !== 'busy'} onClick={() => void consoleKernel.interrupt()}><Square size={12} /></button>
        <button className="icon-btn sm" title="Restart console" onClick={() => void consoleKernel.restart().then(() => setEntries(() => []))}><RotateCcw size={13} /></button>
        <button className="icon-btn sm" title="Clear" onClick={() => setEntries(() => [])}><Eraser size={13} /></button>
        <button className={`icon-btn sm${showVars ? ' active' : ''}`} title="Show variables" onClick={() => setShowVars(!showVars)}><VarIcon size={13} /></button>
        <button className={`icon-btn sm${debugging ? ' active' : ''}`} title={debugging ? 'Debugger attached (stop the Python Console session in Debug to detach)' : 'Attach Debugger'} onClick={() => void import('../../services/run').then((m) => m.attachToConsole())}><Bug size={13} /></button>
        <button className="icon-btn sm" title="Browse Console History (⌥⌘E)" onClick={openConsoleHistory}><History size={13} /></button>
      </PanelHead>
      <div className="split-pane grow" style={{ minHeight: 0 }}>
        <div className="col grow" style={{ gap: 0, minHeight: 0 }}>
          <div ref={logRef} className="panel-body">
            {consoleEntries.length === 0 && (
              <div className="faint" style={{ padding: 12, fontSize: 12.5 }}>
                Interactive Python with your project interpreter. <b>Enter</b> runs, <b>Shift+Enter</b> adds a line, <b>↑/↓</b> browse history.
                <br />Tip: select code in the editor and press <span className="kbd">⌥⇧E</span> to send it here.
              </div>
            )}
            {consoleEntries.map((e) => (
              <div key={e.id} className="console-entry">
                <pre className="prompt">{e.code.split('\n').map((l, i) => (i === 0 ? '>>> ' : '... ') + l).join('\n')}</pre>
                {e.outs.map((o, i) => <OutBlock key={i} o={o} />)}
                {e.input && (
                  <div className="row">
                    <span className="mono faint">{e.input.prompt}</span>
                    <input className="input grow" autoFocus onKeyDown={(ev) => {
                      if (ev.key !== 'Enter') return
                      const v = ev.currentTarget.value
                      e.input!.resolve(v)
                      setEntries((es) => es.map((x) => (x.id === e.id ? { ...x, input: undefined, outs: [...x.outs, { kind: 'stream', name: 'stdout', text: `${e.input!.prompt}${v}\n` }] } : x)))
                    }} />
                  </div>
                )}
              </div>
            ))}
          </div>
          <ConsoleInput />
        </div>
        {showVars && (
          <div className="pane" style={{ width: 340, borderLeft: '1px solid var(--border)' }}>
            <VariablesTable source={consoleKernel.id} compact />
          </div>
        )}
      </div>
    </>
  )
}

// =================================================================================== SciView
const VIEWABLE = new Set(['dataframe', 'series', 'ndarray', 'tensor', 'polars'])

function VariablesTable({ source, compact }: { source: string; compact?: boolean }): JSX.Element {
  const variables = useStore((s) => s.variables)
  const current = useStore((s) => s.variablesSource)
  const [q, setQ] = useState('')
  const [group, setGroup] = useState<'all' | 'data' | 'collections' | 'scalars'>('all')
  useEffect(() => {
    if (current !== source) setState({ variablesSource: source })
    void refreshVariables(getKernel(source))
  }, [source, current])
  const groupOf = (v: Variable): typeof group => (v.kind !== 'object' ? 'data' : /^(list|tuple|dict|set|frozenset|deque|OrderedDict|defaultdict|Counter)$/.test(v.type) ? 'collections' : /^(int|float|complex|bool|str|bytes|NoneType|Decimal|Fraction|datetime|date|float\d*|int\d*)/.test(v.type) ? 'scalars' : 'all')
  const list = (current === source ? variables : []).filter((v) => (!q || v.name.toLowerCase().includes(q.toLowerCase())) && (group === 'all' || groupOf(v) === group))
  const view = (v: Variable): void => openVirtualTab('table', v.name, { kernel: source, name: v.name }, `table:${source}:${v.name}`)
  return (
    <div className="col" style={{ gap: 0, height: '100%' }}>
      <div className="row" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
        <input className="input grow" style={{ height: 24 }} placeholder="Filter variables" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input slim" title="Show" value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>
          <option value="all">All</option>
          <option value="data">Arrays &amp; frames</option>
          <option value="collections">Collections</option>
          <option value="scalars">Scalars &amp; strings</option>
        </select>
        <button className="icon-btn sm" title="Refresh" onClick={() => void refreshVariables(getKernel(source))}><RefreshCw size={12} /></button>
      </div>
      <div className="panel-body">
        {list.length === 0 ? (
          <Empty title={getKernel(source)?.status === 'stopped' ? 'Kernel not running' : 'No variables yet'} />
        ) : (
          <table className="var-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                {!compact && <th>Shape</th>}
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.name} onDoubleClick={() => (VIEWABLE.has(v.kind) || /^(list|tuple|dict)$/.test(v.type)) && view(v)}>
                  <td style={{ color: 'var(--accent-2)', fontWeight: 500 }}>{v.name}</td>
                  <td className="faint">{v.type}{compact && v.shape ? ` (${v.shape})` : ''}</td>
                  {!compact && <td className="faint">{v.shape}</td>}
                  <td className="val" title={v.value}>
                    {(VIEWABLE.has(v.kind) || /^(list|tuple|dict)$/.test(v.type)) && (
                      <a onClick={() => view(v)} style={{ marginRight: 6 }}>
                        <Table2 size={11} /> View
                      </a>
                    )}
                    {v.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function Plots(): JSX.Element {
  const plots = useStore((s) => s.plots)
  const [sel, setSel] = useState<number | null>(null)
  const save = async (src: string): Promise<void> => {
    const p = await invoke<string | null>('dialog:saveFile', 'plot.png')
    if (p) await invoke('fs:writeBase64', p, src.replace(/^data:image\/png;base64,/, ''))
  }
  if (!plots.length) return <Empty icon={<ImageIcon size={22} />} title="No plots yet">
    <span className="faint">matplotlib figures from runs, the console and notebooks appear here.</span>
  </Empty>
  if (sel !== null && plots[sel]) {
    const p = plots[sel]
    return (
      <div className="col grow" style={{ gap: 0, height: '100%' }}>
        <div className="row" style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)' }}>
          <button className="icon-btn sm" onClick={() => setSel(null)}><ChevronLeft size={14} /></button>
          <span className="faint" style={{ fontSize: 12 }}>{p.source} · {new Date(p.time).toLocaleTimeString()}</span>
          <span className="spacer" />
          <button className="icon-btn sm" disabled={sel === 0} onClick={() => setSel(sel - 1)}><ChevronLeft size={14} /></button>
          <span className="faint" style={{ fontSize: 12 }}>{sel + 1}/{plots.length}</span>
          <button className="icon-btn sm" disabled={sel === plots.length - 1} onClick={() => setSel(sel + 1)}><ChevronRight size={14} /></button>
          <button className="icon-btn sm" title="Save as PNG" onClick={() => void save(p.src)}><FileDown size={14} /></button>
          <button className="icon-btn sm" title="Delete" onClick={() => (setState((s) => ({ plots: s.plots.filter((x) => x.id !== p.id) })), setSel(null))}><Trash2 size={13} /></button>
        </div>
        <div className="grow" style={{ overflow: 'auto', display: 'grid', placeItems: 'center', padding: 12 }}>
          <img src={p.src} style={{ maxWidth: '100%', background: '#fff', borderRadius: 8 }} />
        </div>
      </div>
    )
  }
  return (
    <div className="panel-body">
      <div className="row" style={{ padding: '6px 10px' }}>
        <span className="faint" style={{ fontSize: 12 }}>{plots.length} plots</span>
        <span className="spacer" />
        <button className="btn small" onClick={() => setState({ plots: [] })}><Trash2 size={12} /> Clear</button>
      </div>
      <div className="plots">
        {plots.map((p, i) => (
          <div key={p.id} className="plot-thumb" onClick={() => setSel(i)} title={p.source}>
            <img src={p.src} />
          </div>
        ))}
      </div>
    </div>
  )
}

export function SciView(): JSX.Element {
  const [tab, setTab] = useState<'vars' | 'plots'>('vars')
  const source = useStore((s) => s.variablesSource) || consoleKernel.id
  const tabs = useStore((s) => s.tabs)
  const plots = useStore((s) => s.plots.length)
  const sources = [{ id: consoleKernel.id, label: 'Python Console' }, ...tabs.filter((t) => t.kind === 'notebook').map((t) => ({ id: `nb:${t.path}`, label: basename(t.path) }))]
  return (
    <>
      <PanelHead>
        <div className="subtabs">
          <span className={`subtab${tab === 'vars' ? ' on' : ''}`} onClick={() => setTab('vars')}><VarIcon size={12} /> Variables</span>
          <span className={`subtab${tab === 'plots' ? ' on' : ''}`} onClick={() => setTab('plots')}><ChartColumnBig size={12} /> Plots {plots > 0 && <span className="badge">{plots}</span>}</span>
        </div>
        {tab === 'vars' && (
          <select className="input" style={{ height: 24, maxWidth: 160 }} value={source} onChange={(e) => setState({ variablesSource: e.target.value })}>
            {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        )}
      </PanelHead>
      {tab === 'vars' ? (
        getKernel(source)?.status === 'stopped' || !getKernel(source) ? (
          <Empty icon={<Terminal size={22} />} title="Start the Python Console or run a notebook cell to inspect variables">
            <button className="btn small" onClick={() => showTool('console')}>Open Python Console</button>
          </Empty>
        ) : (
          <VariablesTable source={source} />
        )
      ) : (
        <Plots />
      )}
    </>
  )
}

// ================================================================================== Packages
interface Pkg { name: string; version: string; latest?: string }
interface PypiInfo { name: string; summary: string; version: string; homepage?: string; license?: string; requiresPython?: string; author?: string; description: string; versions: string[] }

const STACKS: Array<[string, string[]]> = [
  ['Data Science', ['numpy', 'pandas', 'matplotlib', 'seaborn', 'scipy']],
  ['Jupyter', ['ipykernel', 'ipywidgets']],
  ['scikit-learn', ['scikit-learn', 'joblib']],
  ['PyTorch', ['torch', 'torchvision', 'torchaudio']],
  ['TensorFlow', ['tensorflow']],
  ['Hugging Face', ['transformers', 'datasets', 'accelerate', 'huggingface_hub']],
  ['LLM apps', ['anthropic', 'python-dotenv']],
  ['Experiment tracking', ['tensorboard', 'mlflow']],
  ['Testing', ['pytest', 'pytest-cov']]
]

export function PackagesView(): JSX.Element {
  const interpreter = useStore((s) => s.interpreter)
  const [pkgs, setPkgs] = useState<Pkg[] | null>(null)
  const [outdated, setOutdated] = useState<Record<string, string>>({})
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 450)
  const [remote, setRemote] = useState<Array<{ name: string; version: string; summary: string }>>([])
  const [sel, setSel] = useState<string | null>(null)
  const [info, setInfo] = useState<PypiInfo | null>(null)
  const [version, setVersion] = useState('')
  const [log, setLog] = useState('')
  const [busy, setBusy] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const repos = useStore((s) => s.cfg.packageIndex)
  const [pipOpts, setPipOpts] = useState('')
  const [onlyOutdated, setOnlyOutdated] = useState(false)

  const reload = useCallback(async () => {
    if (!interpreter) return
    setPkgs(null)
    try {
      setPkgs(await invoke<Pkg[]>('python:packages', interpreter.path))
    } catch (e) {
      setPkgs([])
      notify('error', 'Could not list packages', errorText(e))
    }
  }, [interpreter])

  useEffect(() => {
    void reload()
    const h = (): void => void reload()
    window.addEventListener('pytechie:packagesChanged', h)
    const off = on<string>('python:log', (s) => {
      setLog((l) => (l + s).slice(-30000))
      setShowLog(true)
    })
    return () => {
      window.removeEventListener('pytechie:packagesChanged', h)
      off()
    }
  }, [reload])

  useEffect(() => {
    if (!dq.trim()) return setRemote([])
    // a custom index has no search API: offer the exact name, looked up when selected
    if (repos?.url) return setRemote(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(dq.trim()) ? [{ name: dq.trim(), version: '', summary: `Look up in ${repos.url}` }] : [])
    void invoke<Array<{ name: string; version: string; summary: string }>>('python:pypiSearch', dq.trim()).then(setRemote).catch(() => setRemote([]))
  }, [dq, repos?.url])

  useEffect(() => {
    if (!sel || !interpreter) return setInfo(null)
    setInfo(null)
    let live = true
    void (async () => {
      const custom = !!(repos?.url || repos?.extraUrls?.length)
      const [pypi, idx] = await Promise.all([
        invoke<PypiInfo>('python:pypiInfo', sel).catch(() => null),
        custom ? invoke<string[]>('python:indexVersions', interpreter.path, sel, repos).catch((e) => (notify('warning', `No versions of ${sel} in the package index`, errorText(e)), null)) : Promise.resolve(null)
      ])
      if (!live) return
      const i = idx ? { ...(pypi ?? { name: sel, summary: `From ${repos?.url ?? repos?.extraUrls?.[0]}`, description: '' }), version: idx[0] ?? '', versions: idx } : pypi
      setInfo(i)
      if (i) setVersion(i.version)
    })()
    return () => {
      live = false
    }
  }, [sel, interpreter, repos])
  const manageRepos = async (): Promise<void> => {
    const { askForm } = await import('../dialogs/Ask')
    const r = await askForm({
      title: 'Package Index',
      okLabel: 'Save',
      message: 'Saved in the project file (.pml) and used by Python Packages. Leave the index URL empty to use PyPI.',
      fields: [
        { key: 'indexUrl', label: 'Index URL (replaces PyPI)', value: repos?.url ?? '', placeholder: 'https://pypi.org/simple' },
        { key: 'extra', label: 'Extra index URLs (one per line)', type: 'textarea', value: (repos?.extraUrls ?? []).join('\n') }
      ]
    })
    if (!r) return
    const index = String(r.indexUrl ?? '').trim()
    const extra = String(r.extra ?? '').split('\n').map((s) => s.trim()).filter(Boolean)
    const bad = [index, ...extra].filter((s) => s && !/^(https?|file):\/\//.test(s))
    if (bad.length) return void notify('error', 'Repository URLs must start with http://, https:// or file://', bad.join('\n'))
    await updateProjectCfg({ packageIndex: index || extra.length ? { url: index || undefined, extraUrls: extra.length ? extra : undefined } : undefined })
    setSel(null)
  }

  const installed = useMemo(() => new Map((pkgs ?? []).map((p) => [p.name.toLowerCase().replace(/_/g, '-'), p])), [pkgs])
  const norm = (n: string): string => n.toLowerCase().replace(/_/g, '-')
  const filtered = (pkgs ?? []).filter((p) => (!q || p.name.toLowerCase().includes(q.toLowerCase())) && (!onlyOutdated || !!outdated[norm(p.name)]))
  const notInstalled = remote.filter((r) => !installed.has(norm(r.name)))
  const selInstalled = sel ? installed.get(norm(sel)) : undefined

  const act = async (action: 'install' | 'uninstall' | 'upgrade', spec: string[]): Promise<void> => {
    setBusy(true)
    setLog('')
    await installPackages(spec, action, action === 'uninstall' ? [] : pipOpts.split(/\s+/).filter(Boolean))
    setBusy(false)
  }
  const outdatedNames = (pkgs ?? []).filter((p) => outdated[norm(p.name)]).map((p) => p.name)

  if (!interpreter)
    return (<><PanelHead /><Empty icon={<Package size={22} />} title="No Python interpreter configured"><button className="btn small" onClick={() => openDialog('interpreter')}>Configure interpreter…</button></Empty></>)

  return (
    <>
      <PanelHead>
        <a className="ellipsis" style={{ fontSize: 12, maxWidth: 160 }} onClick={() => openDialog('interpreter')} title={interpreter.path}>{interpreter.label}</a>
        <button className="icon-btn sm" title="Refresh" onClick={() => void reload()}><RefreshCw size={12} /></button>
        <button className="icon-btn sm" title="Check for updates" onClick={async () => {
          const list = await invoke<Pkg[]>('python:packages', interpreter.path, true).catch(() => [])
          setOutdated(Object.fromEntries(list.map((p) => [norm(p.name), p.latest ?? ''])))
          notify('info', list.length ? `${list.length} package${list.length > 1 ? 's' : ''} can be upgraded` : 'All packages are up to date')
        }}><ArrowUpCircle size={13} /></button>
        {outdatedNames.length > 0 && (
          <>
            <button className={`btn small${onlyOutdated ? ' primary' : ''}`} title="Show only packages with updates" onClick={() => setOnlyOutdated(!onlyOutdated)}>{outdatedNames.length} outdated</button>
            <button className="btn small" disabled={busy} title={`pip install -U ${outdatedNames.join(' ')}`} onClick={() => void act('upgrade', outdatedNames)}>Upgrade all</button>
          </>
        )}
        <button className={`icon-btn sm${repos?.url || repos?.extraUrls?.length ? ' active' : ''}`} title={repos?.url || repos?.extraUrls?.length ? `Package index: ${[repos.url, ...(repos.extraUrls ?? [])].filter(Boolean).join(', ')}` : 'Package Index…'} onClick={() => void manageRepos()}><Settings2 size={13} /></button>
      </PanelHead>
      <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }} className="col">
        <div className="row input" style={{ gap: 6 }}>
          <Search size={13} className="faint" />
          <input style={{ flex: 1, border: 'none', background: 'transparent', outline: 'none' }} placeholder="Search installed and PyPI packages" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
          {STACKS.map(([label, list]) => (
            <span key={label} className="chip" title={`pip install ${list.join(' ')}`} onClick={() => void act('install', list)}>
              <PackagePlus size={11} /> {label}
            </span>
          ))}
        </div>
      </div>
      <div className="col grow" style={{ gap: 0, minHeight: 0 }}>
        <div className="panel-body" style={{ flex: sel ? '0 0 45%' : 1 }}>
          {pkgs === null && <div className="empty"><span className="progress-line" />Loading packages…</div>}
          {filtered.map((p) => (
            <div key={p.name} className={`list-row${sel === p.name ? ' sel' : ''}`} onClick={() => setSel(p.name)}>
              <Package size={13} className="faint" />
              <span className="grow ellipsis">{p.name}</span>
              <span className="faint mono" style={{ fontSize: 12 }}>{p.version}</span>
              {outdated[norm(p.name)] && <span className="badge accent" title="Update available">→ {outdated[norm(p.name)]}</span>}
            </div>
          ))}
          {notInstalled.length > 0 && <div className="section-title">PyPI</div>}
          {notInstalled.map((r) => (
            <div key={r.name} className={`list-row${sel === r.name ? ' sel' : ''}`} onClick={() => setSel(r.name)}>
              <Download size={13} className="info" />
              <span className="ellipsis" style={{ maxWidth: 150 }}>{r.name}</span>
              <span className="faint ellipsis grow" style={{ fontSize: 12 }}>{r.summary}</span>
            </div>
          ))}
        </div>
        {sel && (
          <div className="panel-body" style={{ borderTop: '1px solid var(--border)', padding: 12 }}>
            <div className="row">
              <b style={{ fontSize: 14 }}>{info?.name ?? sel}</b>
              {selInstalled && <span className="badge ok">installed {selInstalled.version}</span>}
              <span className="spacer" />
              {info?.homepage && <a onClick={() => void invoke('shell:openExternal', info.homepage)} title="Homepage"><ExternalLink size={13} /></a>}
            </div>
            {info ? (
              <>
                <div className="dim" style={{ margin: '6px 0' }}>{info.summary}</div>
                <div className="faint" style={{ fontSize: 12 }}>
                  Latest {info.version}{info.license ? ` · ${String(info.license).slice(0, 40)}` : ''}{info.requiresPython ? ` · Python ${info.requiresPython}` : ''}
                </div>
                <div className="row" style={{ margin: '10px 0', flexWrap: 'wrap' }}>
                  <select className="input" title="Version" value={version} onChange={(e) => setVersion(e.target.value)} style={{ width: 120 }}>
                    {info.versions.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                  <button className="btn primary small" disabled={busy} onClick={() => void act('install', [`${info.name}==${version}`])}>{selInstalled ? 'Install version' : 'Install'}</button>
                  {selInstalled && selInstalled.version !== info.version && <button className="btn small" disabled={busy} onClick={() => void act('upgrade', [info.name])}>Upgrade</button>}
                  {selInstalled && <button className="btn small danger" disabled={busy} onClick={() => void act('uninstall', [info.name])}>Uninstall</button>}
                  <input className="input" style={{ height: 26, width: 150 }} placeholder="Options: --pre --no-deps" title="Extra pip install options" value={pipOpts} onChange={(e) => setPipOpts(e.target.value)} />
                </div>
                {info.description && <Markdown text={info.description.slice(0, 6000)} className="faint" />}
              </>
            ) : (
              <div className="faint" style={{ marginTop: 8 }}>Loading PyPI details…</div>
            )}
          </div>
        )}
        {showLog && (
          <div style={{ borderTop: '1px solid var(--border)', flexShrink: 0 }}>
            <div className="row" style={{ padding: '3px 10px', fontSize: 12 }}>
              <span className="faint">pip output</span>
              <span className="spacer" />
              <button className="icon-btn sm" onClick={() => setShowLog(false)}>×</button>
            </div>
            <pre className="output" style={{ maxHeight: 150, overflow: 'auto', margin: 0 }}>{log}</pre>
          </div>
        )}
      </div>
    </>
  )
}
