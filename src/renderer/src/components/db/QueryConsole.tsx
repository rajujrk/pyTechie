import { ChevronDown, Copy, Download, Play, PlaySquare, RotateCcw, Square, SquareCheck, Table2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { quoteIdent, splitStatements, statementAt, type RowFormat } from '../../../../shared/db'
import { invoke } from '../../api'
import { monaco } from '../../monaco/setup'
import * as db from '../../services/db'
import { errorText, getState, notify, setState, type Tab } from '../../store'
import { showMenu, Splitter } from '../common'
import { ResultGrid } from './ResultGrid'

interface ConsoleData { dsId: string; schema?: string; text?: string; ddl?: string; consoleId?: string }

/** Splits console text the way each family expects: SQL on `;`, Redis per line, Mongo per `db.` call. */
function statementsOf(family: string, text: string): string[] {
  if (family === 'redis') return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  const parts = splitStatements(text).map((s) => s.text)
  return family === 'mongo' ? parts.flatMap((p) => p.split(/\n(?=\s*(?:db\.|use\s|show\s))/).map((x) => x.trim()).filter(Boolean)) : parts
}

export function QueryConsole({ tab }: { tab: Tab }): JSX.Element {
  const d = tab.data as unknown as ConsoleData
  const ds = db.useDb((s) => s.sources.find((x) => x.id === d.dsId))
  const sources = db.useDb((s) => s.sources)
  const conn = db.useDb((s) => s.conn[d.dsId])
  const schemas = db.useDb((s) => s.schemas[d.dsId])
  const output = db.useDb((s) => s.output)
  const [results, setResults] = useState<db.DbResult[]>([])
  const [active, setActive] = useState<'output' | number>('output')
  const [running, setRunning] = useState(false)
  const [editorH, setEditorH] = useState(260)
  const host = useRef<HTMLDivElement>(null)
  const edRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const runRef = useRef<(mode: 'caret' | 'all' | 'explain' | 'analyze') => void>(() => undefined)
  const family = db.familyOf(ds)
  const saveId = d.consoleId ?? d.dsId

  useEffect(() => {
    db.registerSqlCompletion()
    const settings = getState().settings
    const model = monaco.editor.createModel('', 'sql', monaco.Uri.parse(`dbconsole://pytechie/${tab.id}.sql`))
    db.consoleModels.set(model.uri.toString(), { dsId: d.dsId, schema: d.schema })
    const ed = monaco.editor.create(host.current!, {
      model, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, fixedOverflowWidgets: true, readOnly: d.ddl !== undefined,
      fontFamily: settings?.editorFontFamily, fontSize: settings?.editorFontSize, padding: { top: 6 }, renderLineHighlight: 'all', lineNumbersMinChars: 3, suggest: { showStatusBar: true }
    })
    edRef.current = ed
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = (): void => void invoke('db:consoleSave', saveId, model.getValue()).catch(() => undefined)
    if (d.ddl !== undefined) model.setValue(d.ddl)
    else
      void invoke<string>('db:consoleLoad', saveId).then((t) => {
        if (model.isDisposed()) return
        model.setValue(d.text ? `${t ? `${t.trimEnd()}\n\n` : ''}${d.text}` : t || (family === 'mongo' ? 'db.getCollectionNames()\n' : family === 'redis' ? 'INFO server\n' : 'SELECT 1;\n'))
        ed.setPosition(model.getPositionAt(model.getValueLength()))
      })
    const sub = model.onDidChangeContent(() => {
      if (d.ddl !== undefined) return
      clearTimeout(timer)
      timer = setTimeout(save, 600)
    })
    ed.addAction({ id: 'pytechie.db.execute', label: 'Execute', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], contextMenuGroupId: 'navigation', contextMenuOrder: 0, run: () => runRef.current('caret') })
    ed.addAction({ id: 'pytechie.db.executeAll', label: 'Execute Script', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter], contextMenuGroupId: 'navigation', contextMenuOrder: 1, run: () => runRef.current('all') })
    ed.addAction({ id: 'pytechie.db.explain', label: 'Explain Plan', contextMenuGroupId: 'navigation', contextMenuOrder: 2, run: () => runRef.current('explain') })
    if (d.ddl === undefined) setTimeout(() => ed.focus(), 50)
    return () => {
      if (timer) {
        clearTimeout(timer)
        save()
      }
      sub.dispose()
      db.consoleModels.delete(model.uri.toString())
      ed.dispose()
      model.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const m = edRef.current?.getModel()
    if (m) db.consoleModels.set(m.uri.toString(), { dsId: d.dsId, schema: d.schema })
    if (d.ddl === undefined && !schemas) void db.loadSchemas(d.dsId)
  }, [d.dsId, d.schema, schemas, d.ddl])

  const setData = (patch: Partial<ConsoleData>): void => setState((s) => ({ tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, data: { ...t.data, ...patch } } : t)) }))

  const run = async (mode: 'caret' | 'all' | 'explain' | 'analyze'): Promise<void> => {
    const ed = edRef.current
    const model = ed?.getModel()
    if (!ed || !model || running) return
    const sel = ed.getSelection()
    const selText = sel && !sel.isEmpty() ? model.getValueInRange(sel) : ''
    let statements: string[]
    if (selText.trim()) statements = statementsOf(family, selText)
    else if (mode === 'all') statements = statementsOf(family, model.getValue())
    else if (family === 'redis') statements = [model.getLineContent(ed.getPosition()!.lineNumber).trim()].filter(Boolean)
    else {
      const st = statementAt(model.getValue(), model.getOffsetAt(ed.getPosition()!))
      if (!st) return
      statements = statementsOf(family, st.text).slice(0, 1)
      const deco = ed.createDecorationsCollection([{ range: monaco.Range.fromPositions(model.getPositionAt(st.start), model.getPositionAt(st.end)), options: { className: 'db-running-stmt' } }])
      setTimeout(() => deco.clear(), 900)
    }
    if (!statements.length) return
    setRunning(true)
    try {
      if (mode === 'explain' || mode === 'analyze') {
        if (!(await db.connect(d.dsId))) return
        const r = await invoke<db.DbResult>('db:explain', d.dsId, { sql: statements[0], analyze: mode === 'analyze' })
        db.log(ds?.name ?? '', 'ok', `Plan for ${statements[0].slice(0, 60)}`, r.statement)
        setResults([r])
        setActive(0)
      } else {
        const r = await db.execute(d.dsId, statements)
        setResults(r.results)
        const err = r.results.findIndex((x) => x.error)
        const grid = r.results.findIndex((x) => !x.error && x.columns.length)
        setActive(err >= 0 ? 'output' : grid >= 0 ? grid : 'output')
      }
    } catch (e) {
      db.log(ds?.name ?? '', 'error', errorText(e))
      setActive('output')
    } finally {
      setRunning(false)
    }
  }
  runRef.current = (m) => void run(m)

  const switchSchema = async (schema: string): Promise<void> => {
    setData({ schema: schema || undefined })
    if (!schema) return
    const stmt =
      family === 'postgres' ? `SET search_path TO ${quoteIdent('postgres', schema)}` :
      family === 'mysql' ? `USE ${quoteIdent('mysql', schema)}` :
      family === 'duckdb' ? `USE ${quoteIdent('duckdb', schema)}` :
      family === 'mongo' ? `use ${schema}` :
      family === 'redis' ? `SELECT ${schema.replace('db', '')}` : ''
    if (stmt) await db.execute(d.dsId, [stmt]).catch(() => undefined)
  }

  const exportResult = async (r: db.DbResult, fmt: RowFormat): Promise<void> => {
    const ext = { csv: 'csv', tsv: 'tsv', json: 'json', markdown: 'md', sql: 'sql' }[fmt]
    const dest = await invoke<string | null>('dialog:saveFile', `${getState().project?.root ?? '~'}/result.${ext}`)
    if (!dest || !r.statement) return
    try {
      // re-runs the statement in the worker and streams every row, not only the ones on screen
      await invoke('db:export', d.dsId, { sql: r.statement, format: fmt, path: dest })
      notify('success', 'Result exported', dest)
    } catch (e) {
      notify('error', 'Export failed', errorText(e))
    }
  }

  const ddlMode = d.ddl !== undefined
  const shown = typeof active === 'number' ? results[active] : null
  const mine = output.filter((o) => o.ds === ds?.name)
  const manual = conn?.autocommit === false
  return (
    <div className="dbconsole">
      <div className="dbconsole-bar">
        {ddlMode ? (
          <>
            <span className="faint" style={{ fontSize: 12 }}>DDL · {ds?.name}{d.schema ? ` · ${d.schema}` : ''}</span>
            <span className="spacer" />
            <button className="btn small" onClick={() => void navigator.clipboard.writeText(d.ddl ?? '')}><Copy size={12} /> Copy</button>
            <button className="btn small" onClick={() => db.openConsole(d.dsId, d.schema, d.ddl)}>Open in Console</button>
          </>
        ) : (
          <>
            <button className="icon-btn sm ok" title="Execute (⌘↩)" disabled={running} onClick={() => void run('caret')}><Play size={14} /></button>
            <button className="icon-btn sm" title="Execute Script (⇧⌘↩)" disabled={running} onClick={() => void run('all')}><PlaySquare size={14} /></button>
            <button className="icon-btn sm" title="Explain Plan" disabled={running} onClick={(e) => showMenu(e, [{ label: 'Explain Plan', run: () => void run('explain') }, { label: 'Explain Analyze', run: () => void run('analyze') }])}>
              <Table2 size={14} /><ChevronDown size={10} />
            </button>
            <button className="icon-btn sm danger" title="Cancel Running Statement" disabled={!running} onClick={() => void invoke('db:cancel', d.dsId).catch((e) => notify('warning', 'Cancel', errorText(e)))}><Square size={12} /></button>
            <span className="sep-v" />
            <select className="input slim" title="Transaction mode" value={manual ? 'manual' : 'auto'} disabled={conn?.status !== 'connected'} onChange={(e) => void db.setTxMode(d.dsId, e.target.value as 'auto' | 'manual')}>
              <option value="auto">Tx: Auto</option>
              <option value="manual">Tx: Manual</option>
            </select>
            <button className="icon-btn sm" title="Commit" disabled={!manual} onClick={() => void db.setTxMode(d.dsId, 'commit')}><SquareCheck size={14} /></button>
            <button className="icon-btn sm" title="Rollback" disabled={!manual} onClick={() => void db.setTxMode(d.dsId, 'rollback')}><RotateCcw size={14} /></button>
            <span className="spacer" />
            <select className="input slim" title="Data source" value={d.dsId} onChange={(e) => setData({ dsId: e.target.value, schema: undefined })}>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <select className="input slim" title="Schema" value={d.schema ?? ''} onChange={(e) => void switchSchema(e.target.value)}>
              <option value="">{schemas ? 'default schema' : '…'}</option>
              {(schemas ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <span className={`db-status ${conn?.status ?? 'idle'}`} title={conn?.version ?? conn?.error ?? 'Not connected'} />
          </>
        )}
      </div>
      <div ref={host} style={{ height: ddlMode ? undefined : editorH, flex: ddlMode ? 1 : undefined, minHeight: 80 }} />
      {!ddlMode && (
        <>
          <Splitter dir="h" onDrag={(dy) => setEditorH((h) => Math.max(80, h + dy))} />
          <div className="dbconsole-results">
            <div className="subtabs dbconsole-tabs">
              <span className={`subtab${active === 'output' ? ' on' : ''}`} onClick={() => setActive('output')}>Output</span>
              {results.map((r, i) => (!r.error && r.columns.length ? <span key={i} className={`subtab${active === i ? ' on' : ''}`} onClick={() => setActive(i)} title={r.statement}>Result {i + 1}</span> : null))}
              <span className="spacer" />
              {running && <span className="faint" style={{ fontSize: 12 }}>Running…</span>}
            </div>
            {shown ? (
              <>
                <ResultGrid columns={shown.columns} rows={shown.rows} tableName="result" />
                <div className="dbconsole-foot">
                  <span>{shown.rowcount} row{shown.rowcount === 1 ? '' : 's'}{shown.truncated ? ` (limited to ${ds?.rowLimit ?? 500})` : ''} · {shown.ms} ms</span>
                  <span className="spacer" />
                  <button className="btn small" onClick={(e) => showMenu(e, (['csv', 'tsv', 'json', 'markdown', 'sql'] as RowFormat[]).map((f) => ({ label: `Export to ${f.toUpperCase()}…`, run: () => void exportResult(shown, f) })))}><Download size={12} /> Export</button>
                </div>
              </>
            ) : (
              <div className="dbconsole-output selectable">
                {!mine.length && <div className="faint" style={{ padding: 10 }}>Run the statement at the caret (or the selection) with ⌘↩, or the whole script with ⇧⌘↩.</div>}
                {mine.map((o) => (
                  <div key={o.id} className={`dbout ${o.kind}`}>
                    <span className="time">{new Date(o.time).toLocaleTimeString()}</span>
                    {o.sql && <span className="sql mono ellipsis" title={o.sql}>{o.sql.replace(/\s+/g, ' ')}</span>}
                    <span className="text">{o.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
