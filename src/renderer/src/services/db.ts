import { create } from 'zustand'
import { dbKind, type DataSource, type DbFamily } from '../../../shared/db'
import { invoke, on, uid } from '../api'
import { askForm } from '../components/dialogs/Ask'
import { monaco } from '../monaco/setup'
import { errorText, getState, notify, showTool } from '../store'
import { openVirtualTab } from './editor'

export interface DbObject { name: string; type: string; detail?: string }
export interface DbColumn { name: string; type: string; nullable: boolean; default: unknown; pk: boolean }
export interface DbDetails { keys: Array<{ name: string; def: string }>; indexes: Array<{ name: string; def: string }>; fks: Array<{ name: string; def: string }> }
export interface DbResult { statement?: string; columns: Array<{ name: string; type: string }>; rows: unknown[][]; truncated?: boolean; rowcount: number; ms: number; error?: string; message?: string }
export interface OutputEntry { id: string; time: number; ds: string; kind: 'info' | 'ok' | 'error'; text: string; sql?: string }
type ConnState = { status: 'idle' | 'connecting' | 'connected' | 'error'; version?: string; error?: string; autocommit?: boolean }

interface DbStore {
  sources: DataSource[]
  conn: Record<string, ConnState>
  schemas: Record<string, string[]>
  objects: Record<string, DbObject[]>
  columns: Record<string, DbColumn[]>
  details: Record<string, DbDetails>
  drivers: Record<string, string | null> | null
  output: OutputEntry[]
}

export const useDb = create<DbStore>(() => ({ sources: [], conn: {}, schemas: {}, objects: {}, columns: {}, details: {}, drivers: null, output: [] }))
const set = useDb.setState
const root = (): string | undefined => getState().project?.root

export const familyOf = (ds: DataSource | undefined): DbFamily => dbKind(ds?.kind ?? 'sqlite').family
export const sourceById = (id: string): DataSource | undefined => useDb.getState().sources.find((s) => s.id === id)
export const objKey = (id: string, schema: string): string => `${id}|${schema}`
export const colKey = (id: string, schema: string, table: string): string => `${id}|${schema}|${table}`
const strip = <T,>(rec: Record<string, T>, id: string): Record<string, T> => Object.fromEntries(Object.entries(rec).filter(([k]) => k !== id && !k.startsWith(`${id}|`)))

export function log(ds: string, kind: OutputEntry['kind'], text: string, sql?: string): void {
  set((s) => ({ output: [...s.output, { id: uid(), time: Date.now(), ds, kind, text, sql }].slice(-500) }))
}

on('db:reset', () => {
  // the worker restarted (e.g. a driver was installed): every connection is gone
  set((s) => ({ conn: Object.fromEntries(Object.keys(s.conn).map((k) => [k, { status: 'idle' as const }])) }))
})

// ------------------------------------------------------------------- data sources
export async function loadSources(): Promise<void> {
  set({ sources: await invoke<DataSource[]>('db:list', root()).catch(() => []) })
}

export async function saveSource(ds: DataSource, password?: string | null): Promise<DataSource> {
  const saved = await invoke<DataSource>('db:save', root(), ds, password)
  await loadSources()
  return saved
}

export async function removeSource(id: string): Promise<void> {
  await disconnect(id).catch(() => undefined)
  await invoke('db:delete', root(), id)
  await loadSources()
}

export function newSource(kind: string, extra: Partial<DataSource> = {}): DataSource {
  const k = dbKind(kind)
  const same = useDb.getState().sources.filter((s) => s.kind === kind).length
  return {
    id: uid(), name: `${k.name}${same ? ` ${same + 1}` : ''}`, kind, scope: getState().project ? 'project' : 'global', autoCommit: true,
    auth: k.embedded ? 'none' : 'password', savePassword: 'forever', ...(k.embedded ? {} : { host: 'localhost', port: k.port, database: k.database }), ...extra
  }
}

export async function loadDrivers(): Promise<Record<string, string | null>> {
  const r = await invoke<{ installed: Record<string, string | null> }>('db:drivers')
  set({ drivers: r.installed })
  return r.installed
}

