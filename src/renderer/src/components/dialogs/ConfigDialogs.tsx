import { Bug, Check, Copy, GitBranch, Play, Plus, RefreshCw, Trash2, Cloud, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Interpreter, RunConfig, RunConfigType } from '../../../../shared/types'
import { invoke, joinPath, on, relPath, uid } from '../../api'
import * as git from '../../services/git'
import { installPackages, loadInterpreters, selectInterpreter } from '../../services/python'
import { run as runConfig } from '../../services/run'
import { closeDialog, errorText, getState, notify, openDialog, updateProjectCfg, useStore } from '../../store'
import { Modal, fuzzy, showMenu } from '../common'
import { CloneDialog, NewProjectDialog } from '../Welcome'
import { FindInFilesDialog, GotoLineDialog, PromptDialog, SearchEverywhere } from './SearchDialogs'
import { SettingsDialog } from './SettingsDialog'

export function DialogHost(): JSX.Element | null {
  const d = useStore((s) => s.dialog)
  if (!d) return null
  const p = (d.props ?? {}) as Record<string, never>
  switch (d.type) {
    case 'search':
      return <SearchEverywhere initialMode={p.mode ?? 'all'} />
    case 'findInFiles':
      return <FindInFilesDialog query={p.query} replace={p.replace} />
    case 'settings':
      return <SettingsDialog page={p.page} />
    case 'interpreter':
      return <InterpreterDialog />
    case 'createEnv':
      return <CreateEnvDialog />
    case 'runConfigs':
      return <RunConfigsDialog />
    case 'newProject':
      return <NewProjectDialog />
    case 'clone':
      return <CloneDialog />
    case 'prompt':
      return <PromptDialog {...(p as unknown as Parameters<typeof PromptDialog>[0])} />
    case 'gotoLine':
      return <GotoLineDialog />
    case 'branches':
      return <BranchesDialog />
    default:
      return null
  }
}

// ================================================================================= Interpreter
function InterpreterDialog(): JSX.Element {
  const current = useStore((s) => s.interpreter)
  const list = useStore((s) => s.interpreters)
  const [sel, setSel] = useState(current?.path ?? '')
  const [busy, setBusy] = useState(false)
  const refresh = async (): Promise<void> => {
    setBusy(true)
    await loadInterpreters().catch(() => undefined)
    setBusy(false)
  }
  useEffect(() => {
    if (!list.length) void refresh()
  }, [])
  const home = list[0]?.path.match(/^\/Users\/[^/]+/)?.[0] ?? ''
  return (
    <Modal
      title="Python Interpreter"
      onClose={closeDialog}
      width={720}
      footer={
        <>
          <button className="btn" onClick={() => openDialog('createEnv')}><Plus size={13} /> New environment…</button>
          <button className="btn" onClick={async () => {
            const p = await invoke<string | null>('dialog:openFile', { title: 'Select a Python executable', defaultPath: getState().project?.root })
            if (p) setSel(p)
          }}>Add existing…</button>
          <span className="spacer" />
          <button className="btn" onClick={closeDialog}>Cancel</button>
          <button className="btn primary" disabled={!sel} onClick={async () => { await selectInterpreter(sel); closeDialog() }}>OK</button>
        </>
      }
    >
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="dim">Choose the interpreter used to run, debug, lint and complete code in this project.</span>
        <span className="spacer" />
        <button className="icon-btn sm" title="Rescan" onClick={() => void refresh()}><RefreshCw size={13} className={busy ? 'info' : ''} /></button>
      </div>
      <div style={{ border: '1px solid var(--border)', borderRadius: 8, maxHeight: 380, overflow: 'auto' }}>
        {busy && !list.length && <div className="empty"><span className="progress-line" /> Scanning for Python interpreters…</div>}
        {[...list, ...(sel && !list.some((i) => i.path === sel) ? [{ path: sel, label: 'Custom interpreter', kind: 'system', version: '', prefix: '' } as Interpreter] : [])].map((i) => (
          <div key={i.path} className={`list-row${sel === i.path ? ' sel' : ''}`} onClick={() => setSel(i.path)} onDoubleClick={async () => { await selectInterpreter(i.path); closeDialog() }}>
            <span style={{ width: 16 }}>{current?.path === i.path && <Check size={14} className="ok" />}</span>
            <span style={{ width: 230 }} className="ellipsis">{i.label}</span>
            <span className="badge">{i.kind}</span>
            <span className="faint ellipsis grow mono" style={{ fontSize: 11.5 }}>{i.path.replace(home, '~')}</span>
          </div>
        ))}
      </div>
    </Modal>
  )
}

