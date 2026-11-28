import { CircleCheck, CircleX, Copy, Database, FolderOpen, Minus, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { DB_KINDS, dataSourceUrl, dbKind, type DataSource } from '../../../../shared/db'
import { invoke } from '../../api'
import * as db from '../../services/db'
import { errorText, getState, notify } from '../../store'
import { Modal, showMenu } from '../common'
import { closeModal, openModal } from '../dialogs/Ask'

const TABS = ['General', 'Options', 'SSH/SSL', 'Schemas', 'Advanced'] as const
const COLORS = ['', '#3dd6b5', '#5aa7ff', '#8b7cf6', '#e9b44c', '#f0616d', '#4fc38a', '#f28cd1']

export function DbKindIcon({ kind, size = 14 }: { kind: string; size?: number }): JSX.Element {
  return <Database size={size} style={{ color: dbKind(kind).color, flexShrink: 0 }} />
}

/** Opens the Data Sources dialog on an existing source, or on a new (unsaved) draft. */
export function openDataSources(selectId?: string, draft?: DataSource, draftPassword?: string): void {
  openModal(<DataSourceDialog selectId={selectId} draft={draft} draftPassword={draftPassword} />)
}

/** "All Data Sources" — searchable list of every supported database type. */
export function openKindPicker(onPick: (kind: string) => void): void {
  openModal(<KindPicker onPick={onPick} />)
}

function KindPicker({ onPick }: { onPick: (kind: string) => void }): JSX.Element {
  const [q, setQ] = useState('')
  const list = DB_KINDS.filter((k) => k.name.toLowerCase().includes(q.toLowerCase()))
  return (
    <Modal title="All Data Sources" onClose={closeModal} width={420}>
      <input className="input" autoFocus placeholder="Search database types" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && list[0] && (closeModal(), onPick(list[0].kind))} />
      <div className="faint" style={{ fontSize: 11.5, margin: '10px 2px 4px', fontWeight: 600 }}>Complete support</div>
      <div style={{ maxHeight: '55vh', overflow: 'auto' }}>
        {list.map((k) => (
          <div key={k.kind} className="list-row" onClick={() => { closeModal(); onPick(k.kind) }}>
            <DbKindIcon kind={k.kind} />
            <span className="grow">{k.name}</span>
            {k.noSql && <span className="badge">NoSQL</span>}
            {k.embedded && <span className="badge">file</span>}
          </div>
        ))}
      </div>
    </Modal>
  )
}

