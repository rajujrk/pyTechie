import { CaseSensitive, Regex, Search, WholeWord, Zap, Hash, FolderOpen, Palette, Clock } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RecentProject } from '../../../../shared/types'
import { basename, dirname, invoke, joinPath, relPath } from '../../api'
import { openProject } from '../../App'
import { allCommands, keysFor, prettyKeys } from '../../commands'
import { applyFileText, getActiveEditor, openFile, saveAll } from '../../services/editor'
import { toggleBreakpoint } from '../../services/run'
import { closeDialog, errorText, getState, notify, setState, showTool, updateSettings, useStore, type OutlineItem, type SearchHit } from '../../store'
import { allThemes } from '../../themes'
import { FileIcon, fuzzy, Highlight, Modal, useDebounced } from '../common'

let fileCache: { root: string; files: string[]; at: number } | null = null
window.addEventListener('pytechie:fsChanged', () => {
  fileCache = null
})

async function projectFiles(root: string): Promise<string[]> {
  if (fileCache && fileCache.root === root && Date.now() - fileCache.at < 60000) return fileCache.files
  const files = await invoke<string[]>('fs:listFiles', root)
  fileCache = { root, files, at: Date.now() }
  return files
}

type Mode = 'all' | 'files' | 'symbols' | 'actions' | 'recent' | 'projects' | 'themes'
interface Item {
  key: string
  group: string
  icon: ReactNode
  label: string
  idx: number[]
  sub?: string
  keys?: string
  score: number
  run: () => void
}

function flatten(items: OutlineItem[], out: OutlineItem[] = []): OutlineItem[] {
  for (const it of items) {
    out.push(it)
    flatten(it.children, out)
  }
  return out
}