// ================================================================================== Create env
function CreateEnvDialog(): JSX.Element {
  const root = useStore((s) => s.project?.root ?? '')
  const list = useStore((s) => s.interpreters)
  const [tool, setTool] = useState<'venv' | 'uv' | 'conda'>('venv')
  const [location, setLocation] = useState(joinPath(root, '.venv'))
  const [base, setBase] = useState('')
  const [version, setVersion] = useState('3.12')
  const [hasUv, setHasUv] = useState(false)
  const [installReq, setInstallReq] = useState(true)
  const [hasReq, setHasReq] = useState(false)
  const [log, setLog] = useState('')
  const [busy, setBusy] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    void invoke<boolean>('python:hasUv').then(setHasUv)
    void invoke<boolean>('fs:exists', joinPath(root, 'requirements.txt')).then(setHasReq)
    if (!list.length) void loadInterpreters()
    return on<string>('python:log', (s) => setLog((l) => l + s))
  }, [])
  useEffect(() => {
    if (!base) setBase(list.find((i) => i.kind !== 'venv' && i.kind !== 'conda')?.path ?? list[0]?.path ?? '')
  }, [list])
  useEffect(() => logRef.current?.scrollTo(0, logRef.current.scrollHeight), [log])
  const create = async (): Promise<void> => {
    setBusy(true)
    try {
      const py = await invoke<string>('python:createEnv', { tool, base, location, pythonVersion: tool === 'venv' ? undefined : version })
      await selectInterpreter(py)
      if (installReq && hasReq) await installPackages(['-r', joinPath(root, 'requirements.txt')])
      notify('success', 'Environment created', relPath(root, location))
      closeDialog()
    } catch (e) {
      setLog((l) => l + `✖ ${errorText(e)}\n`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Create Python Environment" onClose={() => !busy && closeDialog()} width={640} footer={<><button className="btn" disabled={busy} onClick={closeDialog}>Cancel</button><button className="btn primary" disabled={busy || !location || (tool === 'venv' && !base)} onClick={() => void create()}>{busy ? 'Creating…' : 'Create'}</button></>}>
      <div className="field">
        <label>Environment type</label>
        <div className="seg">
          <button className={tool === 'venv' ? 'on' : ''} onClick={() => setTool('venv')}>venv</button>
          <button className={tool === 'uv' ? 'on' : ''} disabled={!hasUv} onClick={() => setTool('uv')} title={hasUv ? '' : 'uv is not installed'}>uv</button>
          <button className={tool === 'conda' ? 'on' : ''} onClick={() => setTool('conda')}>conda</button>
        </div>
      </div>
      <div className="field">
        <label>Location</label>
        <input className="input" value={location} onChange={(e) => setLocation(e.target.value)} />
      </div>
      {tool === 'venv' ? (
        <div className="field">
          <label>Base interpreter</label>
          <select className="input" value={base} onChange={(e) => setBase(e.target.value)}>
            {list.filter((i) => i.kind !== 'venv').map((i) => <option key={i.path} value={i.path}>{i.label} — {i.kind}</option>)}
          </select>
        </div>
      ) : (
        <div className="field">
          <label>Python version</label>
          <input className="input" value={version} onChange={(e) => setVersion(e.target.value)} style={{ width: 100 }} />
        </div>
      )}
      {hasReq && (
        <div className="field">
          <label>Packages</label>
          <label className="check"><input type="checkbox" checked={installReq} onChange={(e) => setInstallReq(e.target.checked)} /> Install requirements.txt afterwards</label>
        </div>
      )}
      {log && <pre ref={logRef} className="output" style={{ maxHeight: 200, overflow: 'auto', background: 'var(--editor-bg)', borderRadius: 8, margin: 0 }}>{log}</pre>}
    </Modal>
  )
}

// ============================================================================== Run configs
const TYPE_LABEL: Record<RunConfigType, string> = { script: 'Python script', module: 'Python module', pytest: 'pytest', shell: 'Shell command' }

function envToText(env: Record<string, string>): string {
  return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')
}
function textToEnv(t: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of t.split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1)
  }
  return env
}

