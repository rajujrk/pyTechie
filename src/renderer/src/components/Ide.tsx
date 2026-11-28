import { Bell, Bot, Bug, ChevronDown, CircleAlert, GitBranch, Loader, MoreVertical, Play, Search, Settings, Sparkles, Square, TriangleAlert, Check, Plus, FolderOpen, X, Hammer } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { RecentProject } from '../../../shared/types'
import { invoke, relPath } from '../api'
import { closeProject, openProject } from '../App'
import { executeCommand } from '../commands'
import { getStatusItems, onStatusItems } from '../plugins/host'
import { activeConfig, run, stop } from '../services/run'
import { currentFile } from '../services/editor'
import { getState, openDialog, setSize, setState, showTool, updateProjectCfg, useStore, type ToolSide } from '../store'
import { showMenu, Splitter, ToolCtx } from './common'
import { EditorArea } from './EditorArea'
import { ProjectBadge } from './Welcome'

function Toolbar(): JSX.Element {
  const project = useStore((s) => s.project)!
  const git = useStore((s) => s.git)
  const cfg = useStore((s) => s.cfg)
  const runs = useStore((s) => s.runs)
  const activeTab = useStore((s) => s.activeTab)
  const toolsReady = useStore((s) => s.toolsReady)
  void activeTab
  const active = activeConfig()
  const running = runs.some((r) => r.status === 'running')
  const saved = cfg.runConfigs.find((c) => c.id === cfg.activeRunConfig)

  const projectMenu = async (e: React.MouseEvent): Promise<void> => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const recent = (await invoke<RecentProject[]>('recent:list')).filter((p) => p.path !== project.root).slice(0, 8)
    showMenu({ clientX: rect.left, clientY: rect.bottom + 4 }, [
      { label: 'New Project…', icon: <Plus size={14} />, run: () => openDialog('newProject') },
      { label: 'Open…', icon: <FolderOpen size={14} />, run: () => void executeCommand('project.open') },
      { label: 'Get from Version Control…', icon: <GitBranch size={14} />, run: () => openDialog('clone') },
      'sep',
      ...recent.map((p) => ({ label: p.name, icon: <ProjectBadge name={p.name} size={16} />, run: () => void openProject(p.path) })),
      ...(recent.length ? (['sep'] as const) : []),
      { label: 'Open in New Window…', run: async () => {
        const p = await invoke<string | null>('dialog:openProject')
        if (p) void invoke('window:new', p)
      } },
      { label: 'Close Project', icon: <X size={14} />, run: () => void closeProject() }
    ])
  }

  const vcsMenu = (e: React.MouseEvent): void => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const at = { clientX: rect.left, clientY: rect.bottom + 4 }
    if (!git.isRepo) return showMenu(at, [{ label: 'Create Git Repository', run: () => void executeCommand('vcs.init') }, { label: 'Clone Repository…', run: () => openDialog('clone') }])
    showMenu(at, [
      { label: 'Commit…', keys: '⌘K', run: () => showTool('commit') },
      { label: 'Push…', keys: '⇧⌘K', run: () => void executeCommand('vcs.push') },
      { label: 'Pull', keys: '⌘T', run: () => void executeCommand('vcs.pull') },
      { label: 'Fetch', run: () => void executeCommand('vcs.fetch') },
      'sep',
      { label: 'Branches…', run: () => openDialog('branches') },
      { label: 'Show Git Log', run: () => showTool('git') }
    ])
  }

  const configMenu = (e: React.MouseEvent): void => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const f = currentFile()
    showMenu({ clientX: rect.left, clientY: rect.bottom + 4 }, [
      { label: 'Current File', icon: !saved ? <Check size={14} /> : undefined, run: () => void updateProjectCfg({ activeRunConfig: undefined }), disabled: !f },
      ...cfg.runConfigs.map((c) => ({ label: c.name, icon: c.id === saved?.id ? <Check size={14} /> : undefined, run: () => void updateProjectCfg({ activeRunConfig: c.id }) })),
      'sep',
      { label: 'Edit Configurations…', run: () => openDialog('runConfigs') }
    ])
  }

  return (
    <div className="toolbar">
      <button className="tb-widget" onClick={(e) => void projectMenu(e)}>
        <ProjectBadge name={project.name} size={20} />
        {project.name}
        <ChevronDown size={13} className="chev" />
      </button>
      <button className="tb-widget" onClick={vcsMenu}>
        <GitBranch size={15} style={{ color: 'var(--text-dim)' }} />
        {git.isRepo ? git.branch : 'Version Control'}
        {git.isRepo && (git.ahead > 0 || git.behind > 0) && <span className="faint" style={{ fontSize: 11 }}>{git.ahead ? `↑${git.ahead}` : ''}{git.behind ? `↓${git.behind}` : ''}</span>}
        <ChevronDown size={13} className="chev" />
      </button>
      <span className="spacer" />
      <div className="run-widget">
        <button className="tb-widget" onClick={configMenu} style={{ height: 26 }}>
          {saved ? saved.name : active ? `Current File` : 'Run configurations'}
          <ChevronDown size={13} className="chev" />
        </button>
        <button className="icon-btn run-btn" title="Run (⌃R)" onClick={() => void run()}>
          <Play size={16} fill="currentColor" />
        </button>
        <button className="icon-btn dbg-btn" title={toolsReady ? 'Debug (⌃D)' : 'Debugger tools are installing…'} onClick={() => void run(undefined, true)}>
          <Bug size={16} />
        </button>
        <button className="icon-btn stop-btn" title="Stop (⌘F2)" disabled={!running} onClick={() => void stop()}>
          <Square size={14} fill="currentColor" />
        </button>
        <button
          className="icon-btn"
          title="More actions"
          onClick={(e) =>
            showMenu(e, [
              { label: 'Run All Tests', run: () => void executeCommand('tests.runAll') },
              { label: 'Run Current File', keys: '⌃⇧R', run: () => void executeCommand('run.runFile') },
              { label: 'Debug Current File', keys: '⌃⇧D', run: () => void executeCommand('run.debugFile') },
              { label: 'Run with Coverage', run: () => void executeCommand('run.coverage') },
              { label: 'Run Current File with Coverage', run: () => void executeCommand('run.coverageFile') },
              'sep',
              { label: 'Edit Configurations…', run: () => openDialog('runConfigs') }
            ])
          }
        >
          <MoreVertical size={15} />
        </button>
      </div>
      <span style={{ width: 8 }} />
      <button className="icon-btn" title="AI Assistant" onClick={() => showTool('ai', true)}>
        <Bot size={17} />
      </button>
      <button className="icon-btn" title="Search Everywhere (⇧⇧)" onClick={() => void executeCommand('search.everywhere')}>
        <Search size={16} />
      </button>
      <button className="icon-btn" title="Settings (⌘,)" onClick={() => openDialog('settings')}>
        <Settings size={16} />
      </button>
    </div>
  )
}

