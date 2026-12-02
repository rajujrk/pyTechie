import { ArrowDown, ArrowUp, Columns2, FileDiff, Rows2, X, ZoomIn, ZoomOut, Check, CircleAlert, TriangleAlert, SquareTerminal, Table2, Network } from 'lucide-react'
import { DiagramView } from './DiagramView'
import { NotebookDiff } from './Notebook'
import { MergeView } from './MergeView'
import { useEffect, useRef, useState } from 'react'
import { lineChanges } from '../../../shared/parse'
import { basename, invoke, relPath } from '../api'
import { executeCommand, prettyKeys } from '../commands'
import { monaco } from '../monaco/setup'
import { installTemplateKeys } from '../monaco/templates'
import { getViewer } from '../plugins/host'
import { closeTab, ensureModel, getViewState, headContent, modelFor, revealNow, saveViewState, setActiveEditor } from '../services/editor'
import { closeAnnotations, showInLog, useBlame, annotate as reannotate } from '../services/git'
import { scheduleAnalysis } from '../services/python'
import { editBreakpoint, fileConfig, frameLocals, jumpToCursor, run, runToCursor, setBreakpoint, toggleBreakpoint } from '../services/run'
import { getState, openDialog, setState, showTool, useStore, type Tab } from '../store'
import { FileIcon, showMenu } from './common'
import { Notebook } from './Notebook'
import { QueryConsole } from './db/QueryConsole'
import { TableEditor } from './db/TableEditor'
import { TableView } from './TableView'