function RunConfigsDialog(): JSX.Element {
  const cfg = useStore((s) => s.cfg)
  const root = useStore((s) => s.project?.root ?? '')
  const interpreters = useStore((s) => s.interpreters)
  const [list, setList] = useState<RunConfig[]>(cfg.runConfigs)
  const [sel, setSel] = useState<string | null>(cfg.activeRunConfig ?? cfg.runConfigs[0]?.id ?? null)
  const [envText, setEnvText] = useState('')
  const cur = list.find((c) => c.id === sel)
  useEffect(() => setEnvText(cur ? envToText(cur.env) : ''), [sel])
  const patch = (p: Partial<RunConfig>): void => setList((l) => l.map((c) => (c.id === sel ? { ...c, ...p } : c)))
  const add = (type: RunConfigType): void => {
    const c: RunConfig = { id: uid(), name: `New ${TYPE_LABEL[type]}`, type, target: type === 'pytest' ? '' : '', args: '', env: {}, cwd: '' }
    setList((l) => [...l, c])
    setSel(c.id)
  }
  const apply = async (): Promise<RunConfig[]> => {
    const fixed = list.map((c) => (c.id === sel ? { ...c, env: textToEnv(envText) } : c))
    await updateProjectCfg({ runConfigs: fixed, activeRunConfig: sel ?? undefined })
    return fixed
  }
  return (
    <Modal
      title="Run/Debug Configurations"
      onClose={closeDialog}
      width={860}
      footer={
        <>
          {cur && <button className="btn" onClick={async () => { const l = await apply(); closeDialog(); void runConfig(l.find((c) => c.id === sel)!) }}><Play size={13} className="ok" /> Run</button>}
          {cur && <button className="btn" onClick={async () => { const l = await apply(); closeDialog(); void runConfig(l.find((c) => c.id === sel)!, true) }}><Bug size={13} className="err" /> Debug</button>}
          <span className="spacer" />
          <button className="btn" onClick={closeDialog}>Cancel</button>
          <button className="btn primary" onClick={async () => { await apply(); closeDialog() }}>OK</button>
        </>
      }
    >
      <div className="row" style={{ alignItems: 'stretch', gap: 14, height: 420 }}>
        <div className="col" style={{ width: 230, gap: 6 }}>
          <div className="row">
            <button className="icon-btn sm" title="Add" onClick={(e) => showMenu(e, (Object.keys(TYPE_LABEL) as RunConfigType[]).map((t) => ({ label: TYPE_LABEL[t], run: () => add(t) })))}><Plus size={14} /></button>
            <button className="icon-btn sm" title="Duplicate" disabled={!cur} onClick={() => { if (!cur) return; const c = { ...cur, id: uid(), name: cur.name + ' (copy)' }; setList((l) => [...l, c]); setSel(c.id) }}><Copy size={13} /></button>
            <button className="icon-btn sm" title="Delete" disabled={!cur} onClick={() => { setList((l) => l.filter((c) => c.id !== sel)); setSel(null) }}><Trash2 size={13} /></button>
          </div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 8, flex: 1, overflow: 'auto' }}>
            {list.map((c) => (
              <div key={c.id} className={`list-row${c.id === sel ? ' sel' : ''}`} onClick={() => setSel(c.id)}>
                {c.type === 'pytest' ? '🧪' : c.type === 'shell' ? '⌘' : '▶'} <span className="ellipsis">{c.name}</span>
              </div>
            ))}
            {!list.length && <div className="empty" style={{ fontSize: 12 }}>No configurations. Use + to add one; “Current File” is always available.</div>}
          </div>
        </div>
        <div className="grow" style={{ overflow: 'auto' }}>
          {cur ? (
            <>
              <div className="field"><label>Name</label><input className="input" value={cur.name} onChange={(e) => patch({ name: e.target.value })} /></div>
              <div className="field">
                <label>Type</label>
                <select className="input" value={cur.type} onChange={(e) => patch({ type: e.target.value as RunConfigType })}>
                  {(Object.keys(TYPE_LABEL) as RunConfigType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                </select>
              </div>
              <div className="field">
                <label>{{ script: 'Script path', module: 'Module name', pytest: 'Test target', shell: 'Command' }[cur.type]}</label>
                <div className="row">
                  <input className="input grow mono" value={cur.target} placeholder={{ script: 'main.py', module: 'uvicorn', pytest: 'tests/ or tests/test_x.py::test_y (empty = all)', shell: 'make train' }[cur.type]} onChange={(e) => patch({ target: e.target.value })} />
                  {cur.type === 'script' && <button className="btn" onClick={async () => { const p = await invoke<string | null>('dialog:openFile', { defaultPath: root, filters: [{ name: 'Python', extensions: ['py'] }] }); if (p) patch({ target: relPath(root, p) }) }}>…</button>}
                </div>
              </div>
              <div className="field"><label>{cur.type === 'pytest' ? 'Additional pytest options' : 'Parameters'}</label><input className="input mono" value={cur.args} onChange={(e) => patch({ args: e.target.value })} placeholder={cur.type === 'pytest' ? '-k "not slow" -x' : '--epochs 10 --lr 3e-4'} /></div>
              <div className="field"><label>Working directory</label><input className="input mono" value={cur.cwd} placeholder="(project root)" onChange={(e) => patch({ cwd: e.target.value })} /></div>
              <div className="field" style={{ alignItems: 'start' }}>
                <label>Environment variables</label>
                <textarea className="input mono" rows={4} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder={'CUDA_VISIBLE_DEVICES=0\nWANDB_MODE=offline'} />
              </div>
              <div className="field">
                <label>Before launch</label>
                <div className="col" style={{ gap: 4 }}>
                  {(cur.beforeLaunch ?? []).map((task, i) => (
                    <div key={i} className="row before-launch" style={{ gap: 6 }}>
                      <span className="badge">{task.kind === 'shell' ? 'shell' : 'run'}</span>
                      <span className="grow ellipsis mono" style={{ fontSize: 12 }}>{task.kind === 'shell' ? task.command : (list.find((c) => c.id === task.id)?.name ?? 'missing configuration')}</span>
                      <button className="icon-btn sm" title="Remove" onClick={() => patch({ beforeLaunch: (cur.beforeLaunch ?? []).filter((_, j) => j !== i) })}><X size={12} /></button>
                    </div>
                  ))}
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn small" onClick={async () => { const { askText } = await import('./Ask'); const c = await askText('Before Launch: Shell Command', 'Command (runs in the project folder; a non-zero exit cancels the launch)', '', 'make data'); if (c) patch({ beforeLaunch: [...(cur.beforeLaunch ?? []), { kind: 'shell', command: c }] }) }}><Plus size={12} /> Shell command</button>
                    <button className="btn small" disabled={list.length < 2} onClick={async () => { const { askForm } = await import('./Ask'); const others = list.filter((c) => c.id !== cur.id); const r = await askForm({ title: 'Before Launch: Run Configuration', fields: [{ key: 'id', label: 'Configuration', type: 'select', options: others.map((c) => ({ value: c.id, label: c.name })), value: others[0]?.id }] }); if (r?.id) patch({ beforeLaunch: [...(cur.beforeLaunch ?? []), { kind: 'config', id: String(r.id) }] }) }}><Plus size={12} /> Run configuration</button>
                  </div>
                </div>
              </div>
              {cur.type !== 'shell' && (
                <div className="field">
                  <label>Interpreter</label>
                  <select className="input" value={cur.interpreter ?? ''} onChange={(e) => patch({ interpreter: e.target.value || undefined })}>
                    <option value="">Project interpreter</option>
                    {interpreters.map((i) => <option key={i.path} value={i.path}>{i.label} — {i.kind}</option>)}
                  </select>
                </div>
              )}
            </>
          ) : (
            <div className="empty">Select or add a configuration.</div>
          )}
        </div>
      </div>
    </Modal>
  )
}