function Stripe({ sides, align }: { sides: Array<{ side: ToolSide; bottom?: boolean }>; align: 'left' | 'right' }): JSX.Element {
  const defs = useStore((s) => s.toolDefs)
  const tool = useStore((s) => s.tool)
  const runs = useStore((s) => s.runs)
  const debug = useStore((s) => s.debug)
  const problems = useStore((s) => s.diagnostics)
  const errs = Object.values(problems).flat().filter((d) => d.severity === 'error').length
  const indicator = (id: string): boolean =>
    (id === 'run' && runs.some((r) => r.status === 'running' && !r.debug)) || (id === 'debug' && !!debug.sessionId) || (id === 'problems' && errs > 0)
  return (
    <div className="stripe" style={{ order: align === 'left' ? 0 : 2 }}>
      {sides.map(({ side, bottom }, gi) => (
        <div key={side} className="col" style={{ gap: 3, alignItems: 'center', marginTop: bottom ? 'auto' : undefined }}>
          {gi > 0 && !bottom && <div className="sep" />}
          {defs
            .filter((d) => d.side === side)
            .map((d) => {
              const I = d.icon
              return (
                <button key={d.id} className={`icon-btn${tool[side] === d.id ? ' active' : ''}`} title={d.title} onClick={() => showTool(d.id, true)}>
                  <I size={17} />
                  {indicator(d.id) && <span className="dot" />}
                </button>
              )
            })}
        </div>
      ))}
    </div>
  )
}

