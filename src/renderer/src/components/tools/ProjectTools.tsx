import {
  Bell, Bookmark, ChevronsDownUp, CircleAlert, Crosshair, FilePlus, FolderPlus, Info, Library, NotebookPen, Pencil, Play, RefreshCw,
  Replace, Search, StickyNote, Trash2, TriangleAlert, Wand2, X, Bug, FlaskConical, Copy, FolderSearch, SquareTerminal, CircleCheck, Settings2, Check, History, FileDiff, ChevronsUpDown
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Bookmark as BookmarkT, Diagnostic, FileEntry } from '../../../../shared/types'
import { basename, dirname, invoke, joinPath, relPath } from '../../api'
import { executeCommand } from '../../commands'
import { currentFile, modelFor, openFile, openVirtualTab, saveAll } from '../../services/editor'
import { fileConfig, run } from '../../services/run'
import { errorText, getState, notify, openDialog, setState, showTool, updateProjectCfg, useStore, type OutlineItem } from '../../store'
import { Empty, FileIcon, PanelHead, showMenu, Twisty } from '../common'
import { revealCell, useNbOutline } from '../Notebook'
import { compareDeployed, defaultServer as deployServer, downloadRemote, uploadPaths } from './MoreTools'
import { cleanCompiled, convertToModule, convertToPackage, newPythonPackage } from '../../services/packageTools'

/** File nesting: files with the same base name (or a fixed companion) fold under their parent file. */
const NEST_SUFFIX: Array<[string, string[]]> = [
  ['.py', ['.pyi']],
  ['.ts', ['.js', '.js.map', '.d.ts']],
  ['.tsx', ['.js', '.js.map']],
  ['.scss', ['.css', '.css.map']],
  ['.less', ['.css', '.css.map']]
]
const NEST_NAMES: Record<string, string[]> = {
  'pyproject.toml': ['poetry.lock', 'uv.lock', 'pdm.lock'],
  Pipfile: ['Pipfile.lock'],
  'package.json': ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'],
  'requirements.txt': ['requirements.lock'],
  Dockerfile: ['.dockerignore']
}
function nestFiles(list: FileEntry[]): { byParent: Map<string, FileEntry[]>; nested: Set<string> } {
  const byName = new Map(list.filter((e) => !e.isDir).map((e) => [e.name, e]))
  const byParent = new Map<string, FileEntry[]>()
  const nested = new Set<string>()
  const add = (parent: FileEntry, childName: string): void => {
    const c = byName.get(childName)
    if (!c || c === parent || nested.has(c.path) || nested.has(parent.path)) return
    nested.add(c.path)
    byParent.set(parent.path, [...(byParent.get(parent.path) ?? []), c])
  }
  for (const e of list) {
    if (e.isDir) continue
    for (const n of NEST_NAMES[e.name] ?? []) add(e, n)
    for (const [suffix, kids] of NEST_SUFFIX)
      if (e.name.endsWith(suffix)) for (const k of kids) add(e, e.name.slice(0, -suffix.length) + k)
  }
  return { byParent, nested }
}

const EXCLUDED = new Set(['.venv', 'venv', 'env', 'node_modules', '__pycache__', '.pytest_cache', '.ruff_cache', '.mypy_cache', 'dist', 'build', '.pytechie'])