function DataSourceDialog({ selectId, draft, draftPassword }: { selectId?: string; draft?: DataSource; draftPassword?: string }): JSX.Element {
  const saved = db.useDb((s) => s.sources)
  const drivers = db.useDb((s) => s.drivers)
  const conn = db.useDb((s) => s.conn)
  const [items, setItems] = useState<DataSource[]>(() => (draft ? [...saved, draft] : saved).map((s) => ({ ...s })))
  const [sel, setSel] = useState<string | null>(draft?.id ?? selectId ?? saved[0]?.id ?? null)
  const [tab, setTab] = useState<(typeof TABS)[number]>('General')
  const [passwords, setPasswords] = useState<Record<string, string>>(() => (draft && draftPassword ? { [draft.id]: draftPassword } : {}))
  const [hasPw, setHasPw] = useState<Record<string, boolean>>({})
  const [removed, setRemoved] = useState<string[]>([])
  const [test, setTest] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState('')
  const [schemaList, setSchemaList] = useState<string[] | null>(null)
  const cur = items.find((i) => i.id === sel) ?? null
  const k = cur ? dbKind(cur.kind) : null

  useEffect(() => {
    if (!drivers) void db.loadDrivers().catch(() => undefined)
  }, [drivers])
  useEffect(() => {
    if (!cur) return
    setTest(null)
    setSchemaList(db.useDb.getState().schemas[cur.id] ?? null)
    if (!(cur.id in hasPw)) void invoke<boolean>('db:hasPassword', cur.id).then((v) => setHasPw((h) => ({ ...h, [cur.id]: v })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.id])

  const patch = (p: Partial<DataSource>): void => setItems((list) => list.map((i) => (i.id === sel ? { ...i, ...p } : i)))
  const setProp = (key: string, v: string): void => patch({ props: { ...(cur?.props ?? {}), [key]: v } })
  const add = (kind: string): void => {
    const n = db.newSource(kind)
    setItems((l) => [...l, n])
    setSel(n.id)
    setTab('General')
  }
  const dirty = useMemo(() => JSON.stringify(items) !== JSON.stringify(saved) || removed.length > 0 || Object.keys(passwords).length > 0, [items, saved, removed, passwords])

  const apply = async (): Promise<boolean> => {
    try {
      for (const id of removed) await db.removeSource(id)
      for (const it of items) {
        const before = saved.find((s) => s.id === it.id)
        const pw = passwords[it.id]
        if (!before || JSON.stringify(before) !== JSON.stringify(it) || pw !== undefined) {
          await db.saveSource(it, pw)
          // changed settings take effect on the next connection
          if (before && db.useDb.getState().conn[it.id]?.status === 'connected') await db.disconnect(it.id)
        }
      }
      setPasswords({})
      setRemoved([])
      return true
    } catch (e) {
      notify('error', 'Saving data sources failed', errorText(e))
      return false
    }
  }

  const runTest = async (): Promise<void> => {
    if (!cur) return
    setBusy('test')
    setTest(null)
    try {
      const r = await invoke<{ version: string; ms: number }>('db:test', getState().project?.root, cur, passwords[cur.id] ?? null)
      setTest({ id: cur.id, ok: true, text: `Succeeded · ${r.version} · ${r.ms} ms` })
    } catch (e) {
      setTest({ id: cur.id, ok: false, text: errorText(e) })
    } finally {
      setBusy('')
    }
  }

  const loadSchemaList = async (): Promise<void> => {
    if (!cur || !(await apply())) return
    setBusy('schemas')
    try {
      // every schema on the server, regardless of the current visibility filter
      if (await db.connect(cur.id)) setSchemaList(await invoke<string[]>('db:schemas', cur.id))
    } catch (e) {
      notify('error', 'Loading schemas failed', errorText(e))
    } finally {
      setBusy('')
    }
  }

  const install = async (): Promise<void> => {
    if (!cur) return
    setBusy('driver')
    await db.installDriver(cur.kind)
    setBusy('')
  }

  const driverVersion = cur && drivers ? drivers[cur.kind] : undefined
  const field = (label: string, el: JSX.Element, hint?: string): JSX.Element => (
    <label className="dsd-field" key={label}>
      <span>{label}</span>
      {el}
      {hint && <em className="faint">{hint}</em>}
    </label>
  )
  const text = (key: keyof DataSource, placeholder = '', type = 'text'): JSX.Element => (
    <input className="input" type={type} placeholder={placeholder} value={(cur?.[key] as string | number | undefined) ?? ''} onChange={(e) => patch({ [key]: type === 'number' ? (e.target.value ? Number(e.target.value) : undefined) : e.target.value } as Partial<DataSource>)} />
  )

  return (
    <Modal
      title="Data Sources and Drivers"
      onClose={closeModal}
      width={900}
      className="dsd-modal"
      footer={
        <>
          {cur && (
            <>
              <button className="btn" disabled={!!busy} onClick={() => void runTest()}>{busy === 'test' ? 'Testing…' : 'Test Connection'}</button>
              {test && test.id === cur.id && (
                <span className={`dsd-test ${test.ok ? 'ok' : 'err'}`} title={test.text}>
                  {test.ok ? <CircleCheck size={14} /> : <CircleX size={14} />}
                  <span className="ellipsis">{test.text}</span>
                </span>
              )}
            </>
          )}
          <span className="spacer" />
          <button className="btn" onClick={closeModal}>Cancel</button>
          <button className="btn" disabled={!dirty} onClick={() => void apply()}>Apply</button>
          <button className="btn primary" onClick={async () => { if (await apply()) closeModal() }}>OK</button>
        </>
      }
    >
      <div className="dsd">
        <div className="dsd-list">
          <div className="row" style={{ gap: 2, padding: '0 4px 6px' }}>
            <button className="icon-btn sm" title="Add Data Source" onClick={(e) => showMenu(e, [...DB_KINDS.filter((x) => x.popular || x.embedded).map((x) => ({ label: x.name, icon: <DbKindIcon kind={x.kind} />, run: () => add(x.kind) })), 'sep', { label: 'All Data Sources…', run: () => openKindPicker((kind) => openDataSources(undefined, db.newSource(kind))) }])}><Plus size={14} /></button>
            <button className="icon-btn sm" title="Remove" disabled={!cur} onClick={() => { if (!cur) return; setRemoved((r) => (saved.some((s) => s.id === cur.id) ? [...r, cur.id] : r)); setItems((l) => l.filter((i) => i.id !== cur.id)); setSel(items.find((i) => i.id !== cur.id)?.id ?? null) }}><Minus size={14} /></button>
            <button className="icon-btn sm" title="Duplicate" disabled={!cur} onClick={() => { if (!cur) return; const c = { ...cur, id: db.newSource(cur.kind).id, name: `${cur.name} copy` }; setItems((l) => [...l, c]); setSel(c.id) }}><Copy size={13} /></button>
          </div>
          {items.map((i) => (
            <div key={i.id} className={`list-row${i.id === sel ? ' sel' : ''}`} onClick={() => setSel(i.id)}>
              <span className="dsd-color" style={{ background: i.color || 'transparent' }} />
              <DbKindIcon kind={i.kind} />
              <span className="grow ellipsis">{i.name}</span>
              {conn[i.id]?.status === 'connected' && <span className="db-status connected" />}
            </div>
          ))}
          {!items.length && <div className="faint" style={{ padding: 12, fontSize: 12 }}>No data sources. Add one with +.</div>}
        </div>
        {cur && k ? (
          <div className="dsd-form">
            <div className="dsd-row">
              {field('Name', text('name'))}
              {field('Scope', (
                <select className="input" value={cur.scope} onChange={(e) => patch({ scope: e.target.value as DataSource['scope'] })}>
                  <option value="project" disabled={!getState().project}>Project (shared with this project)</option>
                  <option value="global">Global (all projects)</option>
                </select>
              ))}
            </div>
            <div className="dsd-row">
              {field('Comment', text('comment'))}
              {field('Color', (
                <div className="row" style={{ gap: 4 }}>
                  {COLORS.map((c) => <span key={c || 'none'} className={`dsd-swatch${(cur.color ?? '') === c ? ' on' : ''}`} style={{ background: c || 'transparent' }} onClick={() => patch({ color: c || undefined })} title={c || 'No color'} />)}
                </div>
              ))}
            </div>
            <div className="subtabs" style={{ margin: '8px 0' }}>
              {TABS.map((t) => <span key={t} className={`subtab${t === tab ? ' on' : ''}`} onClick={() => setTab(t)}>{t}</span>)}
            </div>
            {tab === 'General' && (
              <div className="col" style={{ gap: 8 }}>
                {field('Type', (
                  <select className="input" value={cur.kind} onChange={(e) => { const nk = dbKind(e.target.value); patch({ kind: nk.kind, port: nk.port, database: nk.database, auth: nk.embedded ? 'none' : 'password' }) }}>
                    {DB_KINDS.map((x) => <option key={x.kind} value={x.kind}>{x.name}</option>)}
                  </select>
                ))}
                {k.embedded ? (
                  field('File', (
                    <div className="row" style={{ gap: 4 }}>
                      {text('file', k.kind === 'duckdb' ? 'analytics.duckdb' : 'data.sqlite')}
                      <button className="btn" title="Choose a file" onClick={async () => { const f = await invoke<string | null>('dialog:openFile', { title: 'Choose a database file', defaultPath: getState().project?.root }); if (f) patch({ file: f }) }}><FolderOpen size={13} /></button>
                    </div>
                  ), 'Relative paths resolve against the project. A missing file is created on first connect.')
                ) : k.family === 'sqlalchemy' ? (
                  field('URL', text('url', 'postgresql+psycopg://user@host:5432/db'), 'Any SQLAlchemy URL; the dialect’s DB-API driver must be installed in the driver environment.')
                ) : (
                  <>
                    {k.family === 'mongo' && field('Connection string (optional)', text('url', 'mongodb+srv://cluster.example.net/app'), 'When set, it replaces the host, port and authentication fields.')}
                    <div className="dsd-row">
                      {field(k.hostLabel ?? 'Host', text('host', 'localhost'))}
                      {field('Port', text('port', String(k.port ?? ''), 'number'))}
                    </div>
                    {field('Authentication', (
                      <select className="input" value={cur.auth ?? 'password'} onChange={(e) => patch({ auth: e.target.value as DataSource['auth'] })}>
                        <option value="password">User & Password</option>
                        <option value="none">No auth</option>
                      </select>
                    ))}
                    {cur.auth !== 'none' && (
                      <div className="dsd-row">
                        {field('User', text('user'))}
                        {field('Password', <input className="input" type="password" placeholder={hasPw[cur.id] ? '•••••••• (saved)' : ''} value={passwords[cur.id] ?? ''} onChange={(e) => setPasswords((p) => ({ ...p, [cur.id]: e.target.value }))} />)}
                        {field('Save', (
                          <select className="input" value={cur.savePassword ?? 'forever'} onChange={(e) => patch({ savePassword: e.target.value as DataSource['savePassword'] })}>
                            <option value="forever">Forever (Keychain)</option>
                            <option value="never">Until restart</option>
                          </select>
                        ))}
                      </div>
                    )}
                    {field(k.databaseLabel ?? 'Database', text('database', k.database ?? ''))}
                    {(k.fields ?? []).map((f) => field(f.label, <input className="input" placeholder={f.placeholder} value={cur.props?.[f.key] ?? ''} onChange={(e) => setProp(f.key, e.target.value)} />))}
                  </>
                )}
                <div className="dsd-url mono">{dataSourceUrl(cur)}</div>
                <div className="dsd-driver">
                  {driverVersion ? (
                    <span><CircleCheck size={13} style={{ color: 'var(--ok)' }} /> Driver: {k.pip[0]?.replace(/\[.*$/, '') ?? 'sqlite3'} {driverVersion}</span>
                  ) : drivers ? (
                    <span className="row" style={{ gap: 8 }}>
                      <CircleX size={13} style={{ color: 'var(--warn)' }} /> Driver files are missing ({k.pip.join(', ')})
                      <button className="btn small primary" disabled={!!busy} onClick={() => void install()}>{busy === 'driver' ? 'Installing…' : 'Download Driver'}</button>
                    </span>
                  ) : (
                    <span className="faint">Checking driver…</span>
                  )}
                </div>
              </div>
            )}
            {tab === 'Options' && (
              <div className="col" style={{ gap: 10 }}>
                <label className="check row" style={{ gap: 8 }}><input type="checkbox" checked={!!cur.readOnly} onChange={(e) => patch({ readOnly: e.target.checked })} /> Read-only (block data and schema changes)</label>
                <label className="check row" style={{ gap: 8 }}><input type="checkbox" checked={cur.autoCommit !== false} onChange={(e) => patch({ autoCommit: e.target.checked })} /> Auto-commit (otherwise consoles start in manual transaction mode)</label>
                {field('Rows per query result', <input className="input" type="number" min={10} value={cur.rowLimit ?? 500} onChange={(e) => patch({ rowLimit: Number(e.target.value) || 500 })} />)}
                {field('Startup script (runs after connecting)', <textarea className="input mono" rows={4} value={cur.startup ?? ''} placeholder="SET TIME ZONE 'UTC';" onChange={(e) => patch({ startup: e.target.value })} />)}
              </div>
            )}
            {tab === 'SSH/SSL' && (
              <div className="col" style={{ gap: 10 }}>
                {k.embedded ? (
                  <div className="faint">Embedded databases don’t use network tunnels.</div>
                ) : (
                  <>
                    <label className="check row" style={{ gap: 8 }}><input type="checkbox" checked={!!cur.ssh?.enabled} onChange={(e) => patch({ ssh: { host: '', user: '', ...cur.ssh, enabled: e.target.checked } })} /> Use SSH tunnel</label>
                    {cur.ssh?.enabled && (
                      <>
                        <div className="dsd-row">
                          {field('SSH host', <input className="input" value={cur.ssh.host} onChange={(e) => patch({ ssh: { ...cur.ssh!, host: e.target.value } })} />)}
                          {field('Port', <input className="input" type="number" value={cur.ssh.port ?? 22} onChange={(e) => patch({ ssh: { ...cur.ssh!, port: Number(e.target.value) || 22 } })} />)}
                          {field('User', <input className="input" value={cur.ssh.user} onChange={(e) => patch({ ssh: { ...cur.ssh!, user: e.target.value } })} />)}
                        </div>
                        {field('Private key file', (
                          <div className="row" style={{ gap: 4 }}>
                            <input className="input grow" placeholder="~/.ssh/id_ed25519 (empty = ssh agent / default keys)" value={cur.ssh.keyFile ?? ''} onChange={(e) => patch({ ssh: { ...cur.ssh!, keyFile: e.target.value || undefined } })} />
                            <button className="btn" title="Choose a key" onClick={async () => { const f = await invoke<string | null>('dialog:openFile', { title: 'Choose a private key' }); if (f) patch({ ssh: { ...cur.ssh!, keyFile: f } }) }}><FolderOpen size={13} /></button>
                          </div>
                        ), 'Key or agent authentication; the tunnel runs the system ssh client in batch mode.')}
                      </>
                    )}
                    {field('SSL mode', (
                      <select className="input" value={cur.sslMode ?? ''} onChange={(e) => patch({ sslMode: e.target.value || undefined })}>
                        <option value="">Driver default</option>
                        <option value="disable">disable</option>
                        <option value="prefer">prefer</option>
                        <option value="require">require (encrypted)</option>
                        <option value="verify-ca">verify-ca</option>
                        <option value="verify-full">verify-full (encrypted + verified)</option>
                      </select>
                    ))}
                  </>
                )}
              </div>
            )}
            {tab === 'Schemas' && (
              <div className="col" style={{ gap: 8 }}>
                <div className="row">
                  <label className="check row grow" style={{ gap: 8 }}><input type="checkbox" checked={!cur.schemas?.length} onChange={(e) => patch({ schemas: e.target.checked ? [] : (schemaList ?? []) })} /> Show all schemas</label>
                  <button className="btn small" disabled={!!busy} onClick={() => void loadSchemaList()}>{busy === 'schemas' ? 'Loading…' : 'Load Schemas'}</button>
                </div>
                <div className="dsd-schemas">
                  {(schemaList ?? []).map((s) => (
                    <label key={s} className="check row" style={{ gap: 8 }}>
                      <input type="checkbox" checked={!cur.schemas?.length || cur.schemas.includes(s)} onChange={(e) => { const all = cur.schemas?.length ? cur.schemas : (schemaList ?? []); patch({ schemas: e.target.checked ? [...new Set([...all, s])] : all.filter((x) => x !== s) }) }} />
                      {s}
                    </label>
                  ))}
                  {!schemaList && <div className="faint">Load the schema list to choose which ones the tree shows.</div>}
                </div>
              </div>
            )}
            {tab === 'Advanced' && (
              <div className="col" style={{ gap: 6 }}>
                <div className="faint" style={{ fontSize: 12 }}>Extra keyword arguments passed to the driver’s connect call (for example <span className="mono">sslrootcert</span> or <span className="mono">options</span>).</div>
                {Object.entries(cur.props ?? {}).map(([key, v], i) => (
                  <div key={i} className="row" style={{ gap: 4 }}>
                    <input className="input mono" style={{ width: 200 }} value={key} onChange={(e) => patch({ props: Object.fromEntries(Object.entries(cur.props ?? {}).map(([a, b]) => (a === key ? [e.target.value, b] : [a, b]))) })} />
                    <input className="input mono grow" value={v} onChange={(e) => setProp(key, e.target.value)} />
                    <button className="icon-btn sm" title="Remove property" onClick={() => { const next = { ...(cur.props ?? {}) }; delete next[key]; patch({ props: next }) }}><Minus size={13} /></button>
                  </div>
                ))}
                <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setProp(`property${Object.keys(cur.props ?? {}).length + 1}`, '')}><Plus size={12} /> Add property</button>
              </div>
            )}
          </div>
        ) : (
          <div className="dsd-form faint" style={{ display: 'grid', placeItems: 'center' }}>Select or add a data source</div>
        )}
      </div>
    </Modal>
  )
}