function Tabs(): JSX.Element {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  const dirty = useStore((s) => s.dirty)
  const diags = useStore((s) => s.diagnostics)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])
  const closeOthers = async (keep: Tab): Promise<void> => {
    for (const t of getState().tabs) if (t.id !== keep.id) await closeTab(t.id)
  }
  return (
    <div className="tabs" ref={ref} onWheel={(e) => ref.current && (ref.current.scrollLeft += e.deltaY)}>
      {tabs.map((t) => (
        <div
          key={t.id}
          className={`tab${t.id === active ? ' on' : ''}${t.preview ? ' preview' : ''}${(diags[t.path] ?? []).some((d) => d.severity === 'error') ? ' has-err' : ''}`}
          onMouseDown={(e) => {
            if (e.button === 1) void closeTab(t.id)
            else if (e.button === 0) setState({ activeTab: t.id })
          }}
          onDoubleClick={() => setState((s) => ({ tabs: s.tabs.map((x) => (x.id === t.id ? { ...x, preview: false } : x)) }))}
          onContextMenu={(e) =>
            showMenu(e, [
              { label: 'Close', keys: '⌘W', run: () => void closeTab(t.id) },
              { label: 'Close Other Tabs', run: () => void closeOthers(t) },
              { label: 'Close All Tabs', run: () => void (async () => { for (const x of getState().tabs) await closeTab(x.id) })() },
              'sep',
              { label: 'Copy Path', run: () => void navigator.clipboard.writeText(t.path) },
              { label: 'Reveal in Finder', run: () => void invoke('shell:reveal', t.path), disabled: t.kind === 'table' || t.kind === 'diff' },
              { label: 'Select in Project View', run: () => (showTool('project'), window.dispatchEvent(new CustomEvent('pytechie:reveal', { detail: t.path }))) },
              ...(t.path.endsWith('.py') ? (['sep', { label: `Run '${t.title}'`, keys: '⌃⇧R', run: () => void run(fileConfig(t.path)) }] as const) : [])
            ])
          }
          title={t.path}
        >
          {t.kind === 'diff' ? <FileDiff size={14} style={{ color: 'var(--info)' }} /> : t.kind === 'table' ? <FileIcon path="x.csv" /> : t.kind === 'dbconsole' ? <SquareTerminal size={14} style={{ color: 'var(--accent)' }} /> : t.kind === 'dbtable' ? <Table2 size={14} style={{ color: 'var(--info)' }} /> : t.kind === 'diagram' ? <Network size={14} style={{ color: 'var(--accent)' }} /> : <FileIcon path={t.path} />}
          <span className="name ellipsis">{t.title}</span>
          {dirty[t.path] ? (
            <span className="close" onMouseDown={(e) => (e.stopPropagation(), void closeTab(t.id))}>
              <span className="dirty-dot" />
            </span>
          ) : (
            <span className="close" onMouseDown={(e) => (e.stopPropagation(), void closeTab(t.id))}>
              <X size={12} />
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

function EmptyEditor(): JSX.Element {
  const rows: Array<[string, string]> = [
    ['Search Everywhere', 'Shift+Shift'],
    ['Go to File', 'Cmd+Shift+O'],
    ['Recent Files', 'Cmd+E'],
    ['Find Action', 'Cmd+Shift+A'],
    ['Run', 'Ctrl+R'],
    ['AI Assistant', '']
  ]
  return (
    <div className="empty-editor">
      <div className="logo-mark" style={{ opacity: 0.9 }}>Pt</div>
      <div className="hint">
        {rows.map(([label, keys]) => (
          <div key={label} style={{ display: 'contents' }}>
            <span>{label}</span>
            <span>{keys ? <span className="kbd">{prettyKeys(keys)}</span> : <a onClick={() => showTool('ai')}>open</a>}</span>
          </div>
        ))}
      </div>
      <div className="faint" style={{ fontSize: 12 }}>Drop files here to open them</div>
    </div>
  )
}

function Banners({ path }: { path: string }): JSX.Element | null {
  const interpreter = useStore((s) => s.interpreter)
  const toolsReady = useStore((s) => s.toolsReady)
  const project = useStore((s) => s.project)
  if (!/\.(py|pyi|ipynb)$/.test(path)) return null
  if (!interpreter)
    return (
      <div className="banner">
        <TriangleAlert size={15} className="warn" />
        No Python interpreter configured for {project?.name}
        <div className="actions">
          <a onClick={() => openDialog('createEnv')}>Create virtual environment</a>
          <a onClick={() => openDialog('interpreter')}>Select interpreter…</a>
        </div>
      </div>
    )
  if (!toolsReady)
    return (
      <div className="banner info">
        <span className="progress-line" /> Setting up code insight (jedi, Ruff, debugpy) — completion and inspections will turn on automatically.
      </div>
    )
  return null
}

function InspectionWidget({ path }: { path: string }): JSX.Element | null {
  const diags = useStore((s) => s.diagnostics[path])
  if (!path.endsWith('.py') || !diags) return null
  const errs = diags.filter((d) => d.severity === 'error').length
  const warns = diags.length - errs
  return (
    <div className="inspect-widget" onClick={() => showTool('problems')} title="Problems in this file">
      {errs > 0 && (
        <span className="row" style={{ gap: 3 }}>
          <CircleAlert size={12} className="err" /> {errs}
        </span>
      )}
      {warns > 0 && (
        <span className="row" style={{ gap: 3 }}>
          <TriangleAlert size={12} className="warn" /> {warns}
        </span>
      )}
      {!errs && !warns && <Check size={13} className="ok" />}
    </div>
  )
}

/** One shared Monaco editor; models are swapped per tab so undo history and view state persist. */
function CodeEditor({ path, visible }: { path: string | null; visible: boolean }): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const edRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const curPath = useRef<string | null>(null)
  const deco = useRef<Record<string, monaco.editor.IEditorDecorationsCollection>>({})
  const settings = useStore((s) => s.settings)!
  const breakpoints = useStore((s) => (path ? s.cfg.breakpoints[path] : undefined))
  const bookmarks = useStore((s) => s.cfg.bookmarks)
  const outline = useStore((s) => (path ? s.outlines[path] : undefined))
  const covFile = useStore((s) => (path && s.showCoverage ? s.coverage?.files[path] : undefined))
  // the path whose model the editor shows (models swap asynchronously, after `path` changes)
  const [modelPath, setModelPath] = useState<string | null>(null)
  const debug = useStore((s) => s.debug)
  const blame = useBlame((s) => (path ? s.on[path] : undefined))
  const muted = useStore((s) => !!s.debug.muted)

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      automaticLayout: true,
      glyphMargin: true,
      fontLigatures: true,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'all',
      scrollBeyondLastLine: false,
      fixedOverflowWidgets: true,
      lineNumbersMinChars: 4,
      padding: { top: 8 },
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active', indentation: true },
      inlineSuggest: { enabled: true },
      suggest: { showStatusBar: true, preview: true },
      snippetSuggestions: 'top',
      'semanticHighlighting.enabled': false,
      model: null
    })
    edRef.current = ed
    setActiveEditor(ed)
    const subs = [
      ...installTemplateKeys(ed),
      ed.onDidChangeCursorSelection((e) => {
        const m = ed.getModel()
        setState({ cursor: { line: e.selection.positionLineNumber, column: e.selection.positionColumn, selected: m ? m.getValueLengthInRange(e.selection) : 0 } })
      }),
      ed.onDidChangeModelContent(() => {
        const p = curPath.current
        if (p) {
          scheduleAnalysis(p)
          scheduleVcs()
          // editing a preview tab makes it permanent
          // return the same state when nothing changes: `{}` would still notify every store subscriber per keystroke
          setState((s) => (s.tabs.some((t) => t.path === p && t.preview) ? { tabs: s.tabs.map((t) => (t.path === p ? { ...t, preview: false } : t)) } : s))
        }
      }),
      ed.onMouseMove((e) => {
        // tooltip for the blame column
        const p = curPath.current
        const node = ed.getDomNode()
        const ann = p && e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS ? useBlame.getState().on[p]?.[(e.target.position?.lineNumber ?? 0) - 1] : undefined
        if (node) node.title = ann ? (/^0+$/.test(ann.hash) ? 'Not committed yet' : `${ann.hash.slice(0, 8)}  ${ann.author} <${ann.email}>\n${new Date(ann.time).toLocaleString()}\n\n${ann.summary}`) : ''
      }),
      ed.onMouseDown((e) => {
        const p = curPath.current
        const line = e.target.position?.lineNumber
        if (!p || !line) return
        const T = monaco.editor.MouseTargetType
        const ann = useBlame.getState().on[p]?.[line - 1]
        if (ann && e.target.type === T.GUTTER_LINE_NUMBERS) {
          // annotated line numbers belong to the blame column: click shows the commit
          const committed = !/^0+$/.test(ann.hash)
          if (e.event.rightButton)
            showMenu(e.event.browserEvent, [
              { label: 'Show Commit in Git Log', disabled: !committed, run: () => showInLog({ select: ann.hash }) },
              { label: 'Copy Revision Number', disabled: !committed, run: () => void navigator.clipboard.writeText(ann.hash) },
              { label: 'Show Changes of This Commit', disabled: !committed, run: () => void import('../services/git').then((g) => g.openDiff(p, `${ann.hash}^`, ann.hash)) },
              'sep',
              { label: 'Toggle Breakpoint', run: () => void toggleBreakpoint(p, line) },
              { label: 'Close Annotations', run: () => closeAnnotations(p) }
            ])
          else if (committed) showInLog({ select: ann.hash })
          return
        }
        if (e.event.rightButton && (e.target.type === T.GUTTER_GLYPH_MARGIN || e.target.type === T.GUTTER_LINE_NUMBERS)) {
          const bp = (getState().cfg.breakpoints[p] ?? []).find((b) => b.line === line)
          showMenu(e.event.browserEvent, [
            { label: 'Toggle Breakpoint', keys: '⌘F8', run: () => void toggleBreakpoint(p, line) },
            { label: bp ? 'Edit Breakpoint…' : 'Add Breakpoint with Properties…', keys: '⇧⌘F8', run: () => void editBreakpoint(p, line) },
            ...(bp ? [{ label: bp.enabled === false ? 'Enable Breakpoint' : 'Disable Breakpoint', run: () => void setBreakpoint(p, line, { enabled: bp.enabled === false ? undefined : false }) }] : []),
            { label: 'Run to Cursor', keys: '⌥F9', disabled: getState().debug.status !== 'stopped', run: () => void runToCursor(p, line) },
            { label: 'Jump to Cursor', disabled: getState().debug.status !== 'stopped', run: () => void jumpToCursor(p, line) },
            'sep',
            { label: 'Toggle Bookmark', keys: 'F3', run: () => void executeCommand('bookmark.toggle') }
          ])
          return
        }
        if (e.target.type === T.GUTTER_GLYPH_MARGIN) {
          const o = getState().outlines[p]
          const test = o?.tests.find((t) => t.line === line)
          if (o?.mainLine === line) return void run(fileConfig(p))
          if (test) return void run(fileConfig(p, test.name))
          void toggleBreakpoint(p, line)
        } else if (e.target.type === T.GUTTER_LINE_NUMBERS) void toggleBreakpoint(p, line)
      })
    ]
    const actions: Array<[string, string, string, number]> = [
      ['pt.runFile', 'Run File', 'run.runFile', 1],
      ['pt.debugFile', 'Debug File', 'run.debugFile', 2],
      ['pt.console', 'Execute Selection in Python Console', 'console.runSelection', 3],
      ['pt.usages', 'Find Usages', 'editor.findUsages', 4],
      ['pt.optimize', 'Optimize Imports', 'editor.optimizeImports', 5],
      ['pt.refactorThis', 'Refactor This…', 'refactor.this', 6],
      ['pt.generate', 'Generate…', 'code.generate', 7]
    ]
    for (const [id, label, cmd, order] of actions)
      subs.push(ed.addAction({ id, label, contextMenuGroupId: '0_pytechie', contextMenuOrder: order, run: () => void executeCommand(cmd) }))
    const aiActions: Array<[string, string, string]> = [
      ['pt.ai.explain', 'AI: Explain Code', 'ai.explain'],
      ['pt.ai.doc', 'AI: Generate Docstrings', 'ai.docstring'],
      ['pt.ai.tests', 'AI: Generate Tests', 'ai.tests'],
      ['pt.ai.refactor', 'AI: Suggest Refactoring', 'ai.refactor'],
      ['pt.ai.problems', 'AI: Find Problems', 'ai.findProblems']
    ]
    aiActions.forEach(([id, label, cmd], i) => subs.push(ed.addAction({ id, label, contextMenuGroupId: '1_ai', contextMenuOrder: i, run: () => void executeCommand(cmd) })))
    const gitActions: Array<[string, string, string]> = [
      ['pt.git.annotate', 'Git: Annotate with Git Blame', 'git.annotate'],
      ['pt.git.history', 'Git: Show History', 'git.fileHistory'],
      ['pt.git.selHistory', 'Git: Show History for Selection', 'git.selectionHistory'],
      ['pt.git.branch', 'Git: Compare with Branch…', 'git.compareWithBranch'],
      ['pt.git.revision', 'Git: Compare with Revision…', 'git.compareWithRevision']
    ]
    gitActions.forEach(([id, label, cmd], i) => subs.push(ed.addAction({ id, label, contextMenuGroupId: '2_git', contextMenuOrder: i, run: () => void executeCommand(cmd) })))
    const onGit = (): void => scheduleVcs(true)
    window.addEventListener('pytechie:gitRefreshed', onGit)
    return () => {
      subs.forEach((s) => s.dispose())
      window.removeEventListener('pytechie:gitRefreshed', onGit)
      if (curPath.current) saveViewState(curPath.current, ed.saveViewState())
      setActiveEditor(null)
      ed.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // editor options follow settings
  useEffect(() => {
    edRef.current?.updateOptions({
      fontFamily: settings.editorFontFamily,
      fontSize: settings.editorFontSize,
      lineHeight: Math.round(settings.editorFontSize * settings.editorLineHeight),
      minimap: { enabled: settings.minimap, scale: 1, renderCharacters: false },
      wordWrap: settings.wordWrap ? 'on' : 'off',
      renderWhitespace: settings.renderWhitespace ? 'all' : 'selection',
      stickyScroll: { enabled: settings.stickyScroll },
      tabSize: settings.tabSize
    })
  }, [settings])

  // swap model when the active code tab changes
  useEffect(() => {
    const ed = edRef.current
    if (!ed || !path) return
    let cancelled = false
    void ensureModel(path).then((model) => {
      // closing several tabs disposes models while this async switch is in flight
      if (cancelled || model.isDisposed()) return
      if (curPath.current && curPath.current !== path) saveViewState(curPath.current, ed.saveViewState())
      if (ed.getModel() !== model) {
        ed.setModel(model)
        const vs = getViewState(path)
        if (vs) ed.restoreViewState(vs)
      }
      curPath.current = path
      setModelPath(path)
      revealNow(ed, path)
      ed.focus()
      scheduleAnalysis(path, 50)
      scheduleVcs(true)
    })
    return () => {
      cancelled = true
    }
  }, [path])

  useEffect(() => {
    if (visible) setTimeout(() => edRef.current?.layout(), 0)
  }, [visible])

  // --- annotations (git blame) -------------------------------------------------------------
  useEffect(() => {
    const ed = edRef.current
    if (!ed) return
    if (!blame) {
      ed.updateOptions({ lineNumbers: 'on', lineNumbersMinChars: 4 })
      setDeco('blame', [])
      return
    }
    const day = (t: number): string => new Date(t).toISOString().slice(0, 10)
    ed.updateOptions({
      lineNumbersMinChars: 30,
      lineNumbers: (n: number) => {
        const b = blame[n - 1]
        if (!b) return String(n)
        const who = /^0+$/.test(b.hash) ? 'Not committed' : `${day(b.time)} ${b.author}`
        return `${who.slice(0, 24).padEnd(24)} ${String(n).padStart(4)}`
      }
    })
    // newer commits get a stronger tint (5 age buckets)
    const times = [...new Set(blame.map((b) => b.time))].sort((a, b) => a - b)
    const bucket = (t: number): number => (times.length < 2 ? 4 : Math.round((times.indexOf(t) / (times.length - 1)) * 4))
    setDeco('blame', blame.map((b, i) => ({ range: new monaco.Range(i + 1, 1, i + 1, 1), options: { lineNumberClassName: /^0+$/.test(b.hash) ? 'blame-new' : `blame-age-${bucket(b.time)}` } })))
    // keep the column aligned with edits (blame runs on the unsaved text)
    const model = ed.getModel()
    let t: ReturnType<typeof setTimeout> | undefined
    const sub = model?.onDidChangeContent(() => {
      clearTimeout(t)
      t = setTimeout(() => path && void reannotate(path), 900)
    })
    return () => {
      clearTimeout(t)
      sub?.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blame, path])

  // --- VCS gutter -------------------------------------------------------------------------
  const vcsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const scheduleVcs = (refresh = false): void => {
    clearTimeout(vcsTimer.current)
    vcsTimer.current = setTimeout(async () => {
      const ed = edRef.current
      const p = curPath.current
      const model = ed?.getModel()
      if (!ed || !p || !model) return
      const head = await headContent(p, refresh)
      const changes = head === null ? [] : lineChanges(head, model.getValue())
      const cls = { added: 'vcs-added', modified: 'vcs-modified', deleted: 'vcs-deleted' }
      setDeco('vcs', changes.map((c) => ({ range: new monaco.Range(c.start, 1, c.end, 1), options: { isWholeLine: true, linesDecorationsClassName: cls[c.kind] } })))
    }, 600)
  }

  const setDeco = (key: string, decos: monaco.editor.IModelDeltaDecoration[]): void => {
    const ed = edRef.current
    // a tab closing disposes its model before the editor switches to the next one
    if (!ed || !ed.getModel() || ed.getModel()!.isDisposed()) return
    if (!deco.current[key]) deco.current[key] = ed.createDecorationsCollection()
    deco.current[key].set(decos)
  }

  // Run with Coverage: covered / missed lines next to the VCS bars, missed lines also in the overview ruler
  useEffect(() => {
    if (!covFile || modelPath !== path) return void setDeco('coverage', [])
    const line = (l: number, cls: string, ruler?: string): monaco.editor.IModelDeltaDecoration => ({
      range: new monaco.Range(l, 1, l, 1),
      options: { isWholeLine: true, linesDecorationsClassName: cls, ...(ruler ? { overviewRuler: { color: ruler, position: monaco.editor.OverviewRulerLane.Left } } : {}) }
    })
    setDeco('coverage', [...covFile.executed.map((l) => line(l, 'cov-hit')), ...covFile.missing.map((l) => line(l, 'cov-miss', '#f0616daa'))])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [covFile, path, modelPath])

  // breakpoints, run gutter icons, bookmarks, execution point
  useEffect(() => {
    if (!path) return
    const glyphs: monaco.editor.IModelDeltaDecoration[] = []
    for (const b of breakpoints ?? []) {
      const what = [b.condition && `when \`${b.condition}\``, b.logMessage && `logs \`${b.logMessage}\` (does not suspend)`, b.hitCondition && `hit count \`${b.hitCondition}\``, b.dependsOn && `waits for ${basename(b.dependsOn.path)}:${b.dependsOn.line}`].filter(Boolean).join(', ')
      const cls = `bp-glyph${b.condition || b.hitCondition ? ' cond' : ''}${b.logMessage ? ' log' : ''}${b.dependsOn ? ' dep' : ''}${b.enabled === false ? ' disabled' : ''}${muted ? ' muted' : ''}`
      glyphs.push({ range: new monaco.Range(b.line, 1, b.line, 1), options: { glyphMarginClassName: cls, glyphMarginHoverMessage: { value: `${b.logMessage ? 'Logpoint' : 'Breakpoint'}${what ? ` ${what}` : ''}${b.enabled === false ? ' — disabled' : ''}${muted ? ' — muted' : ''}` }, stickiness: 1 } })
    }
    const hasBp = (l: number): boolean => (breakpoints ?? []).some((b) => b.line === l)
    if (outline?.mainLine && !hasBp(outline.mainLine))
      glyphs.push({ range: new monaco.Range(outline.mainLine, 1, outline.mainLine, 1), options: { glyphMarginClassName: 'run-glyph', glyphMarginHoverMessage: { value: `Run '${basename(path)}'  (⌃⇧R)` } } })
    for (const t of outline?.tests ?? [])
      if (!hasBp(t.line)) glyphs.push({ range: new monaco.Range(t.line, 1, t.line, 1), options: { glyphMarginClassName: 'run-glyph test-glyph', glyphMarginHoverMessage: { value: `Run test ${t.name}` } } })
    for (const b of bookmarks.filter((x) => x.path === path))
      glyphs.push({ range: new monaco.Range(b.line, 1, b.line, 1), options: { linesDecorationsClassName: `bookmark-glyph${b.mnemonic ? ` bm-${b.mnemonic}` : ''}`, overviewRuler: { color: '#8b7cf6', position: monaco.editor.OverviewRulerLane.Left } } })
    setDeco('glyphs', glyphs)
  }, [path, breakpoints, outline, bookmarks, muted])

  // inline values: while paused, show locals at the end of the lines above the execution point
  useEffect(() => {
    const frame = debug.frames.find((f) => f.id === debug.activeFrame)
    const model = edRef.current?.getModel()
    if (!path || !frame || frame.path !== path || debug.status !== 'stopped' || !model) return void setDeco('inline', [])
    let cancelled = false
    void frameLocals(frame.id).then((locals) => {
      if (cancelled || model.isDisposed()) return
      const byName = new Map(locals.map((v) => [v.name, v.value.length > 48 ? `${v.value.slice(0, 47)}…` : v.value]))
      const decos: monaco.editor.IModelDeltaDecoration[] = []
      for (let l = Math.max(1, frame.line - 40); l <= Math.min(frame.line, model.getLineCount()); l++) {
        const names = [...new Set(model.getLineContent(l).replace(/#.*$/, '').match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [])].filter((n) => byName.has(n)).slice(0, 4)
        if (!names.length) continue
        const end = model.getLineMaxColumn(l)
        decos.push({ range: new monaco.Range(l, end, l, end), options: { showIfCollapsed: true, after: { content: `   ${names.map((n) => `${n}: ${byName.get(n)}`).join('   ')}`, inlineClassName: 'inline-value' } } })
      }
      setDeco('inline', decos)
    }).catch(() => undefined)
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, debug.activeFrame, debug.status, debug.frames, debug.rev])

  useEffect(() => {
    const frame = debug.frames.find((f) => f.id === debug.activeFrame)
    if (path && frame && frame.path === path)
      setDeco('exec', [{ range: new monaco.Range(frame.line, 1, frame.line, 1), options: { isWholeLine: true, className: 'exec-line', glyphMarginClassName: 'exec-glyph' } }])
    else setDeco('exec', [])
  }, [path, debug.frames, debug.activeFrame])

  // absolutely fill the (relative) editor area: a flex child here would collapse to 0px height
  return <div ref={host} style={{ position: 'absolute', inset: 0, display: visible ? 'block' : 'none' }} />
}

/** Notebooks get a cell-by-cell diff (with a switch to the raw JSON); everything else the text diff. */
function DiffTab({ tab }: { tab: Tab }): JSX.Element {
  const d = tab.data as { path: string; original: string; modified?: string; label?: string; compareRef?: string }
  const [json, setJson] = useState(false)
  const [modified, setModified] = useState<string | null>(d.modified ?? null)
  const nb = d.path.endsWith('.ipynb')
  useEffect(() => {
    if (nb && d.modified === undefined) void invoke<string>('fs:readFile', d.path).then(setModified).catch(() => setModified(''))
  }, [nb, d.path, d.modified])
  if (!nb || json) return <DiffView tab={tab} />
  if (modified === null) return <div className="empty">Loading…</div>
  return <NotebookDiff original={d.original} modified={modified} label={d.label ?? (d.compareRef ? `${d.compareRef.slice(0, 8)}^ ↔ ${d.compareRef.slice(0, 8)}` : 'HEAD ↔ working copy')} onShowJson={() => setJson(true)} />
}

function DiffView({ tab }: { tab: Tab }): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const ed = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const [inline, setInline] = useState(false)
  const d = tab.data as { path: string; original: string; modified?: string; compareRef?: string; label?: string }
  useEffect(() => {
    const e = monaco.editor.createDiffEditor(host.current!, { automaticLayout: true, renderSideBySide: true, readOnly: d.modified !== undefined, originalEditable: false, fontSize: getState().settings?.editorFontSize, renderOverviewRuler: true })
    ed.current = e
    let disposed = false
    const lang = modelFor(d.path)?.getLanguageId() ?? (d.path.endsWith('.py') ? 'python' : 'plaintext')
    const original = monaco.editor.createModel(d.original, lang)
    let owned: monaco.editor.ITextModel | null = null // a model this view created (commit diffs) and must dispose
    let detach: monaco.IDisposable | undefined
    void (async () => {
      const modified = d.modified !== undefined ? (owned = monaco.editor.createModel(d.modified, lang)) : await ensureModel(d.path).catch(() => (owned = monaco.editor.createModel('', lang)))
      if (disposed) return
      // the live file model can be disposed first (its tab was closed): detach instead of erroring.
      // Subscribed before setModel so this runs ahead of the diff widget's own dispose listener.
      detach = modified.onWillDispose(() => e.setModel(null))
      e.setModel({ original, modified })
    })()
    return () => {
      disposed = true
      detach?.dispose()
      e.setModel(null)
      e.dispose()
      original.dispose()
      owned?.dispose()
    }
  }, [tab.id, d.original, d.modified])
  useEffect(() => ed.current?.updateOptions({ renderSideBySide: !inline }), [inline])
  const root = getState().project?.root ?? ''
  return (
    <div className="col grow" style={{ gap: 0, height: '100%' }}>
      <div className="diff-head">
        <FileDiff size={14} className="info" />
        <span className="mono">{relPath(root, d.path)}</span>
        <span className="faint">{d.label ?? (d.compareRef ? `${d.compareRef.slice(0, 8)}^ ↔ ${d.compareRef.slice(0, 8)}` : 'HEAD ↔ working copy')}</span>
        <span className="spacer" />
        <button className="icon-btn sm" title="Previous change" onClick={() => ed.current?.goToDiff('previous')}><ArrowUp size={14} /></button>
        <button className="icon-btn sm" title="Next change" onClick={() => ed.current?.goToDiff('next')}><ArrowDown size={14} /></button>
        <button className={`icon-btn sm${!inline ? ' active' : ''}`} title="Side-by-side" onClick={() => setInline(false)}><Columns2 size={14} /></button>
        <button className={`icon-btn sm${inline ? ' active' : ''}`} title="Unified" onClick={() => setInline(true)}><Rows2 size={14} /></button>
      </div>
      <div ref={host} className="editor-host" />
    </div>
  )
}

function ImageView({ path }: { path: string }): JSX.Element {
  const [src, setSrc] = useState('')
  const [zoom, setZoom] = useState(1)
  const [dims, setDims] = useState('')
  useEffect(() => {
    void invoke<string>('fs:readBase64', path).then((b) => {
      const ext = path.split('.').pop()!.toLowerCase()
      const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      setSrc(`data:${mime};base64,${b}`)
    })
  }, [path])
  return (
    <div className="col grow" style={{ gap: 0, height: '100%' }}>
      <div className="diff-head">
        <span className="mono">{basename(path)}</span>
        <span className="faint">{dims}</span>
        <span className="spacer" />
        <button className="icon-btn sm" onClick={() => setZoom((z) => z / 1.25)}><ZoomOut size={14} /></button>
        <span className="faint" style={{ width: 44, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
        <button className="icon-btn sm" onClick={() => setZoom((z) => z * 1.25)}><ZoomIn size={14} /></button>
      </div>
      <div className="grow" style={{ overflow: 'auto', display: 'grid', placeItems: 'center', background: 'repeating-conic-gradient(var(--panel-2) 0 25%, var(--panel) 0 50%) 0 0 / 20px 20px' }}>
        {src && <img src={src} style={{ transform: `scale(${zoom})`, transformOrigin: 'center', imageRendering: zoom > 2 ? 'pixelated' : 'auto' }} onLoad={(e) => setDims(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)} />}
      </div>
    </div>
  )
}

function PluginViewer({ tab }: { tab: Tab }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const v = getViewer(String(tab.data?.viewer))
    if (!v || !ref.current) return
    ref.current.replaceChildren()
    try {
      const dispose = v.render(ref.current, { path: tab.path } as never)
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    } catch (e) {
      ref.current.textContent = `Viewer failed: ${String(e)}`
    }
  }, [tab.id, tab.path])
  return <div ref={ref} className="grow plugin-host" style={{ overflow: 'auto', height: '100%' }} />
}

export function EditorArea(): JSX.Element {
  const tabs = useStore((s) => s.tabs)
  const activeId = useStore((s) => s.activeTab)
  const active = tabs.find((t) => t.id === activeId)
  const lastCode = useRef<string | null>(null)
  if (active?.kind === 'code') lastCode.current = active.path
  if (lastCode.current && !tabs.some((t) => t.kind === 'code' && t.path === lastCode.current)) lastCode.current = null
  const [dragOver, setDragOver] = useState(false)
  return (
    <div
      className="col grow"
      style={{ gap: 0, height: '100%', outline: dragOver ? '2px dashed var(--accent)' : undefined, outlineOffset: -4 }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragOver(true)
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        for (const f of Array.from(e.dataTransfer.files)) {
          const p = window.api.pathForFile(f)
          if (p) void import('../services/editor').then((m) => m.openFile(p))
        }
      }}
    >
      {tabs.length > 0 && <Tabs />}
      {active && <Banners path={active.path} />}
      <div className="editor-host">
        {tabs.length === 0 && <EmptyEditor />}
        <CodeEditor path={lastCode.current} visible={active?.kind === 'code'} />
        {active?.kind === 'code' && <InspectionWidget path={active.path} />}
        {tabs
          .filter((t) => t.kind === 'notebook')
          .map((t) => (
            // notebooks stay mounted while their tab is open: unsaved cells and outputs live in the component
            <div key={t.id} style={{ position: 'absolute', inset: 0, display: t.id === activeId ? 'flex' : 'none', flexDirection: 'column' }}>
              <Notebook path={t.path} />
            </div>
          ))}
        {tabs
          .filter((t) => t.kind === 'dbconsole' || t.kind === 'dbtable')
          .map((t) => (
            // database tabs stay mounted: console results and unsubmitted grid edits live in the component
            <div key={t.id} style={{ position: 'absolute', inset: 0, display: t.id === activeId ? 'flex' : 'none', flexDirection: 'column' }}>
              {t.kind === 'dbconsole' ? <QueryConsole tab={t} /> : <TableEditor tab={t} />}
            </div>
          ))}
        {active?.kind === 'diff' && <DiffTab key={active.id} tab={active} />}
        {active?.kind === 'merge' && <MergeView key={active.id} tab={active} />}
        {active?.kind === 'image' && <ImageView key={active.id} path={active.path} />}
        {active?.kind === 'table' && <TableView key={active.id} tab={active} />}
        {active?.kind === 'diagram' && <DiagramView key={active.id} tab={active} />}
        {active?.kind === 'plugin' && <PluginViewer key={active.id} tab={active} />}
      </div>
    </div>
  )
}