// ==================================================================================== Branches
function BranchesDialog(): JSX.Element {
  const root = useStore((s) => s.project?.root ?? '')
  const [branches, setBranches] = useState<Array<{ name: string; current: boolean; remote: boolean; upstream?: string }>>([])
  const [q, setQ] = useState('')
  const [newName, setNewName] = useState('')
  useEffect(() => void invoke<typeof branches>('git:branches', root).then(setBranches).catch(() => setBranches([])), [root])
  const filtered = branches.filter((b) => !q || fuzzy(q, b.name))
  const checkout = async (name: string, create = false): Promise<void> => {
    closeDialog()
    await git.checkout(name, create)
  }
  return (
    <Modal title={<span className="row"><GitBranch size={15} /> Branches</span>} onClose={closeDialog} width={520}>
      <div className="row" style={{ marginBottom: 8 }}>
        <input className="input grow" autoFocus placeholder="Search branches" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="row" style={{ marginBottom: 10 }}>
        <input className="input grow" placeholder="New branch name" value={newName} onChange={(e) => setNewName(e.target.value.replace(/\s+/g, '-'))} onKeyDown={(e) => e.key === 'Enter' && newName && void checkout(newName, true)} />
        <button className="btn primary" disabled={!newName} onClick={() => void checkout(newName, true)}><Plus size={13} /> New Branch</button>
      </div>
      <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
        <div className="section-title">Local</div>
        {filtered.filter((b) => !b.remote).map((b) => (
          <div key={b.name} className="list-row" onClick={() => !b.current && void checkout(b.name)}>
            <span style={{ width: 16 }}>{b.current && <Check size={13} className="ok" />}</span>
            <GitBranch size={13} className="faint" />
            <span className="grow">{b.name}</span>
            {b.upstream && <span className="faint" style={{ fontSize: 12 }}>→ {b.upstream}</span>}
          </div>
        ))}
        {filtered.some((b) => b.remote) && <div className="section-title">Remote</div>}
        {filtered.filter((b) => b.remote).map((b) => (
          <div key={b.name} className="list-row" onClick={() => void checkout(b.name)}>
            <span style={{ width: 16 }} />
            <Cloud size={13} className="faint" />
            <span className="grow">{b.name}</span>
          </div>
        ))}
      </div>
    </Modal>
  )
}

