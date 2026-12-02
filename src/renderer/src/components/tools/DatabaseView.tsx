import {
  Boxes, ChevronDown, ChevronRight, Columns3, Database, Eye, FileCode2, FolderTree, GitCompare, Key, KeyRound, Link2, ListTree, Plus, Power,
  RefreshCw, ScrollText, Search, Settings2, SquareFunction, SquareTerminal, Table2, Trash2
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { DB_KINDS, dataSourceUrl, dbKind, quoteIdent, type DataSource } from '../../../../shared/db'
import { basename, invoke } from '../../api'
import * as db from '../../services/db'
import { openVirtualTab } from '../../services/editor'
import { errorText, notify, useStore } from '../../store'
import { Empty, PanelHead, showMenu, type MenuItem } from '../common'
import { DbKindIcon, openDataSources, openKindPicker } from '../db/DataSourceDialog'
import { askText } from '../dialogs/Ask'

const GROUPS: Array<{ type: string; label: string }> = [
  { type: 'table', label: 'tables' }, { type: 'view', label: 'views' }, { type: 'matview', label: 'materialized views' },
  { type: 'collection', label: 'collections' }, { type: 'key', label: 'keys' }, { type: 'routine', label: 'routines' }
]

// tree state survives the tool window being hidden and shown again
const expanded = new Set<string>()
const closedGroups = new Set<string>()
let selection: string[] = []

const confirm = (message: string, detail: string, ok: string): Promise<boolean> => invoke<number>('dialog:confirm', message, detail, [ok, 'Cancel']).then((r) => r === 0)

/** Parses a connection URL into a data source draft (plain URLs → native type, driver URLs → SQLAlchemy). */
function fromUrl(url: string): { ds: DataSource; password?: string } {
  const scheme = (/^([a-z0-9+.-]+):\/\//i.exec(url)?.[1] ?? '').toLowerCase()
  if (scheme === 'sqlite' || scheme === 'duckdb') return { ds: db.newSource(scheme, { file: url.replace(/^\w+:\/\//, '') || ':memory:' }) }
  if (scheme.startsWith('mongodb')) return { ds: db.newSource('mongodb', { url }) }
  const map: Record<string, string> = { postgresql: 'postgresql', postgres: 'postgresql', mysql: 'mysql', mariadb: 'mariadb', mssql: 'mssql', sqlserver: 'mssql', redis: 'redis', rediss: 'redis', clickhouse: 'clickhouse', oracle: 'oracle', cockroachdb: 'cockroach', redshift: 'redshift', trino: 'trino', snowflake: 'snowflake' }
  const kind = map[scheme]
  if (!kind) return { ds: db.newSource('sqlalchemy', { url }) }
  const u = new URL(url.replace(/^[^:]+:/, 'http:'))
  return {
    ds: db.newSource(kind, { host: u.hostname || 'localhost', port: u.port ? Number(u.port) : dbKind(kind).port, user: decodeURIComponent(u.username) || undefined, database: decodeURIComponent(u.pathname.slice(1)) || dbKind(kind).database, sslMode: scheme === 'rediss' ? 'require' : undefined }),
    password: u.password ? decodeURIComponent(u.password) : undefined
  }
}

function qualified(ds: DataSource, schema: string, name: string): string {
  const f = db.familyOf(ds)
  return f === 'firebird' || !schema ? quoteIdent(f, name) : `${quoteIdent(f, schema)}.${quoteIdent(f, name)}`
}

async function scriptFor(ds: DataSource, schema: string, name: string, kind: 'select' | 'insert' | 'update' | 'delete'): Promise<string> {
  const f = db.familyOf(ds)
  const cols = await db.loadColumns(ds.id, schema, name)
  const q = (n: string): string => quoteIdent(f, n)
  const qual = qualified(ds, schema, name)
  const pk = cols.filter((c) => c.pk)
  const where = pk.length ? pk.map((c) => `${q(c.name)} = NULL /* ${c.type} */`).join('\n  AND ') : '1 = 0 /* no primary key: write a condition */'
  if (kind === 'select') return `SELECT ${cols.map((c) => q(c.name)).join(',\n       ') || '*'}\nFROM ${qual};`
  if (kind === 'insert') return `INSERT INTO ${qual} (${cols.map((c) => q(c.name)).join(', ')})\nVALUES (${cols.map((c) => `NULL /* ${c.name} ${c.type} */`).join(', ')});`
  if (kind === 'update') return `UPDATE ${qual}\nSET ${cols.filter((c) => !c.pk).map((c) => `${q(c.name)} = NULL`).join(',\n    ')}\nWHERE ${where};`
  return `DELETE FROM ${qual}\nWHERE ${where};`
}

export function DatabaseView(): JSX.Element {
  const st = db.useDb()
  const root = useStore((s) => s.project?.root)
  const [, rerender] = useState(0)
  const [filter, setFilter] = useState('')
  const [showFilter, setShowFilter] = useState(false)
  const refreshTree = (): void => rerender((n) => n + 1)

  useEffect(() => {
    void db.loadSources()
  }, [root])

  const sel = selection
  const select = (key: string, additive = false): void => {
    selection = additive ? (sel.includes(key) ? sel.filter((k) => k !== key) : [...sel, key]) : [key]
    refreshTree()
  }
  const parse = (key: string): { type: string; id: string; schema?: string; name?: string } => {
    const type = key.slice(0, key.indexOf(':'))
    const [id, schema, name] = key.slice(key.indexOf(':') + 1).split('|')
    return { type, id, schema, name }
  }
  const current = sel.length ? parse(sel[sel.length - 1]) : null
  const currentDs = current ? st.sources.find((s) => s.id === current.id) : undefined
  const objOf = (key: string): db.DbObject | undefined => {
    const p = parse(key)
    return p.type === 'obj' ? st.objects[db.objKey(p.id, p.schema!)]?.find((o) => o.name === p.name) : undefined
  }

  const toggle = async (key: string): Promise<void> => {
    const p = parse(key)
    if (p.type === 'grp' || p.type === 'sub') {
      // object groups start open; this remembers the ones the user closed
      if (p.type === 'grp') {
        if (closedGroups.has(key)) closedGroups.delete(key)
        else closedGroups.add(key)
      } else if (expanded.has(key)) expanded.delete(key)
      else expanded.add(key)
      return refreshTree()
    }
    if (expanded.has(key)) {
      expanded.delete(key)
      return refreshTree()
    }
    expanded.add(key)
    refreshTree()
    if (p.type === 'ds') {
      const schemas = await db.loadSchemas(p.id)
      // single-schema databases (SQLite, a MySQL database, …) open straight to their objects
      if (schemas.length === 1) {
        expanded.add(`sch:${p.id}|${schemas[0]}`)
        await db.loadObjects(p.id, schemas[0])
      }
    } else if (p.type === 'sch') await db.loadObjects(p.id, p.schema!)
    else if (p.type === 'obj') {
      await db.loadColumns(p.id, p.schema!, p.name!)
      if (objOf(key)?.type === 'table') await db.loadDetails(p.id, p.schema!, p.name!)
    }
    refreshTree()
  }
  const isOpen = (key: string): boolean => (key.startsWith('grp:') ? !closedGroups.has(key) : expanded.has(key))

  // ------------------------------------------------------------------ actions
  const addFile = async (kind?: string): Promise<void> => {
    const f = await invoke<string | null>('dialog:openFile', { title: 'Choose a SQLite or DuckDB database file', defaultPath: root, filters: [{ name: 'Databases', extensions: ['db', 'sqlite', 'sqlite3', 'duckdb', 'ddb'] }, { name: 'All files', extensions: ['*'] }] })
    if (!f) return
    const ds = await db.saveSource(db.newSource(kind ?? (/\.(duckdb|ddb)$/i.test(f) ? 'duckdb' : 'sqlite'), { name: basename(f), file: f }))
    await toggle(`ds:${ds.id}`)
  }
  const newFromKind = (kind: string): void => {
    if (dbKind(kind).embedded) void addFile(kind)
    else openDataSources(undefined, db.newSource(kind))
  }
  const addFromUrl = async (): Promise<void> => {
    const url = await askText('Data Source from URL', 'Connection URL', '', 'postgresql://user:pass@localhost:5432/app')
    if (!url) return
    try {
      const { ds, password } = fromUrl(url)
      openDataSources(undefined, ds, password)
    } catch (e) {
      notify('error', 'Unrecognized URL', errorText(e))
    }
  }
  const demo = async (family: 'sqlite' | 'duckdb'): Promise<void> => {
    notify('info', `Creating the demo ${family === 'duckdb' ? 'DuckDB' : 'SQLite'} database…`)
    try {
      const ds = await invoke<DataSource>('db:createDemo', family)
      await db.loadSources()
      await db.disconnect(ds.id) // a recreated demo file needs a fresh connection
      expanded.delete(`ds:${ds.id}`)
      await toggle(`ds:${ds.id}`)
    } catch (e) {
      notify('error', 'Demo database', errorText(e))
    }
  }
  const newMenu = (): MenuItem[] => [
    ...DB_KINDS.filter((k) => k.popular || k.embedded).map((k) => ({ label: k.name, icon: <DbKindIcon kind={k.kind} />, run: () => newFromKind(k.kind) })),
    { label: 'All Data Sources…', run: () => openKindPicker(newFromKind) },
    'sep',
    { label: 'Data Source from URL…', icon: <Link2 size={14} />, run: () => void addFromUrl() },
    { label: 'Data Source from Path…', run: () => void addFile() },
    'sep',
    { label: 'Query Console', icon: <SquareTerminal size={14} />, disabled: !currentDs, run: () => currentDs && db.openNewConsole(currentDs.id) },
    'sep',
    { label: 'Demo SQLite Database', run: () => void demo('sqlite') },
    { label: 'Demo DuckDB Database', run: () => void demo('duckdb') }
  ]

  const runStmt = async (ds: DataSource, sql: string, success: string): Promise<void> => {
    try {
      const r = await db.execute(ds.id, [sql], 0)
      const err = r.results.find((x) => x.error)
      if (err) notify('error', 'Statement failed', err.error)
      else notify('success', success)
    } catch (e) {
      notify('error', 'Statement failed', errorText(e))
    }
  }

  const exportTable = async (ds: DataSource, schema: string, name: string, fmt: 'csv' | 'json' | 'markdown' | 'sql'): Promise<void> => {
    const dest = await invoke<string | null>('dialog:saveFile', `${root ?? '~'}/${name}.${fmt === 'markdown' ? 'md' : fmt}`)
    if (!dest) return
    try {
      await db.connect(ds.id)
      await invoke('db:export', ds.id, { schema, table: name, format: fmt, path: dest, sql: db.familyOf(ds) === 'mongo' ? `db.${name}.find({})` : undefined })
      notify('success', `${name} exported`, dest)
    } catch (e) {
      notify('error', 'Export failed', errorText(e))
    }
  }
  const importCsv = async (ds: DataSource, schema: string, table?: string): Promise<void> => {
    const file = await invoke<string | null>('dialog:openFile', { title: 'Choose a CSV file', defaultPath: root, filters: [{ name: 'CSV / TSV', extensions: ['csv', 'tsv', 'txt'] }] })
    if (!file) return
    const name = table ?? (await askText('Import CSV', 'New table name', basename(file).replace(/\.[^.]+$/, '').replace(/\W+/g, '_')))
    if (!name) return
    try {
      await db.connect(ds.id)
      const r = await invoke<{ rows: number }>('db:importCsv', ds.id, { schema, table: name, path: file, create: !table, header: true })
      notify('success', `Imported ${r.rows} rows into ${name}`)
      await db.loadObjects(ds.id, schema)
      refreshTree()
    } catch (e) {
      notify('error', 'Import failed', errorText(e))
    }
  }
  const dump = async (ds: DataSource, schema: string): Promise<void> => {
    const dest = await invoke<string | null>('dialog:saveFile', `${root ?? '~'}/${ds.name.replace(/\W+/g, '_')}-${schema}.sql`)
    if (!dest) return
    try {
      await db.connect(ds.id)
      await invoke('db:dump', ds.id, { schema, path: dest })
      notify('success', 'Dump written', dest)
    } catch (e) {
      notify('error', 'Dump failed', errorText(e))
    }
  }
  const compareDdl = async (a: string, b: string): Promise<void> => {
    const pa = parse(a)
    const pb = parse(b)
    try {
      const [da, dbb] = await Promise.all([db.ddlOf(pa.id, pa.schema!, pa.name!, objOf(a)?.type ?? 'table'), db.ddlOf(pb.id, pb.schema!, pb.name!, objOf(b)?.type ?? 'table')])
      openVirtualTab('diff', `${pa.name} ↔ ${pb.name}`, { path: `${pb.name}.sql`, original: da, modified: dbb, label: `${pa.schema}.${pa.name} ↔ ${pb.schema}.${pb.name}` }, `db:diff:${a}:${b}`)
    } catch (e) {
      notify('error', 'Compare DDL', errorText(e))
    }
  }

  const dsMenu = (e: React.MouseEvent, ds: DataSource): void => {
    const c = st.conn[ds.id]?.status
    showMenu(e, [
      { label: 'Open Query Console', icon: <SquareTerminal size={14} />, run: () => db.openConsole(ds.id) },
      { label: 'New Query Console', run: () => db.openNewConsole(ds.id) },
      'sep',
      { label: 'Properties…', icon: <Settings2 size={14} />, keys: '⌘;', run: () => openDataSources(ds.id) },
      { label: 'Refresh', icon: <RefreshCw size={14} />, run: () => void db.refresh(ds.id).then(refreshTree) },
      c === 'connected' ? { label: 'Disconnect', icon: <Power size={14} />, run: () => void db.disconnect(ds.id).then(refreshTree) } : { label: 'Connect', icon: <Power size={14} />, run: () => void toggle(`ds:${ds.id}`) },
      'sep',
      { label: 'Copy URL', run: () => void navigator.clipboard.writeText(dataSourceUrl(ds)) },
      { label: 'Rename…', run: async () => { const n = await askText('Rename Data Source', 'Name', ds.name); if (n) await db.saveSource({ ...ds, name: n }) } },
      { label: 'Duplicate', run: () => void db.saveSource({ ...ds, id: db.newSource(ds.kind).id, name: `${ds.name} copy` }) },
      'sep',
      { label: 'Remove…', icon: <Trash2 size={14} />, run: async () => { if (await confirm(`Remove data source "${ds.name}"?`, 'Only the connection settings are removed — no data is touched.', 'Remove')) await db.removeSource(ds.id) } }
    ])
  }
  const schemaMenu = (e: React.MouseEvent, ds: DataSource, schema: string): void => {
    const sqlish = !['mongo', 'redis', 'cassandra'].includes(db.familyOf(ds))
    showMenu(e, [
      { label: 'Open Query Console', icon: <SquareTerminal size={14} />, run: () => db.openConsole(ds.id, schema) },
      { label: 'Refresh', icon: <RefreshCw size={14} />, run: () => void db.loadObjects(ds.id, schema).then(refreshTree) },
      'sep',
      { label: 'Import Data from CSV into New Table…', disabled: !sqlish || ds.readOnly, run: () => void importCsv(ds, schema) },
      { label: 'Dump to SQL File…', disabled: !sqlish, run: () => void dump(ds, schema) },
      'sep',
      { label: 'Copy Name', run: () => void navigator.clipboard.writeText(schema) }
    ])
  }
  const objMenu = (e: React.MouseEvent, ds: DataSource, schema: string, o: db.DbObject, key: string): void => {
    const f = db.familyOf(ds)
    const sqlish = !['mongo', 'redis', 'cassandra'].includes(f)
    const isTable = o.type === 'table'
    const other = sel.filter((k) => k !== key && k.startsWith('obj:'))
    const items: MenuItem[] = []
    if (o.type !== 'routine') items.push({ label: o.type === 'key' ? 'Open Value' : 'Open Data', icon: <Table2 size={14} />, keys: 'F4', run: () => db.openTable(ds.id, schema, o.name, o.type) })
    items.push({ label: 'Open DDL', icon: <FileCode2 size={14} />, run: () => void db.openDdl(ds.id, schema, o.name, o.type) })
    if (sqlish && o.type !== 'routine')
      items.push(
        'sep',
        { label: 'Generate SELECT', run: () => void scriptFor(ds, schema, o.name, 'select').then((s) => db.openConsole(ds.id, schema, s)) },
        { label: 'Generate INSERT', disabled: !isTable, run: () => void scriptFor(ds, schema, o.name, 'insert').then((s) => db.openConsole(ds.id, schema, s)) },
        { label: 'Generate UPDATE', disabled: !isTable, run: () => void scriptFor(ds, schema, o.name, 'update').then((s) => db.openConsole(ds.id, schema, s)) },
        { label: 'Generate DELETE', disabled: !isTable, run: () => void scriptFor(ds, schema, o.name, 'delete').then((s) => db.openConsole(ds.id, schema, s)) }
      )
    if (f === 'mongo') items.push('sep', { label: 'Open in Console', run: () => db.openConsole(ds.id, schema, `db.${o.name}.find({}).limit(50)`) })
    items.push(
      'sep',
      { label: 'Copy DDL', run: () => void db.ddlOf(ds.id, schema, o.name, o.type).then((t) => navigator.clipboard.writeText(t)).catch((err) => notify('error', 'Copy DDL', errorText(err))) },
      { label: 'Copy Name', run: () => void navigator.clipboard.writeText(o.name) },
      { label: 'Copy Qualified Name', run: () => void navigator.clipboard.writeText(qualified(ds, schema, o.name)) }
    )
    if (o.type !== 'routine' && o.type !== 'key')
      items.push(
        'sep',
        { label: 'Import Data from CSV…', disabled: !isTable || !sqlish || ds.readOnly, run: () => void importCsv(ds, schema, o.name) },
        ...(sqlish ? (['csv', 'json', 'markdown', 'sql'] as const) : (['json', 'csv'] as const)).map((fmt) => ({ label: `Export Data to ${fmt === 'sql' ? 'SQL INSERTs' : fmt === 'markdown' ? 'Markdown' : fmt.toUpperCase()}…`, run: () => void exportTable(ds, schema, o.name, fmt) }))
      )
    if (other.length === 1 && sqlish) items.push('sep', { label: `Compare DDL with ${parse(other[0]).name}`, icon: <GitCompare size={14} />, run: () => void compareDdl(other[0], key) })
    if (!ds.readOnly) {
      if (sqlish && isTable)
        items.push('sep', { label: 'Truncate…', run: async () => { if (await confirm(`Delete every row of ${o.name}?`, 'This cannot be undone.', 'Truncate')) await runStmt(ds, f === 'sqlite' ? `DELETE FROM ${qualified(ds, schema, o.name)}` : `TRUNCATE TABLE ${qualified(ds, schema, o.name)}`, `${o.name} truncated`) } })
      if (sqlish && (isTable || o.type === 'view' || o.type === 'matview'))
        items.push({ label: 'Drop…', icon: <Trash2 size={14} />, run: async () => { if (await confirm(`Drop ${o.type} ${o.name}?`, 'The object and its data are removed from the database.', 'Drop')) await runStmt(ds, `DROP ${o.type === 'matview' ? 'MATERIALIZED VIEW' : o.type.toUpperCase()} ${qualified(ds, schema, o.name)}`, `${o.name} dropped`) } })
      if (f === 'mongo') items.push('sep', { label: 'Drop Collection…', icon: <Trash2 size={14} />, run: async () => { if (await confirm(`Drop collection ${o.name}?`, 'All documents are deleted.', 'Drop')) { await runStmt(ds, `db.${o.name}.drop()`, `${o.name} dropped`); await db.loadObjects(ds.id, schema); refreshTree() } } })
      if (f === 'redis') items.push('sep', { label: 'Delete Key…', icon: <Trash2 size={14} />, run: async () => { if (await confirm(`Delete key ${o.name}?`, '', 'Delete')) { await runStmt(ds, `DEL ${JSON.stringify(o.name)}`, `${o.name} deleted`); await db.loadObjects(ds.id, schema); refreshTree() } } })
    }
    showMenu(e, items)
  }

  // ------------------------------------------------------------------ tree
  const match = (s: string): boolean => !filter || s.toLowerCase().includes(filter.toLowerCase())
  const row = (key: string, depth: number, body: ReactNode, opts: { expandable?: boolean; onDouble?: () => void; onMenu?: (e: React.MouseEvent) => void; title?: string } = {}): JSX.Element => (
    <div
      key={key}
      className={`tree-row${sel.includes(key) ? ' sel' : ''}`}
      style={{ paddingLeft: 6 + depth * 14 }}
      title={opts.title}
      data-key={key}
      onClick={(e) => select(key, e.metaKey)}
      onDoubleClick={() => (opts.onDouble ? opts.onDouble() : opts.expandable ? void toggle(key) : undefined)}
      onContextMenu={(e) => { if (!sel.includes(key)) select(key); opts.onMenu?.(e) }}
    >
      <span className="twisty" onClick={(e) => { if (opts.expandable) { e.stopPropagation(); void toggle(key) } }}>
        {opts.expandable ? isOpen(key) ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}
      </span>
      {body}
    </div>
  )
  const loadingRow = (key: string, depth: number, text = 'Loading…'): JSX.Element => <div key={key} className="faint" style={{ paddingLeft: 26 + depth * 14, fontSize: 12, height: 22 }}>{text}</div>

  const objIcon = (t: string): ReactNode =>
    t === 'view' || t === 'matview' ? <Eye size={13} style={{ color: 'var(--accent-2)' }} /> : t === 'routine' ? <SquareFunction size={13} style={{ color: 'var(--warn)' }} /> : t === 'collection' ? <Boxes size={13} style={{ color: 'var(--ok)' }} /> : t === 'key' ? <KeyRound size={13} style={{ color: 'var(--danger)' }} /> : <Table2 size={13} style={{ color: 'var(--info)' }} />

  const renderObject = (ds: DataSource, schema: string, o: db.DbObject, depth: number): JSX.Element[] => {
    const key = `obj:${ds.id}|${schema}|${o.name}`
    const cols = st.columns[db.colKey(ds.id, schema, o.name)]
    const det = st.details[db.colKey(ds.id, schema, o.name)]
    const canExpand = o.type !== 'routine' && o.type !== 'key'
    const out = [
      row(key, depth, (
        <>
          {objIcon(o.type)}
          <span className="name">{o.name}</span>
          <span className="meta">{o.detail ?? (cols ? `${cols.length} col${cols.length === 1 ? '' : 's'}` : '')}</span>
        </>
      ), { expandable: canExpand, onDouble: () => (o.type === 'routine' ? void db.openDdl(ds.id, schema, o.name, o.type) : db.openTable(ds.id, schema, o.name, o.type)), onMenu: (e) => objMenu(e, ds, schema, o, key) })
    ]
    if (!canExpand || !expanded.has(key)) return out
    if (!cols) return [...out, loadingRow(`${key}-l`, depth)]
    for (const c of cols)
      out.push(row(`col:${key}|${c.name}`, depth + 1, (
        <>
          {c.pk ? <Key size={12} style={{ color: 'var(--warn)' }} /> : <Columns3 size={12} className="faint" />}
          <span className="name">{c.name}</span>
          <span className="meta">{c.type}{c.nullable ? '' : ' not null'}{c.default !== null && c.default !== undefined && c.default !== '' ? ` = ${String(c.default)}` : ''}</span>
        </>
      )))
    for (const [label, list] of [['keys', det?.keys], ['indexes', det?.indexes], ['foreign keys', det?.fks]] as const) {
      if (!list?.length) continue
      const gk = `sub:${key}|${label}`
      out.push(row(gk, depth + 1, <><FolderTree size={12} className="faint" /><span className="name faint">{label}</span><span className="meta">{list.length}</span></>, { expandable: true }))
      if (expanded.has(gk)) for (const it of list) out.push(row(`${gk}|${it.name}`, depth + 2, <><ListTree size={12} className="faint" /><span className="name">{it.name}</span><span className="meta mono">{it.def}</span></>, { title: it.def }))
    }
    return out
  }

  const renderSchema = (ds: DataSource, schema: string, depth: number): JSX.Element[] => {
    const key = `sch:${ds.id}|${schema}`
    const objects = st.objects[db.objKey(ds.id, schema)]
    const out = [row(key, depth, <><Database size={13} className="faint" /><span className="name">{schema}</span>{objects && <span className="meta">{objects.length}</span>}</>, { expandable: true, onMenu: (e) => schemaMenu(e, ds, schema) })]
    if (!expanded.has(key)) return out
    if (!objects) return [...out, loadingRow(`${key}-l`, depth)]
    for (const g of GROUPS) {
      const list = objects.filter((o) => o.type === g.type && match(o.name))
      if (!list.length) continue
      const gk = `grp:${ds.id}|${schema}|${g.type}`
      out.push(row(gk, depth + 1, <><FolderTree size={13} className="faint" /><span className="name faint">{g.label}</span><span className="meta">{list.length}</span></>, { expandable: true }))
      if (isOpen(gk)) for (const o of list) out.push(...renderObject(ds, schema, o, depth + 2))
    }
    return out
  }

  const renderSource = (ds: DataSource): JSX.Element[] => {
    const key = `ds:${ds.id}`
    const c = st.conn[ds.id]
    const schemas = st.schemas[ds.id]
    const k = dbKind(ds.kind)
    const out = [
      row(key, 0, (
        <>
          <span className="db-color" style={{ background: ds.color || 'transparent' }} />
          <DbKindIcon kind={ds.kind} />
          <span className="name" style={{ fontWeight: 600 }}>{ds.name}</span>
          <span className="meta">{c?.status === 'connected' ? (c.version ?? '').slice(0, 40) : k.name}{ds.readOnly ? ' · read-only' : ''}</span>
          <span className={`db-status ${c?.status ?? 'idle'}`} title={c?.status === 'error' ? c.error : c?.status} />
        </>
      ), { expandable: true, title: `${dataSourceUrl(ds)}${ds.comment ? `\n${ds.comment}` : ''}`, onMenu: (e) => dsMenu(e, ds) })
    ]
    if (!expanded.has(key)) return out
    if (c?.status === 'error')
      out.push(
        <div key={`${key}-err`} className="db-error" style={{ paddingLeft: 26 }}>
          <span className="ellipsis" title={c.error}>{c.error}</span>
          {/No module named|ModuleNotFoundError/.test(c.error ?? '') && k.pip.length > 0 && <button className="btn small" onClick={() => void db.installDriver(ds.kind).then((ok) => { if (ok) { expanded.delete(key); void toggle(key) } })}>Install driver</button>}
        </div>
      )
    else if (!schemas) out.push(loadingRow(`${key}-l`, 0, c?.status === 'connecting' ? 'Connecting…' : c?.status === 'connected' ? 'Loading…' : 'Not connected — double-click to connect'))
    else for (const s of schemas) out.push(...renderSchema(ds, s, 1))
    return out
  }

  const selObj = sel.length && sel[sel.length - 1].startsWith('obj:') ? objOf(sel[sel.length - 1]) : undefined
  const objSel = sel.filter((k) => k.startsWith('obj:'))
  return (
    <>
      <PanelHead>
        <button className="icon-btn sm" title="New" onClick={(e) => showMenu(e, newMenu())}><Plus size={14} /></button>
        <button className="icon-btn sm" title="Data Source Properties (⌘;)" disabled={!currentDs} onClick={() => openDataSources(currentDs?.id)}><Settings2 size={13} /></button>
        <button className="icon-btn sm" title="Refresh" disabled={!currentDs} onClick={() => currentDs && void db.refresh(currentDs.id).then(refreshTree)}><RefreshCw size={13} /></button>
        <button className="icon-btn sm" title="Disconnect" disabled={!currentDs || st.conn[currentDs.id]?.status !== 'connected'} onClick={() => currentDs && void db.disconnect(currentDs.id).then(refreshTree)}><Power size={13} /></button>
        <button className="icon-btn sm" title="Jump to Query Console" disabled={!currentDs} onClick={() => currentDs && db.openConsole(currentDs.id, current?.schema)}><SquareTerminal size={13} /></button>
        <button className="icon-btn sm" title="Open Data (F4)" disabled={!selObj || selObj.type === 'routine'} onClick={() => current && selObj && db.openTable(current.id, current.schema!, selObj.name, selObj.type)}><Table2 size={13} /></button>
        <button className="icon-btn sm" title="Open DDL" disabled={!selObj} onClick={() => current && selObj && void db.openDdl(current.id, current.schema!, selObj.name, selObj.type)}><FileCode2 size={13} /></button>
        <button className="icon-btn sm" title="Compare DDL of two selected objects (⌘-click to select)" disabled={objSel.length !== 2} onClick={() => void compareDdl(objSel[0], objSel[1])}><GitCompare size={13} /></button>
        <button className={`icon-btn sm${showFilter ? ' active' : ''}`} title="Filter" onClick={() => { setShowFilter(!showFilter); setFilter('') }}><Search size={13} /></button>
        <button className="icon-btn sm" title="Database Output" onClick={db.showOutput}><ScrollText size={13} /></button>
      </PanelHead>
      {showFilter && (
        <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)' }}>
          <input className="input" autoFocus placeholder="Filter objects" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      )}
      <div
        className="panel-body db-tree"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'F4' && current && selObj && selObj.type !== 'routine') db.openTable(current.id, current.schema!, selObj.name, selObj.type)
          else if (e.key === ';' && e.metaKey && currentDs) { e.preventDefault(); openDataSources(currentDs.id) }
          else if (e.key === 'Enter' && sel.length) void toggle(sel[sel.length - 1])
        }}
      >
        {st.sources.length === 0 ? (
          <div className="db-empty">
            <div className="db-empty-title">Create Data Source</div>
            {DB_KINDS.filter((k) => k.popular).map((k) => (
              <button key={k.kind} className="db-empty-btn" onClick={() => newFromKind(k.kind)}><DbKindIcon kind={k.kind} size={16} /> {k.name}</button>
            ))}
            <button className="db-empty-btn" onClick={() => openKindPicker(newFromKind)}><span className="db-dots">⋯</span> All Data Sources</button>
            <button className="db-empty-btn" onClick={() => void addFile()}><DbKindIcon kind="sqlite" size={16} /> SQLite / DuckDB File…</button>
            <div className="db-empty-title">Explore Demo Databases</div>
            <button className="db-empty-btn" onClick={() => void demo('sqlite')}><DbKindIcon kind="sqlite" size={16} /> Demo SQLite</button>
            <button className="db-empty-btn" onClick={() => void demo('duckdb')}><DbKindIcon kind="duckdb" size={16} /> Demo DuckDB</button>
          </div>
        ) : (
          st.sources.flatMap(renderSource)
        )}
      </div>
    </>
  )
}

/** Database Output — every statement, its timing, row counts and errors, across data sources. */
export function DbOutputView(): JSX.Element {
  const output = db.useDb((s) => s.output)
  return (
    <>
      <PanelHead>
        <span className="faint" style={{ fontSize: 12 }}>{output.length} entr{output.length === 1 ? 'y' : 'ies'}</span>
        <button className="btn small" disabled={!output.length} onClick={() => db.useDb.setState({ output: [] })}>Clear</button>
      </PanelHead>
      <div className="panel-body dbconsole-output selectable">
        {!output.length && <Empty icon={<ScrollText size={22} />} title="Statements you run in the Database tool appear here" />}
        {output.map((o) => (
          <div key={o.id} className={`dbout ${o.kind}`}>
            <span className="time">{new Date(o.time).toLocaleTimeString()}</span>
            <span className="ds">{o.ds}</span>
            {o.sql && <span className="sql mono ellipsis" title={o.sql}>{o.sql.replace(/\s+/g, ' ')}</span>}
            <span className="text">{o.text}</span>
          </div>
        ))}
      </div>
    </>
  )
}
