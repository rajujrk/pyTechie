import { ArrowDown, ArrowUp, ChartColumnBig, ChevronDown, Code2, Download, Eraser, FastForward, FileDiff, Play, Plus, RotateCcw, Save, Square, Trash2, Type, CircleDot } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { basename, invoke, uid } from '../api'
import { monaco } from '../monaco/setup'
import { bindCell, KernelClient, getKernel, unbindCell, refreshVariables } from '../services/kernel'
import { parseNotebook, serializeNotebook, type NbCell, type NbOutput } from '../../../shared/notebook'
import { diffCells, diffLines, toMarkdown, toPython, type CellChange } from '../../../shared/nbtools'
import { renderMarkdown, sanitize } from '../plugins/host'
import { addEditorCommand, openFile } from '../services/editor'
import { create } from 'zustand'
import { errorText, getState, notify, setState, showTool, useStore } from '../store'
import { Markdown, MimeView, showMenu } from './common'

type Output = NbOutput

interface Cell extends NbCell {
  running?: boolean
  queued?: boolean
  editing?: boolean
  input?: { prompt: string; resolve: (v: string) => void }
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')

function CellEditor({ nbPath, cell, language, kernel, onChange, onRun, autoFocus }: { nbPath: string; cell: Cell; language: string; kernel: KernelClient; onChange: (s: string) => void; onRun: (mode: 'next' | 'stay' | 'insert') => void; autoFocus?: boolean }): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const runRef = useRef(onRun)
  runRef.current = onRun
  const settings = useStore((s) => s.settings)!
  useEffect(() => {
    // scoped by notebook: copied notebooks keep identical cell ids and must not share editors
    const uri = monaco.Uri.from({ scheme: 'cell', path: `/${encodeURIComponent(nbPath)}/${cell.id}` })
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(cell.source, language, uri)
    bindCell(uri.toString(), kernel)
    const lh = Math.round(settings.editorFontSize * settings.editorLineHeight)
    const ed = monaco.editor.create(host.current!, {
      model,
      minimap: { enabled: false },
      lineNumbers: 'off',
      glyphMargin: false,
      folding: false,
      scrollBeyondLastLine: false,
      overviewRulerLanes: 0,
      renderLineHighlight: 'none',
      scrollbar: { vertical: 'hidden', alwaysConsumeMouseWheel: false, horizontalScrollbarSize: 6 },
      fontFamily: settings.editorFontFamily,
      fontSize: settings.editorFontSize,
      lineHeight: lh,
      padding: { top: 8, bottom: 8 },
      wordWrap: language === 'markdown' ? 'on' : 'off',
      fixedOverflowWidgets: true,
      automaticLayout: true,
      contextmenu: true
    })
    const resize = (): void => {
      const h = Math.max(ed.getContentHeight(), lh + 16)
      host.current!.style.height = `${h}px`
      ed.layout()
    }
    const subs = [
      ed.onDidContentSizeChange(resize),
      model.onDidChangeContent(() => onChange(model.getValue()))
    ]
    addEditorCommand(ed, monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => runRef.current('next'))
    addEditorCommand(ed, monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current('stay'))
    addEditorCommand(ed, monaco.KeyMod.Alt | monaco.KeyCode.Enter, () => runRef.current('insert'))
    resize()
    if (autoFocus) ed.focus()
    return () => {
      subs.forEach((s) => s.dispose())
      unbindCell(uri.toString())
      ed.dispose()
      model.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cell.id, language])
  return <div ref={host} />
}

function OutputArea({ outputs }: { outputs: Output[] }): JSX.Element | null {
  if (!outputs.length) return null
  return (
    <div className="outputs">
      {outputs.map((o, i) =>
        o.output_type === 'stream' ? (
          <pre key={i} className={`selectable ${o.name === 'stderr' ? 'err' : ''}`} style={{ margin: 0, font: '12.5px/1.5 var(--mono)', whiteSpace: 'pre-wrap' }}>
            {stripAnsi(o.text)}
          </pre>
        ) : o.output_type === 'error' ? (
          <pre key={i} className="selectable traceback" style={{ margin: 0, font: '12.5px/1.5 var(--mono)', whiteSpace: 'pre-wrap' }}>
            {stripAnsi(o.traceback.join('')) || `${o.ename}: ${o.evalue}`}
          </pre>
        ) : (
          <div key={i} style={{ margin: '4px 0' }}>
            <MimeView data={o.data} />
          </div>
        )
      )}
    </div>
  )
}

export interface NbOutlineItem { level: number; title: string; index: number; kind: 'heading' | 'code' }
/** Outline of every open notebook (markdown headings and code cells), shown by the Structure window. */
export const useNbOutline = create<Record<string, NbOutlineItem[]>>(() => ({}))
export const revealCell = (path: string, index: number): void => void window.dispatchEvent(new CustomEvent('pytechie:nbReveal', { detail: { path, index } }))

export function Notebook({ path }: { path: string }): JSX.Element {
  const [cells, setCells] = useState<Cell[]>([])
  const [meta, setMeta] = useState<Record<string, unknown>>({})
  const [loadError, setLoadError] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const nbBody = useRef<HTMLDivElement>(null)
  /** Writes `<name>.py|.md|.html` next to the notebook from the cells as they are now (outputs included). */
  const exportAs = async (ext: 'py' | 'md' | 'html'): Promise<void> => {
    const target = path.replace(/\.ipynb$/, `.${ext}`)
    if (await invoke<boolean>('fs:exists', target)) {
      const { askForm } = await import('./dialogs/Ask')
      if (!(await askForm({ title: `Replace ${basename(target)}?`, message: 'A file with this name already exists next to the notebook.', okLabel: 'Replace' }))) return
    }
    const nbCells = cells.map((c) => ({ id: c.id, type: c.type, source: c.source, outputs: c.outputs, count: c.count })) as NbCell[]
    const text = ext === 'py' ? toPython(nbCells) : ext === 'md' ? toMarkdown(nbCells) : notebookHtml(basename(path).replace(/\.ipynb$/, ''), nbCells)
    await invoke('fs:writeFile', target, text)
    notify('success', `Exported ${basename(target)}`, undefined, [{ label: 'Open', run: () => void openFile(target, ext === 'html' ? { asText: true } : {}) }])
  }
  /** Run this notebook on a Jupyter server (null: back to the local kernel); outputs stay, the kernel state does not. */
  const switchKernel = async (remote: KernelClient['remote']): Promise<void> => {
    await kernel.stop().catch(() => undefined)
    kernel.remote = remote
    try {
      await kernel.ensure()
      notify('success', remote ? `Connected to the Jupyter server at ${remote.url.replace(/\?.*$/, '')}` : 'Using the local kernel')
    } catch (e) {
      notify('error', remote ? 'Could not connect to the Jupyter server' : 'Could not start the local kernel', errorText(e))
      if (remote) kernel.remote = null
    }
  }
  const connectServer = async (): Promise<void> => {
    const { askForm } = await import('./dialogs/Ask')
    const r = await askForm({
      title: 'Connect to Jupyter Server',
      message: 'A running Jupyter server (jupyter server / lab / notebook). A token in the URL is used too; tokens are kept in the macOS Keychain store per server.',
      fields: [
        { key: 'url', label: 'Server URL', value: localStorage.getItem('pytechie.jupyterUrl') ?? 'http://127.0.0.1:8888', placeholder: 'http://127.0.0.1:8888/?token=…' },
        { key: 'token', label: 'Token (leave empty to reuse the saved one)', type: 'password', value: '' }
      ],
      okLabel: 'Connect'
    })
    if (!r) return
    const url = String(r.url).trim()
    if (!/^https?:\/\//.test(url)) return void notify('warning', 'Enter an http:// or https:// URL')
    localStorage.setItem('pytechie.jupyterUrl', url.replace(/[?&]token=[^&]*/, ''))
    await switchKernel({ url, token: String(r.token ?? '').trim() })
  }
  useEffect(() => {
    const outline: NbOutlineItem[] = []
    cells.forEach((c, index) => {
      if (c.type === 'markdown') {
        for (const m of c.source.matchAll(/^(#{1,6})\s+(.+)$/gm)) outline.push({ level: m[1].length, title: m[2].trim(), index, kind: 'heading' })
      } else {
        const first = c.source.split('\n').find((l) => l.trim()) ?? ''
        outline.push({ level: 7, title: `${c.count != null ? `[${c.count}] ` : ''}${first.slice(0, 60) || '(empty cell)'}`, index, kind: 'code' })
      }
    })
    useNbOutline.setState({ [path]: outline })
  }, [cells, path])
  useEffect(() => () => useNbOutline.setState((s) => { const n = { ...s }; delete n[path]; return n }, true), [path])
  useEffect(() => {
    const h = (e: Event): void => {
      const d = (e as CustomEvent<{ path: string; index: number }>).detail
      if (d.path !== path) return
      const id = cells[d.index]?.id
      if (id) setSel(id)
      nbBody.current?.querySelectorAll('.cell')[d.index]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    window.addEventListener('pytechie:nbReveal', h)
    return () => window.removeEventListener('pytechie:nbReveal', h)
  }, [cells, path])
  const [focusId, setFocusId] = useState<string | null>(null)
  const [, force] = useState(0)
  const cellsRef = useRef(cells)
  cellsRef.current = cells
  const kernel = useRef<KernelClient>(getKernel(`nb:${path}`) ?? new KernelClient(`nb:${path}`, basename(path))).current
  const interpreter = useStore((s) => s.interpreter)

  useEffect(() => kernel.subscribe(() => force((n) => n + 1)), [kernel])

  useEffect(() => {
    void invoke<string>('fs:readFile', path)
      .then((t) => {
        const nb = parseNotebook(t)
        setCells(nb.cells as Cell[])
        setMeta(nb.meta)
        setSel(nb.cells[0]?.id ?? null)
      })
      .catch((e) => setLoadError(errorText(e)))
  }, [path])

  const markDirty = useCallback((): void => setState((s) => ({ dirty: { ...s.dirty, [path]: true } })), [path])
  const update = useCallback((id: string, patch: Partial<Cell> | ((c: Cell) => Partial<Cell>)): void => {
    setCells((cs) => cs.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)))
  }, [])

  const save = useCallback(async (): Promise<void> => {
    if (loadError) return // never overwrite a notebook we could not read (e.g. merge conflict) with an empty one
    await invoke('fs:writeFile', path, serializeNotebook(cellsRef.current, meta))
    setState((s) => ({ dirty: { ...s.dirty, [path]: false } }))
  }, [path, meta, loadError])

  useEffect(() => {
    const onSave = (e: Event): void => {
      if ((e as CustomEvent).detail === path) void save()
    }
    const onSaveAll = (e: Event): void => {
      // saveAll() waits on this promise (e.g. before the window closes)
      if (getState().dirty[path]) ((e as CustomEvent).detail as Array<Promise<unknown>> | undefined)?.push(save())
    }
    window.addEventListener('pytechie:saveNotebook', onSave)
    window.addEventListener('pytechie:saveAll', onSaveAll)
    return () => {
      window.removeEventListener('pytechie:saveNotebook', onSave)
      window.removeEventListener('pytechie:saveAll', onSaveAll)
    }
  }, [path, save])

  const runCell = useCallback(
    async (id: string): Promise<'ok' | 'error'> => {
      const cell = cellsRef.current.find((c) => c.id === id)
      if (!cell) return 'ok'
      if (cell.type === 'markdown') {
        update(id, { editing: false })
        return 'ok'
      }
      if (cell.type !== 'code' || !cell.source.trim()) return 'ok'
      if (!getState().interpreter) {
        notify('warning', 'No interpreter', 'Select a Python interpreter to run notebook cells.')
        return 'error'
      }
      update(id, { queued: true, outputs: [] })
      markDirty()
      const push = (o: Output): void =>
        update(id, (c) => {
          const outs = c.outputs.slice()
          const last = outs[outs.length - 1]
          if (o.output_type === 'stream' && last?.output_type === 'stream' && last.name === o.name) outs[outs.length - 1] = { ...last, text: last.text + o.text }
          else outs.push(o)
          return { outputs: outs }
        })
      const status = await kernel
        .execute(cell.source, {
          onStream: (name, text) => {
            update(id, { running: true, queued: false })
            push({ output_type: 'stream', name, text })
          },
          onDisplay: (data) => push({ output_type: 'display_data', data, metadata: {} }),
          onResult: (data, count) => push({ output_type: 'execute_result', data, execution_count: count, metadata: {} }),
          onError: (ename, evalue, traceback) => push({ output_type: 'error', ename, evalue, traceback }),
          onInput: (prompt) => new Promise<string>((resolve) => update(id, { input: { prompt, resolve } }))
        })
        .catch((e) => {
          push({ output_type: 'error', ename: 'Error', evalue: errorText(e), traceback: [errorText(e)] })
          return 'error' as const
        })
      update(id, { running: false, queued: false, input: undefined, count: kernel.lastCount || null })
      return status
    },
    [kernel, update, markDirty]
  )

  const addCell = (after: string | null, type: Cell['type'] = 'code'): string => {
    const c: Cell = { id: uid(), type, source: '', outputs: [], count: null, editing: type === 'markdown' }
    setCells((cs) => {
      const i = after ? cs.findIndex((x) => x.id === after) : cs.length - 1
      return [...cs.slice(0, i + 1), c, ...cs.slice(i + 1)]
    })
    setSel(c.id)
    setFocusId(c.id)
    markDirty()
    return c.id
  }

  const onRun = (id: string, mode: 'next' | 'stay' | 'insert'): void => {
    void runCell(id)
    if (mode === 'stay') return
    const cs = cellsRef.current
    const i = cs.findIndex((c) => c.id === id)
    if (mode === 'insert' || i === cs.length - 1) addCell(id)
    else {
      setSel(cs[i + 1].id)
      setFocusId(cs[i + 1].id)
    }
  }

  const runAll = async (from = 0): Promise<void> => {
    for (const c of cellsRef.current.slice(from)) {
      if (c.type !== 'code') continue
      if ((await runCell(c.id)) === 'error') break
    }
  }

  const move = (id: string, dir: -1 | 1): void => {
    setCells((cs) => {
      const i = cs.findIndex((c) => c.id === id)
      const j = i + dir
      if (j < 0 || j >= cs.length) return cs
      const out = cs.slice()
      ;[out[i], out[j]] = [out[j], out[i]]
      return out
    })
    markDirty()
  }

  const status = kernel.status
  if (loadError)
    return (
      <div className="col grow" style={{ gap: 0, height: '100%' }}>
        <div className="banner">This notebook could not be opened. The file was left unchanged.</div>
        <div className="empty">
          <div className="mono selectable" style={{ maxWidth: 560, whiteSpace: 'pre-wrap', fontSize: 12 }}>{loadError}</div>
          <div>The file is not valid notebook JSON (for example after a merge conflict).</div>
          <button className="btn" onClick={() => void openFile(path, { asText: true })}>Open as Text</button>
        </div>
      </div>
    )
  return (
    <div className="col grow" style={{ gap: 0, height: '100%' }}>
      <div className="nb-toolbar">
        <button className="icon-btn" title="Run cell (⇧↩)" onClick={() => sel && onRun(sel, 'next')}><Play size={15} /></button>
        <button className="icon-btn" title="Run all" onClick={() => void runAll()}><FastForward size={15} /></button>
        <button className="icon-btn" title="Interrupt kernel" disabled={status !== 'busy'} onClick={() => void kernel.interrupt()}><Square size={13} /></button>
        <button className="icon-btn" title="Restart kernel" onClick={() => void kernel.restart().then(() => notify('info', 'Kernel restarted'))}><RotateCcw size={15} /></button>
        <button className="icon-btn" title="Restart kernel and run all" onClick={() => void kernel.restart().then(() => runAll())}><RotateCcw size={15} style={{ color: 'var(--accent)' }} /></button>
        <span className="sep" style={{ width: 1, height: 18, background: 'var(--border)', margin: '0 4px' }} />
        <button className="icon-btn" title="Add code cell" onClick={() => addCell(sel)}><Code2 size={15} /></button>
        <button className="icon-btn" title="Add markdown cell" onClick={() => addCell(sel, 'markdown')}><Type size={15} /></button>
        <button className="icon-btn" title="Clear all outputs" onClick={() => (setCells((cs) => cs.map((c) => ({ ...c, outputs: [], count: null }))), markDirty())}><Eraser size={15} /></button>
        <button className="icon-btn" title="Variables" onClick={() => (setState({ variablesSource: kernel.id }), void refreshVariables(kernel), showTool('sciview'))}><ChartColumnBig size={15} /></button>
        <button className="icon-btn" title="Save (⌘S)" onClick={() => void save()}><Save size={15} /></button>
        <button className="icon-btn" title="Export…" onClick={(e) => showMenu(e, [
          { label: 'Export as Python Script (.py)', run: () => void exportAs('py') },
          { label: 'Export as Markdown (.md)', run: () => void exportAs('md') },
          { label: 'Export as HTML (.html)', run: () => void exportAs('html') }
        ])}><Download size={15} /></button>
        <span className="spacer" />
        <span className="row faint nb-kernel" style={{ fontSize: 12, gap: 6, cursor: 'pointer' }} title="Choose the kernel: local interpreter or a Jupyter server" onClick={(e) => showMenu(e, [
          { label: `Local kernel (${interpreter?.label ?? 'no interpreter'})`, run: () => void switchKernel(null) },
          { label: 'Connect to Jupyter Server…', run: () => void connectServer() },
          ...(kernel.remote ? [{ label: `Disconnect from ${kernel.remote.url}`, run: () => void switchKernel(null) }] : [])
        ])}>
          <CircleDot size={11} style={{ color: status === 'busy' ? 'var(--warn)' : status === 'idle' ? 'var(--ok)' : 'var(--text-faint)' }} />
          {status === 'stopped' ? 'Kernel not started' : status === 'starting' ? 'Starting…' : status === 'busy' ? 'Busy' : 'Idle'}
          {' · '}
          {kernel.remote ? `Jupyter: ${kernel.remote.url.replace(/\?.*$/, '')}` : interpreter ? `${interpreter.label}` : 'No interpreter'}
          <ChevronDown size={11} />
        </span>
      </div>
      <div className="panel-body nb" ref={nbBody}>
        {cells.map((c, i) => (
          <div key={c.id}>
            <div className={`cell${sel === c.id ? ' sel' : ''}${c.running || c.queued ? ' busy' : ''}`} onMouseDown={() => setSel(c.id)}>
              <div className="gutter">
                {c.type === 'code' && (
                  <>
                    <button className="icon-btn sm run-cell" title="Run cell" onClick={() => onRun(c.id, 'stay')}><Play size={13} /></button>
                    <div>[{c.running || c.queued ? '*' : (c.count ?? ' ')}]</div>
                  </>
                )}
              </div>
              <div className="box">
                <div className="cell-actions">
                  <span className="faint" style={{ fontSize: 11, padding: '0 4px' }}>{c.type === 'code' ? 'Python' : 'Markdown'}</span>
                  <button className="icon-btn sm" title="Toggle cell type" onClick={() => (update(c.id, { type: c.type === 'code' ? 'markdown' : 'code', editing: true, outputs: [] }), markDirty())}>{c.type === 'code' ? <Type size={12} /> : <Code2 size={12} />}</button>
                  <button className="icon-btn sm" title="Move up" onClick={() => move(c.id, -1)} disabled={i === 0}><ArrowUp size={12} /></button>
                  <button className="icon-btn sm" title="Move down" onClick={() => move(c.id, 1)} disabled={i === cells.length - 1}><ArrowDown size={12} /></button>
                  <button className="icon-btn sm" title="Delete cell" onClick={() => (setCells((cs) => (cs.length > 1 ? cs.filter((x) => x.id !== c.id) : cs)), markDirty())}><Trash2 size={12} /></button>
                </div>
                {c.type === 'markdown' && !c.editing ? (
                  <div onDoubleClick={() => update(c.id, { editing: true })}>
                    {c.source.trim() ? <Markdown text={c.source} /> : <div className="md-render faint">Double-click to edit markdown</div>}
                  </div>
                ) : (
                  <CellEditor
                    nbPath={path}
                    cell={c}
                    language={c.type === 'code' ? 'python' : 'markdown'}
                    kernel={kernel}
                    autoFocus={focusId === c.id}
                    onChange={(src) => {
                      update(c.id, { source: src })
                      markDirty()
                    }}
                    onRun={(mode) => onRun(c.id, mode)}
                  />
                )}
                {c.type === 'code' && <OutputArea outputs={c.outputs} />}
                {c.input && (
                  <div className="output-input">
                    <span className="mono faint">{c.input.prompt || 'input:'}</span>
                    <input
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const v = e.currentTarget.value
                          c.input!.resolve(v)
                          update(c.id, (cc) => ({ input: undefined, outputs: [...cc.outputs, { output_type: 'stream', name: 'stdout', text: `${cc.input?.prompt ?? ''}${v}\n` }] }))
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="add-cell">
              <button className="btn small" onClick={() => addCell(c.id)}><Plus size={12} /> Code</button>
              <button className="btn small" onClick={() => addCell(c.id, 'markdown')}><Plus size={12} /> Markdown</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// also quotes: the same escaping is used inside attribute values
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** A standalone HTML page: rendered Markdown, code, and outputs (HTML sanitized, images inlined). */
function notebookHtml(title: string, cells: NbCell[]): string {
  const out = (o: NbOutput): string => {
    const any = o as Record<string, unknown>
    if (o.output_type === 'stream') return `<pre class="out">${esc(String(any.text ?? ''))}</pre>`
    if (o.output_type === 'error') return `<pre class="out err">${esc(`${String(any.ename)}: ${String(any.evalue)}`)}</pre>`
    const data = (any.data ?? {}) as Record<string, string>
    if (data['image/png']) {
      // notebook outputs are untrusted: only well-formed base64 may go into the attribute
      const b64 = String(data['image/png']).replace(/\s+/g, '')
      return /^[A-Za-z0-9+/]+={0,2}$/.test(b64) ? `<img alt="" src="data:image/png;base64,${b64}">` : ''
    }
    if (data['text/html']) return `<div class="html">${sanitize(data['text/html'])}</div>`
    return data['text/plain'] ? `<pre class="out">${esc(data['text/plain'])}</pre>` : ''
  }
  const body = cells
    .map((c) => (c.type === 'markdown' ? `<section class="md">${renderMarkdown(c.source)}</section>` : c.type === 'code' ? `<section class="code"><pre><code>${esc(c.source)}</code></pre>${c.outputs.map(out).join('')}</section>` : `<pre>${esc(c.source)}</pre>`))
    .join('\n')
  return `<!doctype html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.55 -apple-system,system-ui,sans-serif;max-width:920px;margin:32px auto;padding:0 16px;color:#1d2330;background:#fff}pre{background:#f4f6f8;padding:10px 12px;border-radius:6px;overflow:auto;font:13px/1.45 ui-monospace,Menlo,monospace}.out{background:#fff;border-left:3px solid #d0d7de}.err{color:#b42318}section{margin:14px 0}table{border-collapse:collapse}td,th{border:1px solid #d0d7de;padding:3px 8px}img{max-width:100%}</style>
</head><body>\n${body}\n</body></html>\n`
}

/** Cell-by-cell comparison of two versions of a notebook (sources, plus a note when outputs changed). */
export function NotebookDiff({ original, modified, label, onShowJson }: { original: string; modified: string; label: string; onShowJson: () => void }): JSX.Element {
  const [hideSame, setHideSame] = useState(true)
  const [open, setOpen] = useState<Set<number>>(new Set())
  let changes: CellChange[]
  try {
    changes = diffCells(original.trim() ? parseNotebook(original).cells : [], parseNotebook(modified).cells)
  } catch (e) {
    return <div className="banner">This notebook could not be read for a cell diff: {errorText(e)} <button className="btn small" onClick={onShowJson}>Show JSON diff</button></div>
  }
  const count = (k: CellChange['kind']): number => changes.filter((c) => c.kind === k).length
  const lines = (c: CellChange): Array<{ op: ' ' | '+' | '-'; text: string }> =>
    c.kind === 'added' ? c.after.source.split('\n').map((text) => ({ op: '+' as const, text })) : c.kind === 'removed' ? c.before.source.split('\n').map((text) => ({ op: '-' as const, text })) : diffLines(c.before.source, c.after.source)
  return (
    <div className="col grow nbdiff" style={{ gap: 0, height: '100%' }}>
      <div className="diff-head">
        <FileDiff size={14} className="info" />
        <span className="faint">{label}</span>
        <span className="badge warn">{count('modified')} modified</span>
        <span className="badge ok">{count('added')} added</span>
        <span className="badge danger">{count('removed')} removed</span>
        <span className="spacer" />
        <label className="check" style={{ fontSize: 12 }}><input type="checkbox" checked={hideSame} onChange={(e) => setHideSame(e.target.checked)} /> Hide unchanged cells</label>
        <button className="btn small" onClick={onShowJson}>Show JSON</button>
      </div>
      <div className="panel-body">
        {changes.map((c, i) => {
          if (c.kind === 'same' && hideSame && !c.outputsChanged) return null
          const cell = c.kind === 'removed' ? c.before : c.after
          const expanded = c.kind !== 'same' || open.has(i)
          return (
            <div key={i} className={`nbdiff-cell nbdiff-${c.kind}`}>
              <div className="row nbdiff-head" onClick={() => c.kind === 'same' && setOpen((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n })}>
                <span className="badge">{cell.type}</span>
                <span className={`badge ${c.kind === 'added' ? 'ok' : c.kind === 'removed' ? 'danger' : c.kind === 'modified' ? 'warn' : ''}`}>{c.kind === 'same' ? 'unchanged' : c.kind}</span>
                {'outputsChanged' in c && c.outputsChanged && <span className="badge accent">outputs changed</span>}
                <span className="faint mono ellipsis grow">{expanded ? '' : cell.source.split('\n')[0]}</span>
              </div>
              {expanded && (
                <pre className="nbdiff-lines">
                  {lines(c).map((l, k) => <div key={k} className={`nbdiff-line op${l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'ctx'}`}>{`${l.op} ${l.text}`}</div>)}
                </pre>
              )}
            </div>
          )
        })}
        {!changes.some((c) => c.kind !== 'same' || c.outputsChanged) && <div className="empty">No cell changes.</div>}
      </div>
    </div>
  )
}
