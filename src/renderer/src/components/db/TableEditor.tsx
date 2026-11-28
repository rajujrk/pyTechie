import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, FileCode2, Plus, RefreshCw, RotateCcw, SquareCheck, SquareTerminal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { quoteIdent, type RowFormat } from '../../../../shared/db'
import { invoke } from '../../api'
import * as db from '../../services/db'
import { errorText, getState, notify, type Tab } from '../../store'
import { showMenu } from '../common'
import { ResultGrid } from './ResultGrid'

interface TableData extends db.DbResult { keys: string[]; total: number | null; editable: boolean; columnInfo: db.DbColumn[] }
interface Data { dsId: string; schema: string; table: string; kind: string }

export function TableEditor({ tab }: { tab: Tab }): JSX.Element {
  const d = tab.data as unknown as Data
  const ds = db.useDb((s) => s.sources.find((x) => x.id === d.dsId))
  const family = db.familyOf(ds)
  const [res, setRes] = useState<TableData | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(500)
  const [where, setWhere] = useState('')
  const [order, setOrder] = useState('')
  const [applied, setApplied] = useState({ where: '', order: '' })
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null)
  const [edits, setEdits] = useState<Map<number, Record<string, unknown>>>(new Map())
  const [added, setAdded] = useState<unknown[][]>([])
  const [deleted, setDeleted] = useState<Set<number>>(new Set())
  const isDoc = family === 'mongo'

  // SQLite tables without a primary key carry a hidden rowid column that serves as the key
  const cols = useMemo(() => (res ? res.columns.map((c, i) => ({ ...c, i })).filter((c) => c.name !== '__rowid__') : []), [res])
  const pending = edits.size + added.length + deleted.size

  const load = useCallback(async () => {
    if (!(await db.connect(d.dsId))) return
    setLoading(true)
    try {
      const r = await invoke<TableData>('db:tableData', d.dsId, { schema: d.schema, table: d.table, kind: d.kind, where: applied.where, order: applied.order, limit: size, offset: page * size })
      setRes(r)
      setError('')
      setEdits(new Map())
      setAdded([])
      setDeleted(new Set())
    } catch (e) {
      setError(errorText(e))
      db.log(ds?.name ?? '', 'error', `${d.table}: ${errorText(e)}`)
    } finally {
      setLoading(false)
    }
  }, [d.dsId, d.schema, d.table, d.kind, applied, page, size, ds?.name])

  useEffect(() => {
    void load()
  }, [load])

  const base = res?.rows.length ?? 0
  const rows = useMemo(() => {
    if (!res) return []
    const merged = res.rows.map((r, ri) => {
      const e = edits.get(ri)
      return cols.map((c) => (e && c.name in e ? e[c.name] : r[c.i]))
    })
    return [...merged, ...added]
  }, [res, edits, added, cols])

  const keyOf = (ri: number): Record<string, unknown> => Object.fromEntries((res?.keys ?? []).map((k) => [k, res!.rows[ri][res!.columns.findIndex((c) => c.name === k)]]))

  const onEdit = (r: number, c: number, value: unknown): void => {
    const name = cols[c].name
    if (r >= base) return setAdded((a) => a.map((row, i) => (i === r - base ? row.map((v, j) => (j === c ? value : v)) : row)))
    const original = res!.rows[r][cols[c].i]
    setEdits((m) => {
      const n = new Map(m)
      const cur = { ...(n.get(r) ?? {}) }
      // typing the original value back removes the pending change
      if (value === original || (original !== null && value === String(original))) delete cur[name]
      else cur[name] = value
      if (Object.keys(cur).length) n.set(r, cur)
      else n.delete(r)
      return n
    })
  }
  const onDeleteRows = (list: number[]): void => {
    const fresh = list.filter((r) => r >= base).map((r) => r - base)
    if (fresh.length) setAdded((a) => a.filter((_, i) => !fresh.includes(i)))
    setDeleted((s) => {
      const n = new Set(s)
      for (const r of list.filter((x) => x < base)) {
        if (n.has(r)) n.delete(r)
        else n.add(r)
      }
      return n
    })
  }

  const submit = async (): Promise<void> => {
    if (!res || !pending) return
    const list: Array<Record<string, unknown>> = []
    for (const [r, values] of edits) if (!deleted.has(r)) list.push({ op: 'update', key: keyOf(r), values })
    for (const row of added) list.push({ op: 'insert', values: Object.fromEntries(cols.map((c, j) => [c.name, row[j]]).filter(([, v]) => v !== undefined)) })
    for (const r of deleted) list.push({ op: 'delete', key: keyOf(r) })
    try {
      const r = await invoke<{ affected: number }>('db:applyEdits', d.dsId, { schema: d.schema, table: d.table, edits: list })
      db.log(ds?.name ?? '', 'ok', `${d.table}: ${list.length} change${list.length === 1 ? '' : 's'} submitted (${r.affected} row${r.affected === 1 ? '' : 's'} affected)`)
      notify('success', `${list.length} change${list.length === 1 ? '' : 's'} submitted`)
      await load()
    } catch (e) {
      db.log(ds?.name ?? '', 'error', `${d.table}: ${errorText(e)}`)
      notify('error', 'Submit failed — nothing was changed', errorText(e))
    }
  }

  const applySort = (s: { col: number; dir: 'asc' | 'desc' } | null): void => {
    setSort(s)
    const name = s ? cols[s.col].name : ''
    const o = !s ? '' : isDoc ? JSON.stringify({ [name]: s.dir === 'asc' ? 1 : -1 }) : `${quoteIdent(family, name)} ${s.dir.toUpperCase()}`
    setOrder(o)
    setPage(0)
    setApplied((a) => ({ ...a, order: o }))
  }

  const exportAll = async (fmt: RowFormat): Promise<void> => {
    const ext = { csv: 'csv', tsv: 'tsv', json: 'json', markdown: 'md', sql: 'sql' }[fmt]
    const dest = await invoke<string | null>('dialog:saveFile', `${getState().project?.root ?? '~'}/${d.table}.${ext}`)
    if (!dest) return
    const qual = `${d.schema && family !== 'firebird' ? `${quoteIdent(family, d.schema)}.` : ''}${quoteIdent(family, d.table)}`
    const sql = isDoc ? `db.${d.table}.find(${applied.where || '{}'})` : `SELECT * FROM ${qual}${applied.where ? ` WHERE ${applied.where}` : ''}${applied.order ? ` ORDER BY ${applied.order}` : ''}`
    try {
      await invoke('db:export', d.dsId, { sql, schema: d.schema, table: d.table, format: fmt, path: dest })
      notify('success', `${d.table} exported`, dest)
    } catch (e) {
      notify('error', 'Export failed', errorText(e))
    }
  }

  const total = res?.total
  const lastPage = total != null ? Math.max(0, Math.ceil(total / size) - 1) : null
  const editable = !!res?.editable
  const why = !res || editable ? '' : ds?.readOnly ? 'Read-only data source' : d.kind !== 'table' && d.kind !== 'collection' ? `Read-only ${d.kind}` : !res.keys.length ? 'Read-only: the table has no primary key' : 'Read-only for this database type'
  return (
    <div className="dbtable" onKeyDown={(e) => { if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); void submit() } }}>
      <div className="dbconsole-bar">
        <button className="icon-btn sm" title="Reload Page" onClick={() => void load()}><RefreshCw size={13} className={loading ? 'spin' : ''} /></button>
        <span className="sep-v" />
        <button className="icon-btn sm" title="First Page" disabled={page === 0} onClick={() => setPage(0)}><ChevronsLeft size={14} /></button>
        <button className="icon-btn sm" title="Previous Page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /></button>
        <span className="faint" style={{ fontSize: 12, minWidth: 110, textAlign: 'center' }}>{base ? `${page * size + 1}–${page * size + base}` : '0'} of {total ?? '?'}</span>
        <button className="icon-btn sm" title="Next Page" disabled={lastPage != null ? page >= lastPage : base < size} onClick={() => setPage(page + 1)}><ChevronRight size={14} /></button>
        <button className="icon-btn sm" title="Last Page" disabled={lastPage == null || page >= lastPage} onClick={() => lastPage != null && setPage(lastPage)}><ChevronsRight size={14} /></button>
        <select className="input slim" title="Page size" value={size} onChange={(e) => { setPage(0); setSize(Number(e.target.value)) }}>
          {[100, 500, 1000, 5000].map((n) => <option key={n} value={n}>{n} rows</option>)}
        </select>
        <span className="sep-v" />
        <button className="icon-btn sm" title="Add Row" disabled={!editable} onClick={() => setAdded((a) => [...a, cols.map(() => undefined)])}><Plus size={14} /></button>
        <button className={`btn small${pending ? ' primary' : ''}`} title="Submit (⌘↩)" disabled={!pending} onClick={() => void submit()}><SquareCheck size={12} /> Submit{pending ? ` (${pending})` : ''}</button>
        <button className="icon-btn sm" title="Revert Changes" disabled={!pending} onClick={() => { setEdits(new Map()); setAdded([]); setDeleted(new Set()) }}><RotateCcw size={13} /></button>
        <span className="spacer" />
        {why && <span className="faint" style={{ fontSize: 11.5 }}>{why}</span>}
        {family !== 'redis' && <button className="icon-btn sm" title="Export Data" onClick={(e) => showMenu(e, (['csv', 'tsv', 'json', 'markdown', 'sql'] as RowFormat[]).filter((f) => !isDoc || f === 'json' || f === 'csv').map((f) => ({ label: `Export to ${f.toUpperCase()}…`, run: () => void exportAll(f) })))}><Download size={13} /></button>}
        <button className="icon-btn sm" title="Show DDL" onClick={() => void db.openDdl(d.dsId, d.schema, d.table, d.kind)}><FileCode2 size={13} /></button>
        <button className="icon-btn sm" title="Open Query Console" onClick={() => db.openConsole(d.dsId, d.schema, isDoc ? `db.${d.table}.find({})` : family === 'redis' ? `TYPE ${d.table}` : `SELECT * FROM ${quoteIdent(family, d.table)};`)}><SquareTerminal size={13} /></button>
      </div>
      {family !== 'redis' && (
        <div className="dbtable-filter">
          <span className="kw">{isDoc ? 'filter' : 'WHERE'}</span>
          <input className="input mono" placeholder={isDoc ? '{ "field": "value" }' : "id > 10 AND name LIKE 'A%'"} value={where} onChange={(e) => setWhere(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { setPage(0); setApplied({ where, order }) } }} />
          <span className="kw">{isDoc ? 'sort' : 'ORDER BY'}</span>
          <input className="input mono" placeholder={isDoc ? '{ "field": 1 }' : 'name DESC'} value={order} onChange={(e) => setOrder(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { setPage(0); setSort(null); setApplied({ where, order }) } }} />
        </div>
      )}
      {error && <div className="banner danger" style={{ margin: 8 }}>{error}</div>}
      <div className="dbtable-grid">
        {res && (
          <ResultGrid
            columns={cols}
            rows={rows}
            tableName={d.table}
            editable={editable}
            rowState={(r) => (r >= base ? 'new' : deleted.has(r) ? 'deleted' : undefined)}
            cellEdited={(r, c) => r < base && !!edits.get(r) && cols[c].name in edits.get(r)!}
            onEdit={onEdit}
            onDeleteRows={onDeleteRows}
            sort={sort}
            onSort={applySort}
          />
        )}
      </div>
    </div>
  )
}