export function SearchEverywhere({ initialMode }: { initialMode: Mode }): JSX.Element {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 160)
  const [files, setFiles] = useState<string[]>([])
  const [symbols, setSymbols] = useState<Array<{ name: string; type: string; path: string; line: number; column: number }>>([])
  const [projects, setProjects] = useState<RecentProject[]>([])
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const s = useStore()
  const root = s.project?.root ?? ''

  useEffect(() => {
    if (root) void projectFiles(root).then(setFiles)
    void invoke<RecentProject[]>('recent:list').then(setProjects)
  }, [root])

  useEffect(() => {
    if (!root || (mode !== 'all' && mode !== 'symbols') || dq.length < 2) return setSymbols([])
    void invoke<typeof symbols>('insight:request', 'search_symbols', { query: dq, root, python: s.interpreter?.path }).then(setSymbols).catch(() => setSymbols([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq, mode, root])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    const lineMatch = /^(.*?):(\d+)(?::(\d+))?$/.exec(q)
    const fq = lineMatch ? lineMatch[1] : q
    if (mode === 'all' || mode === 'files') {
      const scored = files
        .map((f) => {
          const rel = relPath(root, f)
          const nm = fuzzy(fq, basename(f))
          const pm = nm ? null : fuzzy(fq, rel)
          return nm || pm ? { f, rel, m: (nm ?? pm)!, byName: !!nm } : null
        })
        .filter(Boolean)
        .sort((a, b) => b!.m.score - a!.m.score)
        .slice(0, mode === 'files' ? 80 : 8)
      for (const x of scored)
        out.push({
          key: 'f:' + x!.f, group: 'Files', icon: <FileIcon path={x!.f} />, label: basename(x!.f), idx: x!.byName ? x!.m.idx : [], sub: dirname(x!.rel) === x!.rel ? '' : dirname(x!.rel), score: x!.m.score,
          run: () => void openFile(x!.f, lineMatch ? { line: Number(lineMatch[2]), column: Number(lineMatch[3] ?? 1) } : {})
        })
    }
    if (mode === 'all' || mode === 'symbols') {
      const cur = s.tabs.find((t) => t.id === s.activeTab)?.path
      const local = cur && s.outlines[cur] ? flatten(s.outlines[cur].items) : []
      for (const it of local) {
        const m = fuzzy(q, it.name)
        if (m && q) out.push({ key: `ls:${it.name}:${it.line}`, group: 'Symbols', icon: <Hash size={14} className="info" />, label: it.name, idx: m.idx, sub: `${it.kind} · ${basename(cur!)}:${it.line}`, score: m.score + 5, run: () => void openFile(cur!, { line: it.line, column: it.column + 1 }) })
      }
      for (const sy of symbols) {
        const m = fuzzy(q, sy.name)
        out.push({ key: `s:${sy.path}:${sy.line}:${sy.name}`, group: 'Symbols', icon: <Hash size={14} className="info" />, label: sy.name, idx: m?.idx ?? [], sub: `${sy.type} · ${relPath(root, sy.path)}:${sy.line}`, score: m?.score ?? 0, run: () => void openFile(sy.path, { line: sy.line, column: sy.column + 1 }) })
      }
    }
    if (mode === 'all' || mode === 'actions') {
      const scored = allCommands()
        .map((c) => ({ c, m: fuzzy(q, c.title) ?? fuzzy(q, `${c.category ?? ''} ${c.title}`) }))
        .filter((x) => x.m && (!x.c.when || x.c.when() || mode === 'actions'))
        .sort((a, b) => b.m!.score - a.m!.score)
        .slice(0, mode === 'actions' ? 100 : 6)
      for (const { c, m } of scored) out.push({ key: 'a:' + c.id, group: 'Actions', icon: <Zap size={14} className="warn" />, label: c.title, idx: m!.idx, sub: c.category, keys: prettyKeys(keysFor(c)), score: m!.score, run: () => void c.run() })
    }
    if (mode === 'recent') {
      for (const f of s.recentFiles) {
        const m = fuzzy(q, basename(f))
        if (m) out.push({ key: 'r:' + f, group: 'Recent Files', icon: <FileIcon path={f} />, label: basename(f), idx: m.idx, sub: relPath(root, dirname(f)), score: m.score, run: () => void openFile(f) })
      }
    }
    if (mode === 'projects') {
      for (const p of projects) {
        const m = fuzzy(q, p.name)
        if (m) out.push({ key: 'p:' + p.path, group: 'Recent Projects', icon: <FolderOpen size={14} />, label: p.name, idx: m.idx, sub: p.path, score: m.score, run: () => void openProject(p.path) })
      }
    }
    if (mode === 'themes') {
      for (const t of allThemes()) {
        const m = fuzzy(q, t.name)
        if (m) out.push({ key: 't:' + t.id, group: 'Themes', icon: <Palette size={14} />, label: t.name, idx: m.idx, sub: t.dark ? 'dark' : 'light', score: m.score, run: () => void updateSettings({ theme: t.id }) })
      }
    }
    return out
  }, [q, mode, files, symbols, s.tabs, s.activeTab, s.outlines, s.recentFiles, projects, root])

  useEffect(() => setSel(0), [q, mode])
  useEffect(() => {
    listRef.current?.querySelector('.p-item.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const choose = (it?: Item): void => {
    if (!it) return
    closeDialog()
    it.run()
  }
  const tabs: Array<[Mode, string]> = [['all', 'All'], ['files', 'Files'], ['symbols', 'Symbols'], ['actions', 'Actions']]
  const showTabs = tabs.some(([m]) => m === mode)
  let lastGroup = ''
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeDialog()}>
      <div className="dialog palette">
        {showTabs && (
          <div className="row" style={{ padding: '8px 10px 0' }}>
            <div className="subtabs">
              {tabs.map(([m, label]) => (
                <span key={m} className={`subtab${mode === m ? ' on' : ''}`} onClick={() => setMode(m)}>{label}</span>
              ))}
            </div>
          </div>
        )}
        {!showTabs && (
          <div className="row" style={{ padding: '10px 14px 0', fontWeight: 600 }}>
            {mode === 'recent' ? <><Clock size={14} /> Recent Files</> : mode === 'projects' ? <><FolderOpen size={14} /> Recent Projects</> : <><Palette size={14} /> Switch Theme</>}
          </div>
        )}
        <div className="p-input">
          <Search size={16} className="faint" />
          <input
            autoFocus
            value={q}
            placeholder={mode === 'actions' ? 'Type an action name' : mode === 'files' ? 'Type a file name (append :line to jump)' : 'Search files, symbols and actions'}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(x + 1, items.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(x - 1, 0)) }
              else if (e.key === 'Enter') {
                e.preventDefault() // the keystroke must not reach the editor that receives focus
                choose(items[sel])
              }
              else if (e.key === 'Escape') closeDialog()
              else if (e.key === 'Tab' && showTabs) {
                e.preventDefault()
                const i = tabs.findIndex(([m]) => m === mode)
                setMode(tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length][0])
              }
            }}
          />
        </div>
        <div className="p-list" ref={listRef}>
          {items.length === 0 && <div className="empty" style={{ padding: 20 }}>{q ? 'Nothing found' : 'Start typing…'}</div>}
          {items.map((it, i) => {
            const header = mode === 'all' && it.group !== lastGroup ? it.group : null
            lastGroup = it.group
            return (
              <div key={it.key}>
                {header && <div className="section-title">{header}</div>}
                <div className={`p-item${i === sel ? ' sel' : ''}`} onMouseMove={() => setSel(i)} onClick={() => choose(it)}>
                  {it.icon}
                  <span className="ellipsis"><Highlight text={it.label} idx={it.idx} /></span>
                  {it.keys && <span className="kbd">{it.keys}</span>}
                  {it.sub && <span className="p-sub">{it.sub}</span>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// ================================================================================== Find in Files
export function FindInFilesDialog({ query: initial = '', replace: withReplace = false }: { query?: string; replace?: boolean }): JSX.Element {
  const root = useStore((s) => s.project?.root ?? '')
  const [q, setQ] = useState(initial.split('\n')[0])
  const [rep, setRep] = useState('')
  const [opts, setOpts] = useState({ regex: false, caseSensitive: false, wholeWord: false, include: '' })
  const [hits, setHits] = useState<SearchHit[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const dq = useDebounced(q, 250)
  const dopts = useDebounced(opts, 250)
  useEffect(() => {
    if (!dq) return setHits([])
    if (dopts.regex) {
      try {
        new RegExp(dq)
      } catch (e) {
        setErr(errorText(e))
        return
      }
    }
    setErr('')
    setBusy(true)
    void invoke<SearchHit[]>('fs:search', root, dq, { ...dopts, exclude: getState().cfg.excluded ?? [] }).then(setHits).catch((e) => setErr(errorText(e))).finally(() => setBusy(false))
  }, [dq, dopts, root])
  const toFindWindow = (): void => {
    setState({ search: { query: q, opts, hits, replace: withReplace ? rep : undefined } })
    closeDialog()
    showTool('find')
  }
  const replaceAll = async (): Promise<void> => {
    await saveAll() // otherwise an unsaved open buffer would overwrite the replacement on its next save
    const n = await invoke<number>('fs:replaceAll', [...new Set(hits.map((h) => h.path))], q, rep, opts)
    notify('success', `Replaced ${n} occurrence${n === 1 ? '' : 's'} in ${new Set(hits.map((h) => h.path)).size} files`)
    closeDialog()
  }
  const toggle = (k: 'regex' | 'caseSensitive' | 'wholeWord', icon: ReactNode, title: string): JSX.Element => (
    <button className={`icon-btn sm${opts[k] ? ' active' : ''}`} title={title} onClick={() => setOpts({ ...opts, [k]: !opts[k] })}>{icon}</button>
  )
  return (
    <Modal
      title={withReplace ? 'Replace in Files' : 'Find in Files'}
      onClose={closeDialog}
      width={820}
      footer={
        <>
          <span className="faint grow" style={{ fontSize: 12 }}>{err ? <span className="err">{err}</span> : busy ? 'Searching…' : `${hits.length} matches in ${new Set(hits.map((h) => h.path)).size} files`}</span>
          {withReplace && <button className="btn" disabled={!hits.length} onClick={() => void replaceAll()}>Replace All</button>}
          <button className="btn primary" disabled={!hits.length} onClick={toFindWindow}>Open in Find Window</button>
        </>
      }
    >
      <div className="col">
        <div className="row input" style={{ gap: 4, paddingRight: 4 }}>
          <Search size={14} className="faint" />
          <input autoFocus style={{ flex: 1, border: 'none', background: 'transparent', outline: 'none' }} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits.length) { e.preventDefault(); toFindWindow() } }} placeholder="Text to find" />
          {toggle('caseSensitive', <CaseSensitive size={14} />, 'Match case')}
          {toggle('wholeWord', <WholeWord size={14} />, 'Words')}
          {toggle('regex', <Regex size={14} />, 'Regex')}
        </div>
        {withReplace && <input className="input" value={rep} onChange={(e) => setRep(e.target.value)} placeholder="Replace with ($1 for regex groups)" />}
        <input className="input" value={opts.include} onChange={(e) => setOpts({ ...opts, include: e.target.value })} placeholder="File mask, e.g. *.py, *.ipynb" style={{ width: 260 }} />
        <div style={{ maxHeight: 360, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--editor-bg)' }}>
          {hits.slice(0, 300).map((h, i) => (
            <div key={i} className="list-row" style={{ padding: '3px 10px' }} onClick={() => { closeDialog(); void openFile(h.path, { line: h.line, column: h.column, endLine: h.line, endColumn: h.column + h.length }) }}>
              <span className="mono ellipsis grow" style={{ fontSize: 12.5 }}>
                {h.text.slice(Math.max(0, h.column - 41), h.column - 1).trimStart()}
                <span className="search-hl">{h.text.slice(h.column - 1, h.column - 1 + h.length)}</span>
                {h.text.slice(h.column - 1 + h.length, h.column + 100)}
              </span>
              <span className="faint" style={{ fontSize: 11.5 }}>{basename(h.path)}:{h.line}</span>
            </div>
          ))}
          {!hits.length && <div className="empty" style={{ padding: 18 }}>{q ? (busy ? 'Searching…' : 'No matches') : 'Type to search the project'}</div>}
        </div>
      </div>
    </Modal>
  )
}

// =================================================================================== Go to line
export function GotoLineDialog(): JSX.Element {
  const ed = getActiveEditor()
  const pos = ed?.getPosition()
  const [v, setV] = useState(pos ? `${pos.lineNumber}:${pos.column}` : '')
  const go = (): void => {
    const [l, c] = v.split(':').map(Number)
    const model = ed?.getModel()
    if (!ed || !model || !l) return
    const line = Math.min(Math.max(1, l), model.getLineCount())
    ed.setPosition({ lineNumber: line, column: c || 1 })
    ed.revealLineInCenter(line)
    ed.focus()
    closeDialog()
  }
  return (
    <Modal title="Go to Line:Column" onClose={closeDialog} width={360} footer={<button className="btn primary" onClick={go}>OK</button>}>
      <input className="input" style={{ width: '100%' }} autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go() } }} />
    </Modal>
  )
}

// ================================================================================= Prompt dialog
const EMPTY_NOTEBOOK = JSON.stringify({ cells: [{ cell_type: 'code', metadata: {}, source: [], outputs: [], execution_count: null }], metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } }, nbformat: 4, nbformat_minor: 5 }, null, 1)