export async function installDriver(kind: string): Promise<boolean> {
  const k = dbKind(kind)
  notify('info', `Installing the ${k.name} driver…`, k.pip.join(' '))
  try {
    await invoke('db:installDriver', kind)
    await loadDrivers()
    notify('success', `${k.name} driver installed`)
    return true
  } catch (e) {
    notify('error', `Installing the ${k.name} driver failed`, errorText(e))
    return false
  }
}

// ------------------------------------------------------------------- connections
const connecting = new Map<string, Promise<boolean>>()

/** Connects once (concurrent callers share the attempt); asks for a password when none is stored. */
export function connect(id: string): Promise<boolean> {
  if (useDb.getState().conn[id]?.status === 'connected') return Promise.resolve(true)
  const pending = connecting.get(id)
  if (pending) return pending
  const p = doConnect(id).finally(() => connecting.delete(id))
  connecting.set(id, p)
  return p
}

async function doConnect(id: string): Promise<boolean> {
  const ds = sourceById(id)
  if (!ds) return false
  const k = dbKind(ds.kind)
  let password: string | null = null
  if (!k.embedded && ds.auth !== 'none' && !(await invoke<boolean>('db:hasPassword', id))) {
    const r = await askForm({ title: `Connect to ${ds.name}`, message: `${ds.user ?? ''}@${ds.host ?? 'localhost'}`, fields: [{ key: 'pw', label: 'Password', type: 'password' }], checks: [{ key: 'save', label: 'Remember (encrypted with the macOS Keychain)', value: ds.savePassword !== 'never' }], okLabel: 'Connect' })
    if (!r) return false
    password = String(r.pw)
    if (r.save) await saveSource({ ...ds, savePassword: 'forever' }, password)
  }
  set((s) => ({ conn: { ...s.conn, [id]: { status: 'connecting' } } }))
  try {
    const r = await invoke<{ version: string; autocommit: boolean }>('db:connect', root(), id, password)
    set((s) => ({ conn: { ...s.conn, [id]: { status: 'connected', version: r.version, autocommit: r.autocommit } } }))
    log(ds.name, 'ok', `Connected — ${r.version}`)
    return true
  } catch (e) {
    const msg = errorText(e)
    set((s) => ({ conn: { ...s.conn, [id]: { status: 'error', error: msg } } }))
    log(ds.name, 'error', msg)
    if (/No module named|ModuleNotFoundError/.test(msg) && k.pip.length)
      notify('warning', `The ${k.name} driver is not installed`, 'PyTechie installs it into its private driver environment.', [{ label: 'Install Driver', run: () => void installDriver(ds.kind).then((ok) => ok && connect(id)) }])
    else notify('error', `Cannot connect to ${ds.name}`, msg)
    return false
  }
}

export async function disconnect(id: string): Promise<void> {
  await invoke('db:disconnect', id).catch(() => undefined)
  set((s) => ({ conn: { ...s.conn, [id]: { status: 'idle' } }, schemas: strip(s.schemas, id), objects: strip(s.objects, id), columns: strip(s.columns, id), details: strip(s.details, id) }))
  const ds = sourceById(id)
  if (ds) log(ds.name, 'info', 'Disconnected')
}

export async function refresh(id: string): Promise<void> {
  set((s) => ({ schemas: strip(s.schemas, id), objects: strip(s.objects, id), columns: strip(s.columns, id), details: strip(s.details, id) }))
  await loadSchemas(id)
}

// ------------------------------------------------------------------- metadata
const q = <T,>(cmd: string, id: string, args: Record<string, unknown> = {}): Promise<T> => invoke<T>(cmd, id, args)

export async function loadSchemas(id: string): Promise<string[]> {
  if (!(await connect(id))) return []
  try {
    let list = await q<string[]>('db:schemas', id)
    const visible = sourceById(id)?.schemas
    if (visible?.length) list = list.filter((s) => visible.includes(s))
    set((s) => ({ schemas: { ...s.schemas, [id]: list } }))
    return list
  } catch (e) {
    log(sourceById(id)?.name ?? id, 'error', errorText(e))
    return []
  }
}