function ToolPanel({ side }: { side: ToolSide }): JSX.Element | null {
  const id = useStore((s) => s.tool[side])
  const def = useStore((s) => s.toolDefs.find((d) => d.id === id))
  const size = useStore((s) => s.sizes[side])
  if (!def) return null
  const C = def.component
  const style = side === 'bottom' ? { height: size, flexShrink: 0 } : { width: size, flexShrink: 0 }
  return (
    <div className="island" style={style}>
      <ToolCtx.Provider value={{ id: def.id, side, title: def.title }}>
        <C />
      </ToolCtx.Provider>
    </div>
  )
}

function StatusBar(): JSX.Element {
  const s = useStore()
  const [, force] = useState(0)
  useEffect(() => onStatusItems(() => force((n) => n + 1)), [])
  const file = currentFile()
  const root = s.project!.root
  const diags = file ? (s.diagnostics[file] ?? []) : []
  const errs = diags.filter((d) => d.severity === 'error').length
  const warns = diags.length - errs
  const crumbs = file ? relPath(root, file).split('/') : []
  const outline = file ? s.outlines[file] : undefined
  const symbol = outline ? findSymbol(outline.items, s.cursor.line) : []
  const unread = s.notices.filter((n) => !n.read).length
  const sb = (content: ReactNode, onClick?: () => void, title?: string): JSX.Element => (
    <span className={`sb${onClick ? ' click' : ''}`} onClick={onClick} title={title}>
      {content}
    </span>
  )
  return (
    <div className="statusbar">
      <div className="crumbs grow">
        {sb(s.project!.name, () => showTool('project'))}
        {crumbs.map((c, i) => (
          <span key={i} className="row" style={{ gap: 2 }}>
            <span className="sepc">›</span>
            {sb(c)}
          </span>
        ))}
        {symbol.map((n, i) => (
          <span key={'s' + i} className="row" style={{ gap: 2 }}>
            <span className="sepc">›</span>
            {sb(n)}
          </span>
        ))}
      </div>
      {(s.statusMessage || !s.toolsReady) && (
        <span className="sb" title={s.statusMessage}>
          <span className="progress-line" />
          <span className="ellipsis" style={{ maxWidth: 260 }}>{s.statusMessage || 'Installing PyTechie tools…'}</span>
        </span>
      )}
      {getStatusItems().map((it) => (
        <span key={it.id}>{sb(it.text, it.onClick, it.tooltip)}</span>
      ))}
      {file && sb(
        <>
          {errs > 0 && <><CircleAlert size={12} className="err" />{errs}</>}
          {warns > 0 && <><TriangleAlert size={12} className="warn" />{warns}</>}
          {!errs && !warns && <Check size={12} className="ok" />}
        </>,
        () => showTool('problems'),
        'Problems'
      )}
      {file && sb(`${s.cursor.line}:${s.cursor.column}${s.cursor.selected ? ` (${s.cursor.selected} chars)` : ''}`, () => void executeCommand('goto.line'))}
      {file && sb('LF')}
      {file && sb('UTF-8')}
      {file && sb(`${s.settings?.tabSize ?? 4} spaces`, () => openDialog('settings', { page: 'editor' }))}
      {sb(
        s.interpreter ? s.interpreter.label : <span className="warn">No interpreter</span>,
        () =>
          showMenu({ clientX: window.innerWidth - 360, clientY: window.innerHeight - 40 }, [
            ...s.interpreters.slice(0, 12).map((i) => ({
              label: `${i.label}  ·  ${i.kind}`,
              icon: s.interpreter?.path === i.path ? <Check size={14} /> : undefined,
              run: () => void import('../services/python').then((m) => m.selectInterpreter(i.path))
            })),
            'sep',
            { label: 'Interpreter Settings…', run: () => openDialog('interpreter') },
            { label: 'Create Virtual Environment…', run: () => openDialog('createEnv') }
          ]),
        s.interpreter?.path
      )}
      {s.git.isRepo && sb(<><GitBranch size={12} />{s.git.branch}</>, () => openDialog('branches'))}
      {sb(<Sparkles size={13} style={{ color: s.settings?.ai.inlineCompletion ? 'var(--accent)' : undefined }} />, () => void executeCommand('ai.toggleInline'), `AI inline completion: ${s.settings?.ai.inlineCompletion ? 'on' : 'off'}`)}
      {!s.toolsReady && sb(<Hammer size={13} />, undefined, 'PyTechie tools are installing')}
      {sb(
        <span style={{ position: 'relative', display: 'inline-flex' }}>
          <Bell size={13} />
          {unread > 0 && <span style={{ position: 'absolute', top: -3, right: -4, width: 6, height: 6, borderRadius: 3, background: 'var(--accent)' }} />}
        </span>,
        () => {
          showTool('notifications', true)
          setState((st) => ({ notices: st.notices.map((n) => ({ ...n, read: true })) }))
        },
        'Notifications'
      )}
    </div>
  )
}

