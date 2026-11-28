import { icons, FolderOpen, GitBranch, GraduationCap, LayoutGrid, Palette, Plus, Puzzle, Search, Trash2, X, FolderSearch } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import type { Interpreter, RecentProject } from '../../../shared/types'
import { basename, invoke, joinPath, on } from '../api'
import { openProject } from '../App'
import { executeCommand, prettyKeys, allCommands, keysFor } from '../commands'
import { createProject, TEMPLATES, type Template } from '../services/templates'
import { closeDialog, errorText, notify, openDialog, updateSettings, useStore } from '../store'
import { allThemes } from '../themes'
import { fuzzy, Modal, showMenu } from './common'

const initials = (name: string): string =>
  name
    .split(/[-_\s.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || 'P'

const hue = (s: string): number => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

export function ProjectBadge({ name, size = 32 }: { name: string; size?: number }): JSX.Element {
  const h = hue(name)
  return (
    <span className="proj-badge" style={{ width: size, height: size, fontSize: size * 0.4, background: `linear-gradient(135deg, hsl(${h} 65% 52%), hsl(${(h + 50) % 360} 60% 45%))` }}>
      {initials(name)}
    </span>
  )
}

export function Welcome(): JSX.Element {
  const [recent, setRecent] = useState<RecentProject[]>([])
  const [q, setQ] = useState('')
  const [page, setPage] = useState<'projects' | 'customize' | 'learn'>('projects')
  const [version, setVersion] = useState('')
  const toolsReady = useStore((s) => s.toolsReady)
  const statusMessage = useStore((s) => s.statusMessage)
  const settings = useStore((s) => s.settings)!

  const reload = (): void => void invoke<RecentProject[]>('recent:list').then(setRecent)
  useEffect(() => {
    reload()
    void invoke<{ version: string }>('app:info').then((i) => setVersion(i.version))
  }, [])

  const list = useMemo(
    () =>
      recent
        .map((p) => ({ p, m: fuzzy(q, p.name + ' ' + p.path) }))
        .filter((x) => x.m)
        .sort((a, b) => (q ? b.m!.score - a.m!.score : 0))
        .map((x) => x.p),
    [recent, q]
  )

  return (
    <div className="app">
      <div className="toolbar" style={{ background: 'transparent' }}>
        <span className="spacer" />
      </div>
      <div className="welcome">
        <div className="welcome-nav">
          <div className="row" style={{ padding: '0 8px 18px', gap: 12 }}>
            <div className="logo-mark" style={{ width: 42, height: 42, fontSize: 17, borderRadius: 12 }}>Pt</div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>PyTechie</div>
              <div className="faint" style={{ fontSize: 12 }}>{version}</div>
            </div>
          </div>
          {[
            ['projects', 'Projects', LayoutGrid],
            ['customize', 'Customize', Palette],
            ['learn', 'Learn', GraduationCap]
          ].map(([id, label, Icon]) => {
            const I = Icon as ComponentType<{ size?: number }>
            return (
              <div key={id as string} className={`list-row${page === id ? ' sel' : ''}`} style={{ borderRadius: 8 }} onClick={() => setPage(id as typeof page)}>
                <I size={16} /> {label as string}
              </div>
            )
          })}
          <div className="list-row" style={{ borderRadius: 8 }} onClick={() => openDialog('settings', { page: 'plugins' })}>
            <Puzzle size={16} /> Plugins
          </div>
          <span className="spacer" />
          {!toolsReady && (
            <div className="card" style={{ fontSize: 12 }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Setting up PyTechie tools…</div>
              <div className="progress-line" style={{ width: '100%', marginBottom: 6 }} />
              <div className="faint ellipsis">{statusMessage || 'jedi · ruff · debugpy'}</div>
            </div>
          )}
        </div>
        <div className="welcome-main">
          <div className="island" style={{ padding: 24 }}>
            {page === 'projects' && (
              <>
                <div className="row" style={{ marginBottom: 18 }}>
                  <div className="row input" style={{ flex: 1, height: 34, gap: 6 }}>
                    <Search size={15} className="faint" />
                    <input style={{ flex: 1, border: 'none', background: 'transparent', outline: 'none' }} placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} />
                  </div>
                  <button className="btn primary" onClick={() => openDialog('newProject')}>
                    <Plus size={15} /> New Project
                  </button>
                  <button className="btn" onClick={() => void executeCommand('project.open')}>
                    <FolderOpen size={15} /> Open
                  </button>
                  <button className="btn" onClick={() => openDialog('clone')}>
                    <GitBranch size={15} /> Clone Repository
                  </button>
                </div>
                {list.length === 0 ? (
                  <div className="empty" style={{ paddingTop: 70 }}>
                    <div className="logo-mark">Pt</div>
                    <div style={{ fontSize: 18, fontWeight: 600, color: 'var(--text)' }}>Welcome to PyTechie</div>
                    <div>Create a new project, open a folder, or clone a repository to get started.</div>
                    <div className="row" style={{ marginTop: 8 }}>
                      <button className="btn primary" onClick={() => openDialog('newProject')}>
                        <Plus size={15} /> New Project
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="panel-body">
                    {list.map((p) => (
                      <div
                        key={p.path}
                        className="proj-row"
                        onClick={() => void openProject(p.path)}
                        onContextMenu={(e) =>
                          showMenu(e, [
                            { label: 'Open', run: () => void openProject(p.path) },
                            { label: 'Open in New Window', run: () => void invoke('window:new', p.path) },
                            { label: 'Reveal in Finder', icon: <FolderSearch size={14} />, run: () => void invoke('shell:reveal', p.path) },
                            'sep',
                            { label: 'Remove from Recent Projects', icon: <Trash2 size={14} />, run: () => void invoke('recent:remove', p.path).then(reload) }
                          ])
                        }
                      >
                        <ProjectBadge name={p.name} />
                        <div className="grow">
                          <div style={{ fontWeight: 600 }}>{p.name}</div>
                          <div className="faint ellipsis" style={{ fontSize: 12 }}>{p.path.replace(/^\/Users\/[^/]+/, '~')}</div>
                        </div>
                        <button className="icon-btn sm" title="Remove" onClick={(e) => (e.stopPropagation(), void invoke('recent:remove', p.path).then(reload))}>
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {page === 'customize' && (
              <div className="col" style={{ gap: 18, maxWidth: 640 }}>
                <h2 style={{ margin: 0 }}>Customize</h2>
                <div>
                  <div className="section-title" style={{ padding: '0 0 8px' }}>Color theme</div>
                  <div className="tpl-grid">
                    {allThemes().map((t) => (
                      <div key={t.id} className={`tpl${settings.theme === t.id ? ' on' : ''}`} onClick={() => void updateSettings({ theme: t.id })}>
                        <div style={{ height: 54, borderRadius: 8, background: t.vars.bg, border: `1px solid ${t.vars.border}`, display: 'flex', gap: 4, padding: 6 }}>
                          <div style={{ width: 22, borderRadius: 4, background: t.vars.panel }} />
                          <div style={{ flex: 1, borderRadius: 4, background: t.editor.bg, padding: 5 }}>
                            <div style={{ height: 4, width: '60%', borderRadius: 2, background: '#' + t.editor.tokens.keyword }} />
                            <div style={{ height: 4, width: '80%', borderRadius: 2, background: '#' + t.editor.tokens.string, marginTop: 4 }} />
                            <div style={{ height: 4, width: '40%', borderRadius: 2, background: t.vars.accent, marginTop: 4 }} />
                          </div>
                        </div>
                        <div className="tpl-name">{t.name}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <label>Editor font size</label>
                  <input className="input" type="number" min={9} max={28} value={settings.editorFontSize} onChange={(e) => void updateSettings({ editorFontSize: Number(e.target.value) })} style={{ width: 90 }} />
                </div>
                <div className="field">
                  <label>UI font size</label>
                  <input className="input" type="number" min={11} max={18} value={settings.uiFontSize} onChange={(e) => void updateSettings({ uiFontSize: Number(e.target.value) })} style={{ width: 90 }} />
                </div>
                <div>
                  <button className="btn" onClick={() => openDialog('settings')}>All settings…</button>
                </div>
              </div>
            )}
            {page === 'learn' && (
              <div className="col" style={{ maxWidth: 720, gap: 16 }}>
                <h2 style={{ margin: 0 }}>Learn PyTechie</h2>
                <div className="dim">The shortcuts below mirror the macOS keymap of popular Python IDEs, so your muscle memory carries over.</div>
                <div className="kbd-list">
                  {['search.everywhere', 'goto.file', 'action.find', 'run.run', 'run.debug', 'dbg.toggleBreakpoint', 'editor.reformat', 'editor.gotoDefinition', 'editor.rename', 'editor.findUsages', 'vcs.commit', 'tw.terminal', 'search.inFiles', 'console.runSelection']
                    .map((id) => allCommands().find((c) => c.id === id))
                    .filter(Boolean)
                    .map((c) => (
                      <div key={c!.id} style={{ display: 'contents' }}>
                        <span>{c!.title}</span>
                        <span className="kbd">{prettyKeys(keysFor(c!))}</span>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
export function NewProjectDialog(): JSX.Element {
  const [tpl, setTpl] = useState<Template>(TEMPLATES[0])
  const [home, setHome] = useState('')
  const [location, setLocation] = useState('')
  const [env, setEnv] = useState<'venv' | 'uv' | 'conda' | 'existing' | 'none'>('venv')
  const [interps, setInterps] = useState<Interpreter[]>([])
  const [base, setBase] = useState('')
  const [install, setInstall] = useState(true)
  const [git, setGit] = useState(true)
  const [hasUv, setHasUv] = useState(false)
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState('')
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    void invoke<{ home: string }>('app:info').then((i) => {
      setHome(i.home)
      setLocation(joinPath(i.home, 'PyTechieProjects', 'untitled'))
    })
    void invoke<Interpreter[]>('python:discover').then((l) => {
      setInterps(l)
      setBase(l.find((i) => i.kind !== 'venv' && i.kind !== 'conda')?.path ?? l[0]?.path ?? '')
    })
    void invoke<boolean>('python:hasUv').then(setHasUv)
    return on<string>('python:log', (s) => setLog((l) => l + s))
  }, [])
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  }, [log])

  const create = async (): Promise<void> => {
    setBusy(true)
    setLog('')
    try {
      await createProject({ location, template: tpl, env, base, install, git }, (s) => setLog((l) => l + s))
      closeDialog()
      await openProject(location)
    } catch (e) {
      setLog((l) => l + `\n✖ ${errorText(e)}\n`)
      notify('error', 'Project creation failed', errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const name = basename(location)
  return (
    <Modal
      title="New Project"
      onClose={() => !busy && closeDialog()}
      width={860}
      footer={
        <>
          <span className="faint grow ellipsis" style={{ fontSize: 12 }}>{tpl.packages.length ? `Packages: ${tpl.packages.join(', ')}` : 'No extra packages'}</span>
          <button className="btn" disabled={busy} onClick={closeDialog}>Cancel</button>
          <button className="btn primary" disabled={busy || !location || (env !== 'none' && !base)} onClick={() => void create()}>
            {busy ? 'Creating…' : 'Create'}
          </button>
        </>
      }
    >
      {!busy && !log ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="tpl-grid">
            {TEMPLATES.map((t) => {
              const I = ((icons as Record<string, ComponentType<{ size?: number }>>)[t.icon] ?? LayoutGrid) as ComponentType<{ size?: number; color?: string }>
              return (
                <div
                  key={t.id}
                  className={`tpl${tpl.id === t.id ? ' on' : ''}`}
                  onClick={() => {
                    setTpl(t)
                    if (location.endsWith('/untitled') || TEMPLATES.some((x) => location.endsWith('/' + x.id))) setLocation(joinPath(home, 'PyTechieProjects', t.id))
                  }}
                >
                  <I size={20} color="var(--accent)" />
                  <div className="tpl-name">{t.name}</div>
                  <div className="tpl-desc">{t.desc}</div>
                </div>
              )
            })}
          </div>
          <div className="field">
            <label>Location</label>
            <div className="row">
              <input className="input grow" value={location} onChange={(e) => setLocation(e.target.value)} />
              <button
                className="btn"
                onClick={async () => {
                  const p = await invoke<string | null>('dialog:openFolder', 'Choose a parent folder')
                  if (p) setLocation(joinPath(p, name || 'untitled'))
                }}
              >
                Browse…
              </button>
            </div>
          </div>
          <div className="field">
            <label>Environment</label>
            <div className="seg">
              {(['venv', 'uv', 'conda', 'existing', 'none'] as const).map((e) => (
                <button key={e} className={env === e ? 'on' : ''} disabled={e === 'uv' && !hasUv} onClick={() => setEnv(e)} title={e === 'uv' && !hasUv ? 'uv is not installed' : undefined}>
                  {{ venv: 'New venv', uv: 'New uv env', conda: 'New conda env', existing: 'Existing interpreter', none: 'None' }[e]}
                </button>
              ))}
            </div>
          </div>
          {env !== 'none' && (
            <div className="field">
              <label>{env === 'existing' ? 'Interpreter' : 'Base interpreter'}</label>
              <select className="input" value={base} onChange={(e) => setBase(e.target.value)}>
                {interps.map((i) => (
                  <option key={i.path} value={i.path}>
                    {i.label} — {i.path.replace(home, '~')}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label>Options</label>
            <div className="row" style={{ gap: 18 }}>
              <label className="check">
                <input type="checkbox" checked={install} onChange={(e) => setInstall(e.target.checked)} disabled={env === 'none'} /> Install template packages
              </label>
              <label className="check">
                <input type="checkbox" checked={git} onChange={(e) => setGit(e.target.checked)} /> Create Git repository
              </label>
            </div>
          </div>
        </div>
      ) : (
        <pre ref={logRef} className="output" style={{ height: 380, overflow: 'auto', background: 'var(--editor-bg)', borderRadius: 8, margin: 0 }}>
          {log || 'Starting…'}
        </pre>
      )}
    </Modal>
  )
}

export function CloneDialog(): JSX.Element {
  const [url, setUrl] = useState('')
  const [dir, setDir] = useState('')
  const [log, setLog] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void invoke<{ home: string }>('app:info').then((i) => setDir(joinPath(i.home, 'PyTechieProjects')))
    return on<string>('git:progress', (s) => setLog((l) => (l + s).slice(-4000)))
  }, [])
  const repoName = url.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).pop() ?? ''
  const clone = async (): Promise<void> => {
    setBusy(true)
    try {
      const dest = joinPath(dir, repoName)
      await invoke('git:clone', url.trim(), dest)
      closeDialog()
      await openProject(dest)
    } catch (e) {
      notify('error', 'Clone failed', errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Get from Version Control"
      onClose={() => !busy && closeDialog()}
      width={620}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>Cancel</button>
          <button className="btn primary" disabled={!url || !repoName || busy} onClick={() => void clone()}>{busy ? 'Cloning…' : 'Clone'}</button>
        </>
      }
    >
      <div className="field">
        <label>Repository URL</label>
        <input className="input" autoFocus placeholder="https://github.com/user/repo.git" value={url} onChange={(e) => setUrl(e.target.value)} />
      </div>
      <div className="field">
        <label>Directory</label>
        <div className="row">
          <input className="input grow" value={dir} onChange={(e) => setDir(e.target.value)} />
          <button className="btn" onClick={async () => setDir((await invoke<string | null>('dialog:openFolder')) ?? dir)}>Browse…</button>
        </div>
      </div>
      {repoName && <div className="faint" style={{ fontSize: 12 }}>Will clone into {joinPath(dir, repoName)}</div>}
      {log && <pre className="output" style={{ maxHeight: 160, overflow: 'auto', background: 'var(--editor-bg)', borderRadius: 8 }}>{log}</pre>}
    </Modal>
  )
}