export async function loadObjects(id: string, schema: string): Promise<DbObject[]> {
  try {
    const list = await q<DbObject[]>('db:objects', id, { schema })
    set((s) => ({ objects: { ...s.objects, [objKey(id, schema)]: list } }))
    return list
  } catch (e) {
    log(sourceById(id)?.name ?? id, 'error', errorText(e))
    return []
  }
}

export async function loadColumns(id: string, schema: string, table: string): Promise<DbColumn[]> {
  const key = colKey(id, schema, table)
  const cached = useDb.getState().columns[key]
  if (cached) return cached
  try {
    const list = await q<DbColumn[]>('db:columns', id, { schema, table })
    set((s) => ({ columns: { ...s.columns, [key]: list } }))
    return list
  } catch {
    return []
  }
}

export async function loadDetails(id: string, schema: string, table: string): Promise<DbDetails | null> {
  try {
    const d = await q<DbDetails>('db:details', id, { schema, table })
    set((s) => ({ details: { ...s.details, [colKey(id, schema, table)]: d } }))
    return d
  } catch {
    return null
  }
}

export async function ddlOf(id: string, schema: string, name: string, kind: string): Promise<string> {
  await connect(id)
  return q<string>('db:ddl', id, { schema, name, kind })
}

// ------------------------------------------------------------------- execution
export async function execute(id: string, statements: string[], limit?: number): Promise<{ results: DbResult[]; autocommit: boolean }> {
  const ds = sourceById(id)
  if (!(await connect(id))) throw new Error('Not connected')
  const r = await q<{ results: DbResult[]; autocommit: boolean }>('db:execute', id, { statements, limit: limit ?? ds?.rowLimit ?? 500 })
  for (const res of r.results) {
    const n = res.rowcount
    const what = res.error ?? res.message ?? (res.columns.length ? `${n} row${n === 1 ? '' : 's'} retrieved${res.truncated ? ' (more available)' : ''} in ${res.ms} ms` : `${n >= 0 ? `${n} row${n === 1 ? '' : 's'} affected` : 'completed'} in ${res.ms} ms`)
    log(ds?.name ?? id, res.error ? 'error' : 'ok', what, res.statement)
  }
  if (r.results.some((x) => !x.error && /^\s*(create|drop|alter|rename|truncate)\b/i.test(x.statement ?? ''))) void refresh(id)
  set((s) => ({ conn: { ...s.conn, [id]: { ...s.conn[id], status: 'connected', autocommit: r.autocommit } } }))
  return r
}

export async function setTxMode(id: string, op: 'auto' | 'manual' | 'commit' | 'rollback'): Promise<void> {
  try {
    const r = await q<{ autocommit: boolean }>('db:tx', id, { op })
    set((s) => ({ conn: { ...s.conn, [id]: { ...s.conn[id], autocommit: r.autocommit } } }))
    log(sourceById(id)?.name ?? id, 'info', { auto: 'Auto-commit on (pending changes committed)', manual: 'Manual transaction mode', commit: 'Committed', rollback: 'Rolled back' }[op])
  } catch (e) {
    notify('error', 'Transaction', errorText(e))
  }
}

// ------------------------------------------------------------------- tabs
export function openConsole(id: string, schema?: string, text?: string): void {
  const ds = sourceById(id)
  if (ds) openVirtualTab('dbconsole', ds.name, { dsId: id, schema, text, consoleId: id }, `db:console:${id}`)
}

export function openNewConsole(id: string): void {
  const ds = sourceById(id)
  if (!ds) return
  const n = getState().tabs.filter((t) => t.kind === 'dbconsole' && (t.data as { dsId?: string }).dsId === id).length
  const consoleId = `${id}-${uid().slice(0, 6)}`
  openVirtualTab('dbconsole', `${ds.name} [${n + 1}]`, { dsId: id, consoleId }, `db:console:${consoleId}`)
}

export function openTable(id: string, schema: string, table: string, kind: string): void {
  openVirtualTab('dbtable', table, { dsId: id, schema, table, kind }, `db:table:${id}:${schema}.${table}`)
}