// ===================================================================================== Project
export function ProjectView(): JSX.Element {
  const project = useStore((s) => s.project)!
  const git = useStore((s) => s.git)
  const interpreter = useStore((s) => s.interpreter)
  const activeTab = useStore((s) => s.activeTab)
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem(`pytechie.expanded:${project.root}`) || '[]'))
    } catch {
      return new Set<string>()
    }
  })
  const [sel, setSelOne] = useState<string | null>(null)
  const [multi, setMulti] = useState<string[]>([])
  const setSel = (p: string | null): void => {
    setSelOne(p)
    setMulti(p ? [p] : [])
  }
  const cfg = useStore((s) => s.cfg)
  const tabs = useStore((s) => s.tabs)
  const [scope, setScopeState] = useState<'project' | 'changed' | 'tests' | 'open'>(() => (localStorage.getItem(`pytechie.scope:${project.root}`) as 'project' | null) ?? 'project')
  const setScope = (v: typeof scope): void => {
    setScopeState(v)
    localStorage.setItem(`pytechie.scope:${project.root}`, v)
  }
  const [autoscroll, setAutoscroll] = useState(() => localStorage.getItem('pytechie.autoscrollFromSource') === '1')
  const [compact, setCompact] = useState(() => localStorage.getItem('pytechie.compactPackages') !== '0')
  const [nesting, setNesting] = useState(() => localStorage.getItem('pytechie.fileNesting') !== '0')
  const loading = useRef(new Set<string>())
  const [allFiles, setAllFiles] = useState<string[]>([])
  const [scratchDir, setScratchDir] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  const sitePackages = interpreter ? (interpreter.sitePackages ?? joinPath(interpreter.prefix, 'lib', `python${interpreter.version.split('.').slice(0, 2).join('.')}`, 'site-packages')) : ''

  const load = useCallback(async (dir: string) => {
    try {
      const list = await invoke<FileEntry[]>('fs:readDir', dir)
      setChildren((c) => ({ ...c, [dir]: list }))
    } catch {
      setChildren((c) => ({ ...c, [dir]: [] }))
    }
  }, [])

  useEffect(() => {
    void invoke<{ userData: string }>('app:info').then((i) => setScratchDir(joinPath(i.userData, 'scratches')))
  }, [])

  useEffect(() => {
    void load(project.root)
    for (const d of expanded) if (d !== project.root) void load(d)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.root])

  useEffect(() => {
    localStorage.setItem(`pytechie.expanded:${project.root}`, JSON.stringify([...expanded]))
  }, [expanded, project.root])

  useEffect(() => {
    const onChange = (e: Event): void => {
      const dirs = new Set(((e as CustomEvent).detail as string[]).map(dirname))
      for (const d of dirs) if (d === project.root || expanded.has(d)) void load(d)
    }
    const onReveal = (e: Event): void => void reveal((e as CustomEvent).detail as string)
    window.addEventListener('pytechie:fsChanged', onChange)
    window.addEventListener('pytechie:reveal', onReveal)
    return () => {
      window.removeEventListener('pytechie:fsChanged', onChange)
      window.removeEventListener('pytechie:reveal', onReveal)
    }
  })

  const reveal = async (path: string): Promise<void> => {
    if (!path.startsWith(project.root)) return
    const parts = relPath(project.root, path).split('/')
    const next = withRoot()
    let cur = project.root
    for (const p of parts.slice(0, -1)) {
      cur = joinPath(cur, p)
      next.add(cur)
      if (!children[cur]) await load(cur)
    }
    setExpanded(next)
    setSel(path)
    setTimeout(() => ref.current?.querySelector('.tree-row.sel')?.scrollIntoView({ block: 'nearest' }), 50)
  }

  const gitMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const f of git.files) {
      const code = f.index === '?' ? 'Q' : f.worktree === 'D' || f.index === 'D' ? 'D' : f.index === 'A' ? 'A' : 'M'
      const abs = joinPath(project.root, f.path)
      m.set(abs, code)
      let d = dirname(abs)
      while (d.startsWith(project.root) && d !== project.root) {
        if (!m.has(d)) m.set(d, 'M')
        d = dirname(d)
      }
    }
    return m
  }, [git.files, project.root])

  // an empty set means "root open"; make that explicit before adding to it, or the root would collapse
  const withRoot = (): Set<string> => new Set(expanded.size ? expanded : [project.root])
  const toggle = (dir: string): void => {
    const next = withRoot()
    if (next.has(dir)) next.delete(dir)
    else {
      next.add(dir)
      if (!children[dir] && !dir.startsWith('nest:')) void load(dir)
    }
    setExpanded(next)
  }

  const fileMenu = (e: React.MouseEvent, entry: FileEntry): void => {
    const dir = entry.isDir ? entry.path : dirname(entry.path)
    const isPy = entry.path.endsWith('.py')
    showMenu(e, [
      { label: 'New Python File…', icon: <FilePlus size={14} />, run: () => openDialog('prompt', { kind: 'newFile', dir, ext: '.py' }) },
      { label: 'New File…', icon: <FilePlus size={14} />, run: () => openDialog('prompt', { kind: 'newFile', dir }) },
      { label: 'New Jupyter Notebook…', icon: <NotebookPen size={14} />, run: () => openDialog('prompt', { kind: 'newFile', dir, ext: '.ipynb' }) },
      { label: 'New Directory…', icon: <FolderPlus size={14} />, run: () => openDialog('prompt', { kind: 'newDir', dir }) },
      { label: 'New Python Package…', icon: <FolderPlus size={14} />, run: () => void newPythonPackage(dir) },
      'sep',
      ...(isPy
        ? ([
            { label: `Run '${entry.name}'`, icon: <Play size={14} className="ok" />, keys: '⌃⇧R', run: () => void run(fileConfig(entry.path)) },
            { label: `Debug '${entry.name}'`, icon: <Bug size={14} className="err" />, run: () => void run(fileConfig(entry.path), true) },
            { label: `Run '${entry.name}' with Coverage`, run: () => void run(fileConfig(entry.path), false, 0, { coverage: true }) },
            { label: `Run '${entry.name}' in Python Console`, run: () => void import('./PythonTools').then((m) => (showTool('console'), m.runFileInConsole(entry.path))) },
            { label: 'Show Class Diagram', keys: '⌥⇧⌘U', run: () => void import('../DiagramView').then((m) => m.showClassDiagram([entry.path], entry.name)) },
            ...(entry.name !== '__init__.py' ? ([{ label: 'Convert to Python Package', run: () => void convertToPackage(entry.path) }] as const) : []),
            'sep'
          ] as const)
        : []),
      ...(entry.path.endsWith('.feature')
        ? ([{ label: `Run '${entry.name}'`, icon: <Play size={14} className="ok" />, run: () => void import('../../monaco/gherkin').then((m) => m.runFeature(entry.path)) }, 'sep'] as const)
        : []),
      ...(entry.isDir
        ? ([
            { label: 'Show Class Diagram', run: () => void import('../DiagramView').then((m) => m.showClassDiagram([entry.path], entry.name)) },
            { label: `Run pytest in '${entry.name}'`, icon: <FlaskConical size={14} />, run: () => void run({ id: `dir:${entry.path}`, name: `pytest in ${entry.name}`, type: 'pytest', target: relPath(project.root, entry.path), args: '', env: {}, cwd: '' }) },
            ...(entry.path !== project.root && (!children[entry.path] || children[entry.path].some((c) => c.name === '__init__.py')) ? ([{ label: 'Convert to Python Module', run: () => void convertToModule(entry.path) }] as const) : []),
            ...(entry.path === project.root ? ([{ label: 'Clean Python Compiled Files', run: () => void cleanCompiled() }] as const) : []),
            'sep'
          ] as const)
        : []),
      { label: 'Rename…', icon: <Pencil size={14} />, keys: '⇧F6', run: () => openDialog('prompt', { kind: 'rename', path: entry.path }) },
      { label: 'Copy Absolute Path', icon: <Copy size={14} />, keys: '⇧⌘C', run: () => void navigator.clipboard.writeText(entry.path) },
      { label: 'Copy Path From Content Root', run: () => void navigator.clipboard.writeText(relPath(project.root, entry.path)) },
      { label: 'Copy File Name', run: () => void navigator.clipboard.writeText(entry.name) },
      ...(isPy || (entry.isDir && entry.path !== project.root) ? ([{ label: 'Copy Python Reference', run: () => void navigator.clipboard.writeText(moduleRef(entry.path)) }] as const) : []),
      'sep',
      ...(multi.length === 2 && multi.includes(entry.path) ? ([{ label: 'Compare Files', icon: <FileDiff size={14} />, keys: '⌘D', run: () => void compareFiles(multi[0], multi[1]) }] as const) : []),
      ...(!entry.isDir && currentFile() && currentFile() !== entry.path ? ([{ label: `Compare with Editor (${basename(currentFile()!)})`, icon: <FileDiff size={14} />, run: () => void compareWithEditor(entry.path) }] as const) : []),
      { label: 'Show Local History', icon: <History size={14} />, run: () => showHistory(entry) },
      ...(deployServer() && !entry.path.startsWith('ext:') && !entry.path.startsWith('scratch:')
        ? ([
            'sep',
            { label: `Upload to ${deployServer()!.name}`, run: () => void uploadPaths([entry.path]) },
            { label: `Download from ${deployServer()!.name}`, disabled: entry.path === project.root, run: () => void downloadRemote(`${deployServer()!.root.replace(/\/$/, '')}/${relPath(project.root, entry.path)}`) },
            ...(!entry.isDir ? ([{ label: 'Compare with Deployed Version', run: () => void compareDeployed(entry.path) }] as const) : [])
          ] as const)
        : []),
      ...(entry.isDir && entry.path !== project.root
        ? ([
            'sep',
            ...(roleOf(entry.path) !== 'source' ? ([{ label: 'Mark Directory as Sources Root', run: () => void mark(entry.path, 'source') }] as const) : []),
            ...(roleOf(entry.path) !== 'test' ? ([{ label: 'Mark Directory as Test Sources Root', run: () => void mark(entry.path, 'test') }] as const) : []),
            ...(roleOf(entry.path) !== 'excluded' ? ([{ label: 'Mark Directory as Excluded', run: () => void mark(entry.path, 'excluded') }] as const) : []),
            ...(roleOf(entry.path) ? ([{ label: 'Unmark Directory', run: () => void mark(entry.path, null) }] as const) : [])
          ] as const)
        : []),
      'sep',
      { label: 'Reveal in Finder', icon: <FolderSearch size={14} />, run: () => void invoke('shell:reveal', entry.path) },
      { label: 'Open in Terminal', icon: <SquareTerminal size={14} />, run: () => (showTool('terminal'), window.dispatchEvent(new CustomEvent('pytechie:terminalRun', { detail: `cd "${dir}"` }))) },
      ...(entry.isDir ? ([{ label: 'Open in New Window', run: () => void invoke('window:new', entry.path) }] as const) : []),
      'sep',
      {
        label: 'Delete…',
        icon: <Trash2 size={14} />,
        run: async () => {
          const ok = (await invoke<number>('dialog:confirm', `Move "${entry.name}" to the Trash?`, entry.path, ['Move to Trash', 'Cancel'])) === 0
          if (!ok) return
          try {
            await invoke('fs:trash', entry.path)
            void load(dirname(entry.path))
          } catch (err) {
            notify('error', 'Delete failed', errorText(err))
          }
        }
      }
    ])
  }

  // Compact Middle Packages: a directory whose only entry is a directory shows as one row (a/b/c)
  const compactEntry = (e: FileEntry): FileEntry => {
    if (!compact || !e.isDir) return e
    let cur = e
    let name = e.name
    for (let i = 0; i < 32; i++) {
      const kids = children[cur.path]
      if (!kids || kids.length !== 1 || !kids[0].isDir) break
      cur = kids[0]
      name = `${name}/${cur.name}`
    }
    return cur === e ? e : { ...cur, name }
  }
  const rows: Array<{ entry: FileEntry; depth: number; readonly?: boolean; nestKids?: number }> = []
  const walk = (dir: string, depth: number, readonly = false): void => {
    const list = children[dir] ?? []
    const nest = nesting ? nestFiles(list) : null
    for (const raw of list) {
      if (nest?.nested.has(raw.path)) continue
      const e = compactEntry(raw)
      const kids = nest?.byParent.get(raw.path)
      rows.push({ entry: e, depth, readonly, nestKids: kids?.length })
      if (e.isDir && expanded.has(e.path)) walk(e.path, depth + 1, readonly)
      else if (kids && expanded.has(`nest:${raw.path}`)) for (const c of kids) rows.push({ entry: c, depth: depth + 1, readonly })
    }
  }
  const rootEntry: FileEntry = { name: project.name, path: project.root, isDir: true }
  // compacting needs to know what a visible directory contains: load it ahead (once)
  useEffect(() => {
    if (!compact) return
    for (const r of rows)
      if (r.entry.isDir && !r.readonly && !children[r.entry.path] && !loading.current.has(r.entry.path) && !EXCLUDED.has(r.entry.name.split('/').pop() ?? '')) {
        loading.current.add(r.entry.path)
        void load(r.entry.path)
      }
  })
  rows.push({ entry: rootEntry, depth: 0 })
  if (expanded.has(project.root) || !expanded.size) walk(project.root, 1)
  const extRoot: FileEntry = { name: 'External Libraries', path: `ext:${sitePackages}`, isDir: true }
  const scratchRoot: FileEntry = { name: 'Scratches', path: `scratch:${scratchDir}`, isDir: true }

  const activePath = useStore((s) => s.tabs.find((t) => t.id === s.activeTab)?.path)
  void activeTab
  useEffect(() => {
    // "Always Select Opened File"
    if (autoscroll && activePath && scope === 'project') void reveal(activePath)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, autoscroll])
  useEffect(() => {
    if (scope === 'tests') void invoke<string[]>('fs:listFiles', project.root).then(setAllFiles).catch(() => setAllFiles([]))
  }, [scope, project.root])

  const rel = (p: string): string => relPath(project.root, p)
  const roleOf = (p: string): 'source' | 'test' | 'excluded' | null => {
    const r = rel(p)
    if ((cfg.excluded ?? []).includes(r)) return 'excluded'
    if ((cfg.sourceRoots ?? []).includes(r)) return 'source'
    if ((cfg.testRoots ?? []).includes(r)) return 'test'
    return null
  }
  const mark = async (p: string, role: 'source' | 'test' | 'excluded' | null): Promise<void> => {
    const r = rel(p)
    const without = (l?: string[]): string[] => (l ?? []).filter((x) => x !== r)
    await updateProjectCfg({
      sourceRoots: role === 'source' ? [...without(cfg.sourceRoots), r] : without(cfg.sourceRoots),
      testRoots: role === 'test' ? [...without(cfg.testRoots), r] : without(cfg.testRoots),
      excluded: role === 'excluded' ? [...without(cfg.excluded), r] : without(cfg.excluded)
    })
  }
  const moduleRef = (p: string): string => {
    const base = [...(cfg.sourceRoots ?? [])].map((s) => joinPath(project.root, s)).find((s) => p.startsWith(`${s}/`)) ?? project.root
    return relPath(base, p).replace(/\.py$/, '').replace(/\/__init__$/, '').split('/').join('.')
  }
  const compareFiles = async (a: string, b: string): Promise<void> => {
    try {
      const [ta, tb] = await Promise.all([invoke<string>('fs:readFile', a), invoke<string>('fs:readFile', b)])
      openVirtualTab('diff', `${basename(a)} ↔ ${basename(b)}`, { path: b, original: ta, modified: tb, label: `${rel(a)} ↔ ${rel(b)}` }, `cmp:${a}:${b}`)
    } catch (err) {
      notify('error', 'Compare Files', errorText(err))
    }
  }
  const compareWithEditor = async (a: string): Promise<void> => {
    const cur = currentFile()
    if (!cur) return
    const ta = await invoke<string>('fs:readFile', a)
    openVirtualTab('diff', `${basename(a)} ↔ ${basename(cur)}`, { path: cur, original: ta, label: `${rel(a)} ↔ ${rel(cur)} (editor)` }, `cmpe:${a}:${cur}`)
  }
  const showHistory = (entry: FileEntry): void => {
    if (entry.isDir) {
      showTool('history')
      setTimeout(() => window.dispatchEvent(new CustomEvent('pytechie:historyDir', { detail: entry.path })), 50)
    } else void openFile(entry.path).then(() => showTool('history'))
  }

  const renderRow = (entry: FileEntry, depth: number, opts: { readonly?: boolean; icon?: JSX.Element; meta?: string; nestKids?: number } = {}): JSX.Element => {
    const open = expanded.has(entry.path) || (entry.path === project.root && !expanded.size)
    const nestOpen = expanded.has(`nest:${entry.path}`)
    const g = gitMap.get(entry.path)
    const role = entry.isDir ? roleOf(entry.path) : null
    return (
      <div
        key={entry.path}
        className={`tree-row${multi.includes(entry.path) ? ' sel' : ''}${EXCLUDED.has(entry.name) || role === 'excluded' ? ' excluded' : ''}${g ? ` git-${g}` : ''}${role ? ` root-${role}` : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        onClick={(e) => {
          if (e.metaKey) {
            // ⌘-click adds to the selection (Compare Files)
            setMulti((m) => (m.includes(entry.path) ? m.filter((x) => x !== entry.path) : [...m, entry.path].slice(-2)))
            setSelOne(entry.path)
            return
          }
          setSel(entry.path)
          if (entry.isDir) {
            if (entry.path.startsWith('ext:') || entry.path.startsWith('scratch:')) {
              const real = entry.path.replace(/^(ext|scratch):/, '')
              toggle(entry.path)
              if (!children[real]) void load(real)
            } else toggle(entry.path)
          } else void openFile(entry.path, { preview: true })
        }}
        onDoubleClick={() => !entry.isDir && void openFile(entry.path)}
        onContextMenu={(e) => !opts.readonly && fileMenu(e, entry)}
        title={entry.path}
      >
        {entry.isDir ? (
          <Twisty open={open} />
        ) : opts.nestKids ? (
          <span className="nest-toggle" title="Show nested files" onClick={(e) => (e.stopPropagation(), toggle(`nest:${entry.path}`))}><Twisty open={nestOpen} /></span>
        ) : (
          <span className="twisty" />
        )}
        {opts.icon ?? <FileIcon path={entry.path} isDir={entry.isDir} open={open} />}
        <span className="name" style={{ fontWeight: depth === 0 ? 600 : undefined, color: activePath === entry.path ? 'var(--accent)' : undefined }}>{entry.name}</span>
        {(opts.meta || depth === 0 || role) && <span className="meta">{opts.meta ?? (role ? { source: 'sources root', test: 'test sources root', excluded: 'excluded' }[role] : project.root.replace(/^\/Users\/[^/]+/, '~'))}</span>}
      </div>
    )
  }

  const subtree = (realDir: string, depth: number): JSX.Element[] => {
    const out: JSX.Element[] = []
    const w = (dir: string, d: number): void => {
      for (const e of children[dir] ?? []) {
        out.push(renderRow(e, d, { readonly: true }))
        if (e.isDir && expanded.has(e.path)) w(e.path, d + 1)
      }
    }
    w(realDir, depth)
    return out
  }

  return (
    <>
      <PanelHead>
        <button className="icon-btn sm" title="New File" onClick={() => openDialog('prompt', { kind: 'newFile', dir: sel && children[sel] ? sel : project.root })}><FilePlus size={14} /></button>
        <button className="icon-btn sm" title="New Directory" onClick={() => openDialog('prompt', { kind: 'newDir', dir: sel && children[sel] ? sel : project.root })}><FolderPlus size={14} /></button>
        <button className="icon-btn sm" title="Locate opened file" onClick={() => { const f = currentFile(); if (f) void reveal(f) }}><Crosshair size={14} /></button>
        <button className="icon-btn sm" title="Collapse all" onClick={() => setExpanded(new Set([project.root]))}><ChevronsDownUp size={14} /></button>
        <button className="icon-btn sm" title="Refresh" onClick={() => { void load(project.root); expanded.forEach((d) => void load(d)) }}><RefreshCw size={13} /></button>
        <button className="icon-btn sm" title="Options" onClick={(e) => showMenu(e, [
          { label: 'Always Select Opened File', icon: autoscroll ? <Check size={13} /> : undefined, run: () => { localStorage.setItem('pytechie.autoscrollFromSource', autoscroll ? '0' : '1'); setAutoscroll(!autoscroll) } },
          'sep',
          { label: 'Compact Middle Packages', icon: compact ? <Check size={13} /> : undefined, run: () => { localStorage.setItem('pytechie.compactPackages', compact ? '0' : '1'); setCompact(!compact) } },
          { label: 'File Nesting', icon: nesting ? <Check size={13} /> : undefined, run: () => { localStorage.setItem('pytechie.fileNesting', nesting ? '0' : '1'); setNesting(!nesting) } }
        ])}><Settings2 size={13} /></button>
      </PanelHead>
      <div className="project-scope">
        <select className="input slim" title="Scope" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
          <option value="project">Project</option>
          <option value="changed">Changed Files</option>
          <option value="tests">Tests</option>
          <option value="open">Open Files</option>
        </select>
      </div>
      {scope !== 'project' ? (
        <div className="panel-body tree">
          {(() => {
            const isTest = (p: string): boolean => /(^|\/)(test_[^/]*\.py|[^/]*_test\.py|conftest\.py)$/.test(p) || (cfg.testRoots ?? []).some((r) => rel(p).startsWith(`${r}/`))
            const list =
              scope === 'changed' ? git.files.map((f) => joinPath(project.root, f.path)) :
              scope === 'tests' ? allFiles.filter(isTest) :
              [...new Set(tabs.filter((t) => t.kind === 'code' || t.kind === 'notebook').map((t) => t.path))]
            if (!list.length) return <Empty title={{ changed: 'No changed files', tests: 'No test files found', open: 'No open files' }[scope]} />
            const groups = new Map<string, string[]>()
            for (const p of list) groups.set(dirname(rel(p)) === rel(p) ? '' : dirname(rel(p)), [...(groups.get(dirname(rel(p)) === rel(p) ? '' : dirname(rel(p))) ?? []), p])
            return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([dir, files]) => (
              <div key={dir}>
                {dir && dir !== '.' && <div className="tree-row" style={{ paddingLeft: 8 }}><FileIcon path={dir} isDir open /><span className="name faint">{dir}</span><span className="meta">{files.length}</span></div>}
                {files.map((p) => (
                  <div key={p} className={`tree-row${sel === p ? ' sel' : ''}${gitMap.get(p) ? ` git-${gitMap.get(p)}` : ''}`} style={{ paddingLeft: dir && dir !== '.' ? 26 : 10 }} title={p}
                    onClick={() => { setSel(p); void openFile(p, { preview: true }) }} onDoubleClick={() => void openFile(p)} onContextMenu={(e) => fileMenu(e, { name: basename(p), path: p, isDir: false })}>
                    <FileIcon path={p} />
                    <span className="name">{basename(p)}</span>
                  </div>
                ))}
              </div>
            ))
          })()}
        </div>
      ) : (
      <div className="panel-body tree" ref={ref} tabIndex={0}>
        {rows.map(({ entry, depth, nestKids }) => renderRow(entry, depth, { nestKids }))}
        {sitePackages && renderRow(extRoot, 0, { readonly: true, icon: <Library size={15} style={{ color: 'var(--accent-2)' }} />, meta: interpreter?.label })}
        {sitePackages && expanded.has(extRoot.path) && subtree(sitePackages, 1)}
        {scratchDir && renderRow(scratchRoot, 0, { readonly: true, icon: <StickyNote size={15} style={{ color: 'var(--warn)' }} />, meta: ' ' })}
        {scratchDir && expanded.has(scratchRoot.path) && subtree(scratchDir, 1)}
      </div>
      )}
    </>
  )
}

// =================================================================================== Structure
const KIND_BADGE: Record<string, [string, string]> = { class: ['C', '#e9b44c'], function: ['f', '#82aaff'], method: ['m', '#c792ea'], property: ['p', '#4fc38a'], field: ['f', '#f78c6c'], variable: ['v', '#89ddff'] }

export function StructureView(): JSX.Element {
  const file = useStore((s) => s.tabs.find((t) => t.id === s.activeTab)?.path)
  const outline = useStore((s) => (file ? s.outlines[file] : undefined))
  const line = useStore((s) => s.cursor.line)
  const [q, setQ] = useState('')
  const [opt, setOptState] = useState(() => {
    try {
      return { sort: false, fields: true, nonPublic: true, autoscroll: true, inherited: false, ...JSON.parse(localStorage.getItem('pytechie.structure') || '{}') } as { sort: boolean; fields: boolean; nonPublic: boolean; autoscroll: boolean; inherited: boolean }
    } catch {
      return { sort: false, fields: true, nonPublic: true, autoscroll: true, inherited: false }
    }
  })
  const setOpt = (p: Partial<typeof opt>): void => setOptState((o) => {
    const n = { ...o, ...p }
    localStorage.setItem('pytechie.structure', JSON.stringify(n))
    return n
  })
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const body = useRef<HTMLDivElement>(null)
  // "Show Inherited": members of base classes (resolved by jedi, across modules), per `Class@line`
  type Inherited = { name: string; kind: string; from: string; path: string | null; line: number; column: number }
  const [inherited, setInherited] = useState<Record<string, Inherited[]>>({})
  useEffect(() => {
    if (!opt.inherited || !file?.endsWith('.py')) return setInherited({})
    const model = modelFor(file)
    if (!model) return
    const s = getState()
    let live = true
    void invoke<Record<string, Inherited[]>>('insight:request', 'inherited', { source: model.getValue(), path: file, root: s.project?.root, python: s.interpreter?.path })
      .then((r) => live && setInherited(r ?? {}))
      .catch(() => live && setInherited({}))
    return () => {
      live = false
    }
  }, [opt.inherited, file, outline])
  useEffect(() => {
    // "Autoscroll from Source": keep the symbol under the caret visible
    if (opt.autoscroll) body.current?.querySelector('.tree-row.sel')?.scrollIntoView({ block: 'nearest' })
  }, [line, opt.autoscroll, file])
  if (file?.endsWith('.ipynb')) return <NotebookStructure path={file} />
  if (!file || !file.endsWith('.py')) return (<><PanelHead /><Empty title="Structure is available for Python files and notebooks" /></>)
  const key = (it: OutlineItem): string => `${it.name}:${it.line}`
  const shown = (it: Pick<OutlineItem, 'kind' | 'name'>): boolean => (opt.fields || !['field', 'variable'].includes(it.kind)) && (opt.nonPublic || !/^_(?!_.*__$)/.test(it.name))
  const match = (it: OutlineItem): boolean => shown(it) && (!q || it.name.toLowerCase().includes(q.toLowerCase()) || it.children.some(match))
  const all = (items: OutlineItem[]): string[] => items.flatMap((i) => (i.children.length ? [key(i), ...all(i.children)] : []))
  const render = (items: OutlineItem[], depth: number): JSX.Element[] => {
    const list = items.filter(match)
    if (opt.sort) list.sort((a, b) => a.name.localeCompare(b.name))
    return list.flatMap((it) => {
      const [b, color] = KIND_BADGE[it.kind] ?? ['•', 'var(--text-dim)']
      const active = line >= it.line && line <= it.endLine && !it.children.some((c) => line >= c.line && line <= c.endLine)
      const kids = it.children.filter(match)
      const open = !!q || !collapsed.has(key(it))
      const inh = it.kind === 'class' && opt.inherited ? (inherited[`${it.name}@${it.line}`] ?? []).filter(shown) : []
      return [
        <div key={key(it)} className={`tree-row${active ? ' sel' : ''}`} style={{ paddingLeft: 4 + depth * 16 }} onClick={() => void openFile(file, { line: it.line, column: it.column + 1 })}>
          {kids.length ? <span onClick={(e) => { e.stopPropagation(); setCollapsed((c) => { const n = new Set(c); if (n.has(key(it))) n.delete(key(it)); else n.add(key(it)); return n }) }}><Twisty open={open} /></span> : <span className="twisty" />}
          <span style={{ width: 16, height: 16, borderRadius: 4, display: 'grid', placeItems: 'center', fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${color} 18%, transparent)`, color, flexShrink: 0 }}>{b}</span>
          <span className="name" style={{ opacity: it.name.startsWith('_') && !it.name.endsWith('__') ? 0.75 : 1 }}>{it.name}</span>
          {it.detail && <span className="meta">{it.detail}</span>}
        </div>,
        ...(open ? render(it.children, depth + 1) : []),
        ...(open
          ? inh.map((m) => {
              const [mb, mc] = KIND_BADGE[m.kind] ?? ['•', 'var(--text-dim)']
              return (
                <div key={`inh:${key(it)}:${m.from}.${m.name}`} className="tree-row inherited-member" style={{ paddingLeft: 4 + (depth + 1) * 16 }} title={`Inherited from ${m.from}${m.path ? `\n${m.path}:${m.line}` : ''}`} onClick={() => m.path && void openFile(m.path, { line: m.line, column: m.column + 1 })}>
                  <span className="twisty" />
                  <span style={{ width: 16, height: 16, borderRadius: 4, display: 'grid', placeItems: 'center', fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${mc} 12%, transparent)`, color: mc, flexShrink: 0, opacity: 0.7 }}>{mb}</span>
                  <span className="name">{m.name}</span>
                  <span className="meta">↑ {m.from}</span>
                </div>
              )
            })
          : [])
      ]
    })
  }
  const check = (on: boolean): JSX.Element | undefined => (on ? <Check size={13} /> : undefined)
  return (
    <>
      <PanelHead>
        <input className="input" placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} style={{ height: 24, width: 110 }} />
        <button className={`icon-btn sm${opt.sort ? ' active' : ''}`} title="Sort Alphabetically" onClick={() => setOpt({ sort: !opt.sort })}><span style={{ fontSize: 10, fontWeight: 700 }}>A↓</span></button>
        <button className="icon-btn sm" title="Expand All" onClick={() => setCollapsed(new Set())}><ChevronsUpDown size={13} /></button>
        <button className="icon-btn sm" title="Collapse All" onClick={() => setCollapsed(new Set(all(outline?.items ?? [])))}><ChevronsDownUp size={13} /></button>
        <button className="icon-btn sm" title="View Options" onClick={(e) => showMenu(e, [
          { label: 'Show Fields', icon: check(opt.fields), run: () => setOpt({ fields: !opt.fields }) },
          { label: 'Show Non-Public', icon: check(opt.nonPublic), run: () => setOpt({ nonPublic: !opt.nonPublic }) },
          { label: 'Show Inherited', icon: check(opt.inherited), run: () => setOpt({ inherited: !opt.inherited }) },
          { label: 'Sort Alphabetically', icon: check(opt.sort), run: () => setOpt({ sort: !opt.sort }) },
          'sep',
          { label: 'Autoscroll from Source', icon: check(opt.autoscroll), run: () => setOpt({ autoscroll: !opt.autoscroll }) }
        ])}><Settings2 size={13} /></button>
      </PanelHead>
      <div className="panel-body tree" ref={body}>
        {outline?.error && <div className="list-row err"><CircleAlert size={14} /> Line {outline.error.line}: {outline.error.message}</div>}
        {outline?.items.length ? render(outline.items, 0) : <Empty title="No symbols" />}
      </div>
    </>
  )
}

function NotebookStructure({ path }: { path: string }): JSX.Element {
  const outline = useNbOutline((s) => s[path])
  const [showCode, setShowCode] = useState(true)
  const items = (outline ?? []).filter((o) => showCode || o.kind === 'heading')
  const minLevel = Math.min(6, ...items.filter((i) => i.kind === 'heading').map((i) => i.level))
  let lastHeading = minLevel - 1
  return (
    <>
      <PanelHead>
        <label className="check row" style={{ gap: 5, fontSize: 12 }}><input type="checkbox" checked={showCode} onChange={(e) => setShowCode(e.target.checked)} /> Code cells</label>
      </PanelHead>
      <div className="panel-body tree">
        {!items.length && <Empty title="Add markdown headings (# Title) to outline the notebook" />}
        {items.map((o, i) => {
          if (o.kind === 'heading') lastHeading = o.level
          const depth = o.kind === 'heading' ? o.level - minLevel : lastHeading - minLevel + 1
          return (
            <div key={i} className="tree-row nb-outline" style={{ paddingLeft: 10 + Math.max(0, depth) * 14 }} onClick={() => revealCell(path, o.index)}>
              {o.kind === 'heading' ? <span className="nb-h">H{o.level}</span> : <span className="nb-c">{'{}'}</span>}
              <span className={`name${o.kind === 'code' ? ' mono' : ''}`} style={{ fontWeight: o.kind === 'heading' && o.level <= 2 ? 600 : 400 }}>{o.title}</span>
            </div>
          )
        })}
      </div>
    </>
  )
}

// =================================================================================== Bookmarks
export const MNEMONICS = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ']

/** Add or edit the bookmark at path:line — mnemonic, description and list. A mnemonic moves if it was used elsewhere. */
export async function editBookmark(path: string, line: number): Promise<void> {
  const { askForm } = await import('../dialogs/Ask')
  const list = getState().cfg.bookmarks
  const root = getState().project?.root ?? ''
  const cur = list.find((b) => b.path === path && b.line === line)
  const used = new Map(list.filter((b) => b !== cur && b.mnemonic).map((b) => [b.mnemonic!, b]))
  const groups = [...new Set(list.map((b) => b.group).filter(Boolean))]
  const r = await askForm({
    title: cur ? 'Edit Bookmark' : 'Add Bookmark',
    message: `${relPath(root, path)}:${line}`,
    okLabel: cur ? 'Save' : 'Add',
    fields: [
      { key: 'mnemonic', label: 'Mnemonic', type: 'select', value: cur?.mnemonic ?? '', options: [{ value: '', label: '(none)' }, ...MNEMONICS.map((m) => ({ value: m, label: used.has(m) ? `${m}  (moves from ${basename(used.get(m)!.path)}:${used.get(m)!.line})` : m }))] },
      { key: 'description', label: 'Description', value: cur?.description ?? '' },
      { key: 'group', label: groups.length ? `List (${groups.join(', ')})` : 'List', value: cur?.group ?? '', placeholder: 'Bookmarks' }
    ]
  })
  if (!r) return
  const next: BookmarkT = { path, line }
  if (r.mnemonic) next.mnemonic = String(r.mnemonic)
  if (String(r.description ?? '').trim()) next.description = String(r.description).trim()
  if (String(r.group ?? '').trim()) next.group = String(r.group).trim()
  await updateProjectCfg({ bookmarks: [...list.filter((b) => b !== cur).map((b) => (next.mnemonic && b.mnemonic === next.mnemonic ? { ...b, mnemonic: undefined } : b)), next] })
}

export function BookmarksView(): JSX.Element {
  const bookmarks = useStore((s) => s.cfg.bookmarks)
  const root = useStore((s) => s.project?.root ?? '')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const groups = new Map<string, BookmarkT[]>()
  for (const b of bookmarks) groups.set(b.group ?? '', [...(groups.get(b.group ?? '') ?? []), b])
  const ordered = [...groups.entries()].sort((a, b) => (a[0] === '' ? -1 : b[0] === '' ? 1 : a[0].localeCompare(b[0])))
  const save = (list: BookmarkT[]): Promise<void> => updateProjectCfg({ bookmarks: list })
  const renameGroup = async (g: string): Promise<void> => {
    const { askText } = await import('../dialogs/Ask')
    const v = await askText('Rename Bookmark List', 'Name', g)
    if (v === null) return
    await save(bookmarks.map((b) => ((b.group ?? '') === g ? { ...b, group: v || undefined } : b)))
  }
  const rowMenu = (e: React.MouseEvent, b: BookmarkT): void =>
    showMenu(e, [
      { label: 'Edit Bookmark…', run: () => void editBookmark(b.path, b.line) },
      { label: 'Copy Location', icon: <Copy size={14} />, run: () => void navigator.clipboard.writeText(`${relPath(root, b.path)}:${b.line}`) },
      'sep',
      { label: 'Delete Bookmark', icon: <Trash2 size={14} />, run: () => void save(bookmarks.filter((x) => x !== b)) }
    ])
  const groupMenu = (e: React.MouseEvent, g: string): void =>
    showMenu(e, [
      { label: 'Rename List…', disabled: !g, run: () => void renameGroup(g) },
      { label: 'Move Bookmarks to Default List', disabled: !g, run: () => void save(bookmarks.map((b) => ((b.group ?? '') === g ? { ...b, group: undefined } : b))) },
      'sep',
      { label: 'Delete List and Its Bookmarks', run: () => void save(bookmarks.filter((b) => (b.group ?? '') !== g)) }
    ])
  return (
    <>
      <PanelHead>
        <button className="icon-btn sm" title="Bookmark Line with Mnemonic… (⌥F3)" onClick={() => void executeCommand('bookmark.mnemonic')}><Bookmark size={13} /></button>
      </PanelHead>
      <div className="panel-body">
        {bookmarks.length === 0 ? (
          <Empty icon={<Bookmark size={22} />} title="No bookmarks yet">
            <span className="faint">F3 bookmarks the current line, ⌥F3 adds a mnemonic (⌃digit jumps to it), a description and a list.</span>
          </Empty>
        ) : (
          ordered.map(([g, list]) => (
            <div key={g || '(default)'}>
              <div className="section-title bookmark-group" onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(g)) n.delete(g); else n.add(g); return n })} onContextMenu={(e) => groupMenu(e, g)}>
                <Twisty open={!collapsed.has(g)} /> <span className="grow">{g || 'Bookmarks'}</span> <span className="badge">{list.length}</span>
              </div>
              {!collapsed.has(g) &&
                list
                  .slice()
                  .sort((a, b) => (a.mnemonic ?? '~').localeCompare(b.mnemonic ?? '~') || a.path.localeCompare(b.path) || a.line - b.line)
                  .map((b) => (
                    <div key={`${b.path}:${b.line}`} className="list-row bookmark-row" style={{ paddingLeft: 26 }} onClick={() => void openFile(b.path, { line: b.line })} onDoubleClick={() => void editBookmark(b.path, b.line)} onContextMenu={(e) => rowMenu(e, b)}>
                      {b.mnemonic ? <span className="bookmark-mnemonic">{b.mnemonic}</span> : <Bookmark size={13} style={{ color: 'var(--accent-2)' }} />}
                      <span className="grow ellipsis">
                        {b.description ? <>{b.description} <span className="faint">{relPath(root, b.path)}:{b.line}</span></> : <>{relPath(root, b.path)}<span className="faint">:{b.line}</span></>}
                      </span>
                      <button className="icon-btn sm" title="Delete bookmark" onClick={(e) => (e.stopPropagation(), void save(bookmarks.filter((x) => x !== b)))}><X size={13} /></button>
                    </div>
                  ))}
            </div>
          ))
        )}
      </div>
    </>
  )
}

// ======================================================================================== TODO
type Hit = { path: string; line: number; column: number; text: string; length: number }

function groupByFile(hits: Hit[]): Array<[string, Hit[]]> {
  const m = new Map<string, Hit[]>()
  for (const h of hits) m.set(h.path, [...(m.get(h.path) ?? []), h])
  return [...m.entries()]
}

const DEFAULT_TODO = ['TODO', 'FIXME', 'XXX', 'HACK', 'BUG']

export function TodoView(): JSX.Element {
  const root = useStore((s) => s.project?.root ?? '')
  const git = useStore((s) => s.git)
  const file = useStore((s) => s.tabs.find((t) => t.id === s.activeTab && t.kind === 'code')?.path)
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [patterns, setPatterns] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('pytechie.todoPatterns') || 'null') ?? DEFAULT_TODO
    } catch {
      return DEFAULT_TODO
    }
  })
  const [scope, setScope] = useState<'project' | 'file' | 'changed'>('project')
  const [only, setOnly] = useState<string>('')
  const [byDir, setByDir] = useState(false)
  const scan = useCallback(() => void invoke<Hit[]>('fs:todos', root, patterns).then(setHits).catch(() => setHits([])), [root, patterns])
  useEffect(() => {
    scan()
    const t = setInterval(scan, 30000)
    return () => clearInterval(t)
  }, [scan])
  const changed = new Set(git.files.map((f) => joinPath(root, f.path)))
  const list = (hits ?? []).filter((h) => (scope === 'file' ? h.path === file : scope === 'changed' ? changed.has(h.path) : true) && (!only || new RegExp(`\\b${only}\\b`).test(h.text)))
  const groups = byDir
    ? [...list.reduce((m, h) => m.set(dirname(relPath(root, h.path)), [...(m.get(dirname(relPath(root, h.path))) ?? []), h]), new Map<string, Hit[]>()).entries()].map(([d, l]) => [joinPath(root, d), l] as [string, Hit[]])
    : groupByFile(list)
  const editPatterns = async (): Promise<void> => {
    const { askText } = await import('../dialogs/Ask')
    const v = await askText('TODO Patterns', 'Words that mark a TODO item, separated by commas', patterns.join(', '))
    if (v === null) return
    const next = v.split(',').map((x) => x.trim()).filter((x) => /^\w+$/.test(x))
    const use = next.length ? next : DEFAULT_TODO
    localStorage.setItem('pytechie.todoPatterns', JSON.stringify(use))
    setPatterns(use)
  }
  return (
    <>
      <PanelHead>
        <div className="subtabs">
          {(['project', 'file', 'changed'] as const).map((s) => (
            <span key={s} className={`subtab${scope === s ? ' on' : ''}`} onClick={() => setScope(s)}>{{ project: 'Project', file: 'Current File', changed: 'Changed Files' }[s]}</span>
          ))}
        </div>
        <span className="badge">{list.length}</span>
        <select className="input slim" title="Filter by pattern" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="">All patterns</option>
          {patterns.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <button className={`icon-btn sm${byDir ? ' active' : ''}`} title="Group by Directory" onClick={() => setByDir(!byDir)}><FolderSearch size={13} /></button>
        <button className="icon-btn sm" title="Edit TODO Patterns…" onClick={() => void editPatterns()}><Settings2 size={13} /></button>
        <button className="icon-btn sm" title="Rescan" onClick={scan}><RefreshCw size={13} /></button>
      </PanelHead>
      <div className="panel-body">
        {hits && list.length === 0 && <Empty title={scope === 'file' && !file ? 'Open a file to see its TODO items' : 'No TODO items found'} />}
        {groups.map(([path, items]) => (
          <div key={path}>
            <div className="list-row" style={{ fontWeight: 600 }}><FileIcon path={path} isDir={byDir} />{relPath(root, path) || '.'} <span className="badge">{items.length}</span></div>
            {items.map((h) => (
              <div key={`${h.path}:${h.line}`} className="list-row todo-row" style={{ paddingLeft: 34 }} onClick={() => void openFile(h.path, { line: h.line, column: h.column })}>
                <span className="faint mono" style={{ width: byDir ? 140 : 36, flexShrink: 0 }} title={h.path}>{byDir ? `${relPath(root, h.path).split('/').pop()}:${h.line}` : h.line}</span>
                <span className="ellipsis mono" style={{ color: /FIXME|BUG/.test(h.text) ? 'var(--danger)' : 'var(--info)' }}>{h.text}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}

// ==================================================================================== Problems
/** per-line suppression comment of each type checker (Ruff uses `# noqa`) */
const IGNORE_TAG: Record<string, string> = { mypy: 'type: ignore', pyright: 'pyright: ignore', ty: 'ty: ignore' }
export function ProblemsView(): JSX.Element {
  const file = useStore((s) => s.tabs.find((t) => t.id === s.activeTab)?.path)
  const ruffDiags = useStore((s) => (file ? s.diagnostics[file] : undefined))
  const typeDiags = useStore((s) => (file ? s.typeDiagnostics[file] : undefined))
  const diags = useMemo(() => [...(ruffDiags ?? []), ...(typeDiags ?? [])].sort((a, b) => a.line - b.line), [ruffDiags, typeDiags])
  const project = useStore((s) => s.projectProblems)
  const root = useStore((s) => s.project?.root ?? '')
  const [tab, setTab] = useState<'file' | 'project'>('file')
  const [busy, setBusy] = useState(false)
  const [sev, setSev] = useState({ error: true, warning: true, info: true })
  const [sortBy, setSortBy] = useState<'position' | 'severity'>('position')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const inspect = useCallback(async () => {
    setTab('project')
    setBusy(true)
    try {
      const s = getState()
      const checker = s.settings?.typeChecker ?? 'off'
      const [ruff, types] = await Promise.all([
        invoke<Array<Diagnostic & { path: string }>>('ruff:project', root, s.settings?.ruffSelect ?? ''),
        checker === 'off' ? Promise.resolve([]) : invoke<Array<Diagnostic & { path: string }>>('typecheck:run', checker, root, s.interpreter?.path ?? '', []).catch((e) => (notify('error', `${checker} failed`, errorText(e)), []))
      ])
      setState({ projectProblems: [...ruff, ...types] })
    } catch (e) {
      notify('error', 'Inspection failed', errorText(e))
    } finally {
      setBusy(false)
    }
  }, [root])
  useEffect(() => {
    const h = (): void => void inspect()
    window.addEventListener('pytechie:inspectProject', h)
    return () => window.removeEventListener('pytechie:inspectProject', h)
  }, [inspect])
  const sevIcon = (s: string): JSX.Element => (s === 'error' ? <CircleAlert size={14} className="err" /> : s === 'warning' ? <TriangleAlert size={14} className="warn" /> : <Info size={14} className="info" />)
  const all = tab === 'file' ? diags.map((d) => ({ ...d, path: file! })) : (project ?? [])
  const rank = { error: 0, warning: 1, info: 2 } as const
  const list = all.filter((d) => sev[d.severity]).sort((a, b) => (sortBy === 'severity' ? rank[a.severity] - rank[b.severity] : 0) || a.path.localeCompare(b.path) || a.line - b.line)
  const counts = { error: all.filter((d) => d.severity === 'error').length, warning: all.filter((d) => d.severity === 'warning').length, info: all.filter((d) => d.severity === 'info').length }

  type Problem = (typeof list)[number]
  const fixOne = async (d: Problem): Promise<void> => {
    try {
      const { ensureModel, applyFileText } = await import('../../services/editor')
      const model = await ensureModel(d.path)
      const fixed = await invoke<string>('ruff:fix', d.path, model.getValue(), d.code)
      if (fixed === model.getValue()) return void notify('info', `Ruff has no automatic fix for ${d.code} here`)
      await applyFileText(d.path, fixed)
      notify('success', `Fixed ${d.code} in ${relPath(root, d.path)}`, 'Undo with ⌘Z; save with ⌘S.')
    } catch (e) {
      notify('error', 'Quick fix failed', errorText(e))
    }
  }
  const suppress = async (d: Problem): Promise<void> => {
    const { ensureModel, applyFileText } = await import('../../services/editor')
    const model = await ensureModel(d.path)
    const lines = model.getValue().split('\n')
    const l = lines[d.line - 1] ?? ''
    const tag = IGNORE_TAG[d.source]
    lines[d.line - 1] = tag ? `${l}  # ${tag}[${d.code}]` : /#\s*noqa:/.test(l) ? `${l}, ${d.code}` : `${l}  # noqa: ${d.code}`
    await applyFileText(d.path, lines.join('\n'))
  }
  const menu = (e: React.MouseEvent, d: Problem): void =>
    showMenu(e, [
      { label: 'Jump to Source', run: () => void openFile(d.path, { line: d.line, column: d.column }) },
      { label: `Apply Fix for ${d.code ?? 'problem'}`, icon: <Wand2 size={14} />, disabled: !d.fixable || !d.code, run: () => void fixOne(d) },
      { label: IGNORE_TAG[d.source] ? `Suppress with # ${IGNORE_TAG[d.source]}[${d.code}]` : `Suppress with # noqa: ${d.code}`, disabled: !d.code, run: () => void suppress(d) },
      { label: 'Show Rule Documentation', disabled: !d.url, run: () => void invoke('shell:openExternal', d.url) },
      'sep',
      { label: 'Copy Problem Description', icon: <Copy size={14} />, run: () => void navigator.clipboard.writeText(`${relPath(root, d.path)}:${d.line}:${d.column}: ${d.code ? `${d.code} ` : ''}${d.message}`) }
    ])
  const byFile = new Map<string, Problem[]>()
  for (const d of list) byFile.set(d.path, [...(byFile.get(d.path) ?? []), d])
  const row = (d: Problem, i: number, indent: number): JSX.Element => (
    <div key={`${d.path}:${d.line}:${d.column}:${i}`} className="list-row problem-row" style={{ paddingLeft: indent }} onClick={() => void openFile(d.path, { line: d.line, column: d.column })} onContextMenu={(e) => menu(e, d)}>
      {sevIcon(d.severity)}
      <span className="grow ellipsis">{d.message}</span>
      {d.code && <span className="badge" title={d.source}>{d.code}</span>}
      {d.fixable && <span title="Has a quick fix (right-click)" style={{ display: "inline-flex" }}><Wand2 size={12} className="faint" /></span>}
      <span className="faint mono" style={{ fontSize: 12 }}>{d.line}:{d.column}</span>
    </div>
  )
  return (
    <>
      <PanelHead>
        <div className="subtabs">
          <span className={`subtab${tab === 'file' ? ' on' : ''}`} onClick={() => setTab('file')}>Current File <span className="badge">{diags.length}</span></span>
          <span className={`subtab${tab === 'project' ? ' on' : ''}`} onClick={() => setTab('project')}>Project {project && <span className="badge">{project.length}</span>}</span>
        </div>
        <span className="sev-filters">
          {(['error', 'warning', 'info'] as const).map((k) => (
            <button key={k} className={`icon-btn sm sev-${k}${sev[k] ? ' active' : ''}`} title={`Show ${k === 'info' ? 'weak warnings' : `${k}s`} (${counts[k]})`} onClick={() => setSev({ ...sev, [k]: !sev[k] })}>
              {sevIcon(k)}<span className="sev-count">{counts[k]}</span>
            </button>
          ))}
        </span>
        <button className="icon-btn sm" title={`Sort by ${sortBy === 'position' ? 'severity' : 'position'}`} onClick={() => setSortBy(sortBy === 'position' ? 'severity' : 'position')}><span style={{ fontSize: 10, fontWeight: 700 }}>{sortBy === 'position' ? '1↓' : '!↓'}</span></button>
        <button className="btn small" onClick={() => void inspect()} disabled={busy}><Search size={12} /> {busy ? 'Inspecting…' : 'Inspect Code'}</button>
        {tab === 'file' && diags.some((d) => d.fixable) && <button className="btn small" onClick={() => void executeCommand('editor.fixAll')}><Wand2 size={12} /> Fix all</button>}
      </PanelHead>
      <div className="panel-body">
        {list.length === 0 && (
          <Empty icon={<CircleCheck size={22} className="ok" />} title={all.length ? 'All problems are hidden by the severity filter' : tab === 'file' ? (file ? 'No problems in this file' : 'No file open') : project ? 'No problems found in the project' : 'Run “Inspect Code” to analyse the whole project'} />
        )}
        {tab === 'file'
          ? list.map((d, i) => row(d, i, 12))
          : [...byFile.entries()].map(([path, items]) => (
              <div key={path}>
                <div className="list-row" style={{ fontWeight: 600 }} onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(path)) n.delete(path); else n.add(path); return n })}>
                  <Twisty open={!collapsed.has(path)} />
                  <FileIcon path={path} />
                  <span className="grow ellipsis">{relPath(root, path)}</span>
                  <span className="badge">{items.length}</span>
                </div>
                {!collapsed.has(path) && items.map((d, i) => row(d, i, 34))}
              </div>
            ))}
      </div>
    </>
  )
}

// ======================================================================================== Find
export function FindView(): JSX.Element {
  const search = useStore((s) => s.search)
  const root = useStore((s) => s.project?.root ?? '')
  const [replace, setReplace] = useState(search?.replace ?? '')
  useEffect(() => setReplace(search?.replace ?? ''), [search?.query, search?.replace])
  if (!search) return (<><PanelHead /><Empty icon={<Search size={22} />} title="Use Find in Files (⇧⌘F) or Find Usages (⌥F7)" /></>)
  const groups = groupByFile(search.hits)
  const isUsages = search.query.startsWith('Usages of')
  const replaceAll = async (): Promise<void> => {
    if (search.structural) return void import('../../services/ssr').then((m) => m.replaceStructurally(search.structural!, replace))
    await saveAll() // otherwise an unsaved open buffer would overwrite the replacement on its next save
    const n = await invoke<number>('fs:replaceAll', [...new Set(search.hits.map((h) => h.path))], search.query, replace, search.opts)
    notify('success', `Replaced ${n} occurrence${n === 1 ? '' : 's'}`)
    setState({ search: { ...search, hits: [] } })
  }
  return (
    <>
      <PanelHead title={<span>{isUsages ? search.query : <>{search.structural ? 'Structural search' : 'Find'} “<span className="mono">{search.query.split('\n')[0]}{search.query.includes('\n') ? ' …' : ''}</span>”</>} <span className="faint" style={{ fontWeight: 400 }}>{search.busy ? 'searching…' : `${search.hits.length} matches in ${groups.length} files`}</span></span>}>
        {!isUsages && (
          <>
            <input className="input" placeholder={search.structural ? 'Replace with… ($x$ for its match)' : 'Replace with…'} value={replace} onChange={(e) => setReplace(e.target.value)} style={{ height: 24, width: search.structural ? 260 : 200 }} />
            <button className="btn small" disabled={!search.hits.length} onClick={() => void replaceAll()}><Replace size={12} /> Replace All</button>
          </>
        )}
      </PanelHead>
      <div className="panel-body">
        {groups.map(([path, hits]) => (
          <div key={path}>
            <div className="list-row" style={{ fontWeight: 600 }}><FileIcon path={path} />{relPath(root, path)} <span className="badge">{hits.length}</span></div>
            {hits.map((h, i) => {
              const s = Math.max(0, h.column - 1 - 40)
              const pre = h.text.slice(s, h.column - 1)
              const mid = h.text.slice(h.column - 1, h.column - 1 + h.length)
              const post = h.text.slice(h.column - 1 + h.length, h.column - 1 + h.length + 120)
              return (
                <div key={i} className="list-row" style={{ paddingLeft: 34 }} onClick={() => void openFile(h.path, { line: h.line, column: h.column, endLine: h.line, endColumn: h.column + h.length })}>
                  <span className="faint mono" style={{ width: 40, flexShrink: 0 }}>{h.line}</span>
                  <span className="mono ellipsis" style={{ fontSize: 12.5 }}>{s > 0 && '…'}{pre.trimStart()}<span className="search-hl">{mid}</span>{post}</span>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </>
  )
}

// ============================================================================== Notifications
export function NotificationsView(): JSX.Element {
  const notices = useStore((s) => s.notices)
  const [mode, setMode] = useState<'timeline' | 'kind'>(() => (localStorage.getItem('pytechie.notices.mode') as 'kind' | null) ?? 'timeline')
  const [kinds, setKinds] = useState({ error: true, warning: true, info: true, success: true })
  // opening the window marks everything as read
  useEffect(() => {
    if (notices.some((n) => !n.read)) setState((s) => ({ notices: s.notices.map((n) => (n.read ? n : { ...n, read: true })) }))
  }, [notices])
  const icon = { info: <Info size={15} className="info" />, success: <CircleCheck size={15} className="ok" />, warning: <TriangleAlert size={15} className="warn" />, error: <CircleAlert size={15} className="err" /> }
  const KIND_TITLE = { error: 'Errors', warning: 'Warnings', info: 'Information', success: 'Completed' } as const
  const day = (t: number): string => {
    const d = new Date(t)
    const today = new Date()
    const y = new Date(Date.now() - 86400000)
    return d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
  }
  // identical notices in a row collapse into one entry with a count
  type Entry = { n: (typeof notices)[number]; count: number; ids: string[] }
  const groups = new Map<string, Entry[]>()
  for (const n of notices.filter((x) => kinds[x.kind])) {
    const g = mode === 'kind' ? KIND_TITLE[n.kind] : day(n.time)
    const list = groups.get(g) ?? []
    const last = list[list.length - 1]
    if (last && last.n.kind === n.kind && last.n.title === n.title && last.n.body === n.body) {
      last.count++
      last.ids.push(n.id)
    } else list.push({ n, count: 1, ids: [n.id] })
    groups.set(g, list)
  }
  const order = mode === 'kind' ? Object.values(KIND_TITLE) : [...groups.keys()]
  const dismiss = (ids: string[]): void => setState((s) => ({ notices: s.notices.filter((n) => !ids.includes(n.id)) }))
  const counts = { error: 0, warning: 0, info: 0, success: 0 }
  for (const n of notices) counts[n.kind]++
  return (
    <>
      <PanelHead>
        <div className="subtabs">
          {(['timeline', 'kind'] as const).map((m) => (
            <span key={m} className={`subtab${mode === m ? ' on' : ''}`} onClick={() => { setMode(m); localStorage.setItem('pytechie.notices.mode', m) }}>{m === 'timeline' ? 'Timeline' : 'By Type'}</span>
          ))}
        </div>
        <span className="sev-filters">
          {(['error', 'warning', 'info', 'success'] as const).map((k) => (
            <button key={k} className={`icon-btn sm notice-filter-${k}${kinds[k] ? ' active' : ''}`} title={`Show ${KIND_TITLE[k].toLowerCase()} (${counts[k]})`} onClick={() => setKinds({ ...kinds, [k]: !kinds[k] })}>
              {icon[k]}<span className="sev-count">{counts[k]}</span>
            </button>
          ))}
        </span>
        <button className="icon-btn sm" title="Clear all" onClick={() => setState({ notices: [] })}><Trash2 size={13} /></button>
      </PanelHead>
      <div className="panel-body">
        {notices.length === 0 && <Empty icon={<Bell size={22} />} title="No notifications" />}
        {order.filter((g) => groups.has(g)).map((g) => (
          <div key={g}>
            <div className="section-title notice-group">{g} <span className="badge">{groups.get(g)!.reduce((a, e) => a + e.count, 0)}</span></div>
            {groups.get(g)!.map(({ n, count, ids }) => (
              <div key={n.id} className="row notice-row" style={{ alignItems: 'flex-start', padding: '9px 12px', borderBottom: '1px solid var(--border)' }}>
                {icon[n.kind]}
                <div className="grow">
                  <div style={{ fontWeight: 600 }}>
                    {n.title}
                    {count > 1 && <span className="badge" style={{ marginLeft: 6 }} title={`${count} identical notifications`}>×{count}</span>}
                  </div>
                  {n.body && <div className="dim selectable" style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{n.body}</div>}
                  {n.actions && <div className="row" style={{ marginTop: 4 }}>{n.actions.map((a) => <a key={a.label} onClick={a.run}>{a.label}</a>)}</div>}
                </div>
                <span className="faint" style={{ fontSize: 11 }}>{new Date(n.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                <button className="icon-btn sm" title="Dismiss" onClick={() => dismiss(ids)}><X size={12} /></button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}