export function PromptDialog(props: { kind: 'newFile' | 'newDir' | 'rename' | 'condition'; dir?: string; ext?: string; path?: string; line?: number }): JSX.Element {
  const root = getState().project?.root ?? ''
  const existingCond = props.kind === 'condition' ? getState().cfg.breakpoints[props.path!]?.find((b) => b.line === props.line)?.condition : undefined
  const [v, setV] = useState(props.kind === 'rename' ? basename(props.path!) : (existingCond ?? ''))
  const title = { newFile: props.ext === '.ipynb' ? 'New Jupyter Notebook' : props.ext === '.py' ? 'New Python File' : 'New File', newDir: 'New Directory', rename: 'Rename', condition: `Breakpoint condition (line ${props.line})` }[props.kind]
  const submit = async (): Promise<void> => {
    const name = v.trim()
    try {
      if (props.kind === 'condition') {
        await toggleBreakpoint(props.path!, props.line!, name)
      } else if (!name || /(^|\/)\.\.(\/|$)/.test(name)) {
        return
      } else if (props.kind === 'newFile') {
        const file = props.ext && !/\.[^/]+$/.test(name) ? name + props.ext : name
        const p = joinPath(props.dir ?? root, file)
        await invoke('fs:create', p, false)
        if (p.endsWith('.ipynb')) await invoke('fs:writeFile', p, EMPTY_NOTEBOOK)
        await openFile(p)
      } else if (props.kind === 'newDir') {
        await invoke('fs:create', joinPath(props.dir ?? root, name), true)
      } else if (props.kind === 'rename') {
        const to = joinPath(dirname(props.path!), name)
        await invoke('fs:rename', props.path!, to)
        const tab = getState().tabs.find((t) => t.path === props.path)
        if (tab) {
          const { closeTab } = await import('../../services/editor')
          const content = (await import('../../services/editor')).modelFor(props.path!)?.getValue()
          await closeTab(tab.id, true)
          if (content !== undefined) await applyFileText(to, content).catch(() => undefined)
          await openFile(to)
        }
      }
      closeDialog()
    } catch (e) {
      notify('error', title, errorText(e))
    }
  }
  return (
    <Modal title={title} onClose={closeDialog} width={420} footer={<><button className="btn" onClick={closeDialog}>Cancel</button><button className="btn primary" onClick={() => void submit()}>OK</button></>}>
      <input
        className="input"
        style={{ width: '100%' }}
        autoFocus
        value={v}
        placeholder={props.kind === 'condition' ? 'e.g. epoch > 5 and loss < 0.1  (empty = unconditional)' : props.kind === 'newDir' ? 'directory/name' : 'name'}
        onFocus={(e) => props.kind === 'rename' && e.currentTarget.setSelectionRange(0, v.lastIndexOf('.') > 0 ? v.lastIndexOf('.') : v.length)}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void submit() } }}
      />
      {props.dir && <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>in {relPath(root, props.dir) || '/'}</div>}
    </Modal>
  )
}