export async function openDdl(id: string, schema: string, name: string, kind: string): Promise<void> {
  try {
    const text = await ddlOf(id, schema, name, kind)
    openVirtualTab('dbconsole', `${name} (DDL)`, { dsId: id, schema, ddl: text }, `db:ddl:${id}:${schema}.${name}`)
  } catch (e) {
    notify('error', `DDL for ${name}`, errorText(e))
  }
}

export const showOutput = (): void => showTool('dbOutput')

// ------------------------------------------------------------------- SQL completion
/** console models → data source + schema, so completion knows which tables to offer */
export const consoleModels = new Map<string, { dsId: string; schema?: string }>()

const KEYWORDS = 'SELECT FROM WHERE GROUP BY ORDER HAVING LIMIT OFFSET JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS AND OR NOT IN IS NULL LIKE ILIKE BETWEEN EXISTS DISTINCT UNION ALL INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW INDEX DROP ALTER ADD COLUMN PRIMARY KEY FOREIGN REFERENCES DEFAULT CASE WHEN THEN ELSE END WITH RETURNING COUNT SUM AVG MIN MAX COALESCE CAST TRUNCATE BEGIN COMMIT ROLLBACK EXPLAIN ANALYZE DESC ASC'.split(' ')
let completionRegistered = false

export function registerSqlCompletion(): void {
  if (completionRegistered) return
  completionRegistered = true
  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    async provideCompletionItems(model, position) {
      const ctx = consoleModels.get(model.uri.toString())
      if (!ctx) return { suggestions: [] }
      const word = model.getWordUntilPosition(position)
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn }
      const K = monaco.languages.CompletionItemKind
      const st = useDb.getState()
      const schemas = st.schemas[ctx.dsId] ?? []
      const schema = ctx.schema ?? schemas.find((s) => ['public', 'main', 'dbo'].includes(s)) ?? schemas[0]
      const keywords = KEYWORDS.map((k) => ({ label: k, kind: K.Keyword, insertText: k, range, sortText: `3${k}` }))
      if (!schema) return { suggestions: keywords }
      const objects = st.objects[objKey(ctx.dsId, schema)] ?? (await loadObjects(ctx.dsId, schema))
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1)
      const text = model.getValue()
      const dotted = /([\w$"`]+)\.\w*$/.exec(line)
      if (dotted) {
        // "alias." or "table." → that table's columns; "schema." → its tables
        const name = dotted[1].replace(/["`]/g, '')
        const alias = new RegExp(`(?:from|join)\\s+(?:[\\w"\`]+\\.)?["\`]?([\\w$]+)["\`]?\\s+(?:as\\s+)?${name.replace(/\$/g, '\\$')}\\b`, 'i').exec(text)
        const table = objects.find((o) => o.name === (alias?.[1] ?? name))
        if (table) return { suggestions: (await loadColumns(ctx.dsId, schema, table.name)).map((c) => ({ label: c.name, kind: K.Field, detail: c.type, insertText: c.name, range })) }
        if (schemas.includes(name)) {
          const objs = st.objects[objKey(ctx.dsId, name)] ?? (await loadObjects(ctx.dsId, name))
          return { suggestions: objs.map((o) => ({ label: o.name, kind: K.Struct, detail: o.type, insertText: o.name, range })) }
        }
      }
      // columns of the tables the statement mentions come first
      const mentioned = new Set([...text.matchAll(/(?:from|join|update|into)\s+(?:[\w"`]+\.)?["`]?([\w$]+)/gi)].map((m) => m[1]))
      const colItems = (await Promise.all(objects.filter((o) => mentioned.has(o.name)).map((o) => loadColumns(ctx.dsId, schema, o.name).then((cs) => cs.map((c) => ({ label: c.name, kind: K.Field, detail: `${o.name} · ${c.type}`, insertText: c.name, range, sortText: `0${c.name}` })))))).flat()
      return {
        suggestions: [
          ...colItems,
          ...objects.map((o) => ({ label: o.name, kind: o.type === 'routine' ? K.Function : o.type === 'view' ? K.Interface : K.Struct, detail: o.type, insertText: o.name, range, sortText: `1${o.name}` })),
          ...schemas.map((s) => ({ label: s, kind: K.Module, detail: 'schema', insertText: s, range, sortText: `2${s}` })),
          ...keywords
        ]
      }
    }
  })
}