function findSymbol(items: Array<{ name: string; line: number; endLine: number; children: unknown[] }>, line: number): string[] {
  for (const it of items) {
    if (line >= it.line && line <= it.endLine) return [it.name, ...findSymbol(it.children as typeof items, line)]
  }
  return []
}

export function Ide(): JSX.Element {
  const tool = useStore((s) => s.tool)
  const zen = useStore((s) => s.zen)
  const busy = useStore((s) => s.statusMessage)
  void busy
  const drag = (side: ToolSide, sign: number) => (d: number) => {
    const cur = getState().sizes[side]
    const max = side === 'bottom' ? window.innerHeight - 200 : window.innerWidth - 420
    setSize(side, Math.max(side === 'bottom' ? 120 : 200, Math.min(max, cur + d * sign)))
  }
  return (
    <div className={`app${zen ? ' zen' : ''}`}>
      {!zen && <Toolbar />}
      {zen && <div className="toolbar" />}
      <div className="body">
        <Stripe align="left" sides={[{ side: 'left' }, { side: 'bottom', bottom: true }]} />
        <div className="workspace" style={{ order: 1 }}>
          <div className="main-row">
            {tool.left && <ToolPanel side="left" />}
            {tool.left && <Splitter dir="v" onDrag={drag('left', 1)} />}
            <div className="island editor-island">
              <EditorArea />
            </div>
            {tool.right && <Splitter dir="v" onDrag={drag('right', -1)} />}
            {tool.right && <ToolPanel side="right" />}
          </div>
          {tool.bottom && <Splitter dir="h" onDrag={drag('bottom', -1)} />}
          {tool.bottom && <ToolPanel side="bottom" />}
        </div>
        <Stripe align="right" sides={[{ side: 'right' }]} />
      </div>
      <StatusBar />
      <BusyIndicator />
    </div>
  )
}

function BusyIndicator(): JSX.Element | null {
  const d = useStore((s) => s.debug.status)
  if (d !== 'starting') return null
  return (
    <div style={{ position: 'fixed', top: 50, left: '50%', transform: 'translateX(-50%)', zIndex: 50 }} className="toast">
      <Loader size={15} className="info" /> Starting debugger…
    </div>
  )
}
