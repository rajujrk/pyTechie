import {
  Bot, Bug, CircleCheck, CircleX, CircleDashed, Eraser, Eye, FastForward, Loader, Pause, Play, Plus, RotateCw, Square,
  StepForward, ArrowDownRight, ArrowDownToLine, ArrowUpLeft, X, FlaskConical, ChevronRight, Pin, CircleSlash, TextCursorInput, Split, Library, Timer, ListOrdered, Pencil, Trash2
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TestCaseResult } from '../../../../shared/types'

/** debugger values the data viewer can page through */
const TABLE_TYPES = /^(DataFrame|Series|ndarray|Tensor|Parameter|list|tuple)$/
import { basename, joinPath, relPath } from '../../api'
import { explainRunError } from '../../services/ai'
import * as runSvc from '../../services/run'
import type { DapVariable } from '../../services/run'
import { errorText, getState, setState, useStore, type RunSession } from '../../store'
import { Empty, LinkedText, OutputView, PanelHead, showMenu, Twisty } from '../common'
import { currentFile, getActiveEditor, openFile, openVirtualTab } from '../../services/editor'

function StatusIcon({ r }: { r: RunSession }): JSX.Element {
  if (r.status === 'running') return <Loader size={12} className="info" style={{ animation: 'spin 1s linear infinite' }} />
  return r.code === 0 ? <CircleCheck size={12} className="ok" /> : <CircleX size={12} className="err" />
}

function SessionTabs({ debug }: { debug: boolean }): JSX.Element {
  // select the stable array; filtering inside the selector would return a new array each call and loop
  const runs = useStore((s) => s.runs).filter((r) => !!r.debug === debug)
  const active = useStore((s) => s.activeRun)
  return (
    <div className="subtabs">
      {runs.map((r) => (
        <span
          key={r.id}
          className={`subtab${r.id === active ? ' on' : ''}`}
          onClick={() => setState({ activeRun: r.id })}
          onContextMenu={(e) => showMenu(e, [
            { label: r.pinned ? 'Unpin Tab' : 'Pin Tab', icon: <Pin size={13} />, run: () => setState((s) => ({ runs: s.runs.map((x) => (x.id === r.id ? { ...x, pinned: !x.pinned } : x)) })) },
            'sep',
            { label: 'Close Other Tabs', run: () => setState((s) => ({ runs: s.runs.filter((x) => x.id === r.id || !!x.debug !== debug || x.status === 'running' || x.pinned), activeRun: r.id })) },
            { label: 'Close All Unpinned Tabs', run: () => setState((s) => ({ runs: s.runs.filter((x) => !!x.debug !== debug || x.status === 'running' || x.pinned) })) }
          ])}
        >
          <StatusIcon r={r} />
          {r.pinned && <Pin size={10} className="faint" />}
          {r.name}
          <X
            size={12}
            className="x"
            onClick={(e) => {
              e.stopPropagation()
              if (r.status === 'running') void runSvc.stop(r.id)
              setState((s) => ({ runs: s.runs.filter((x) => x.id !== r.id), activeRun: s.activeRun === r.id ? null : s.activeRun }))
            }}
          />
        </span>
      ))}
    </div>
  )
}

function useActive(debug: boolean): RunSession | undefined {
  return useStore((s) => {
    const list = s.runs.filter((r) => !!r.debug === debug)
    return list.find((r) => r.id === s.activeRun) ?? list[list.length - 1]
  })
}

function TestTree({ run }: { run: RunSession }): JSX.Element {
  const tests = run.tests ?? []
  const [sel, setSel] = useState<TestCaseResult | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [onlyFailed, setOnlyFailed] = useState(false)
  const [showPassed, setShowPassed] = useState(true)
  const [showSkipped, setShowSkipped] = useState(true)
  const [stats, setStats] = useState(false)
  const visible = (t: TestCaseResult): boolean => (onlyFailed ? t.status === 'failed' || t.status === 'error' : (showPassed || t.status !== 'passed') && (showSkipped || t.status !== 'skipped'))
  const groups = useMemo(() => {
    const m = new Map<string, TestCaseResult[]>()
    for (const t of tests) if (visible(t)) m.set(t.classname, [...(m.get(t.classname) ?? []), t])
    return [...m.entries()]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tests, onlyFailed, showPassed, showSkipped])
  const count = (st: TestCaseResult['status']): number => tests.filter((t) => t.status === st).length
  const failed = count('failed') + count('error')
  const root = getState().project?.root ?? ''
  const icon = (st: TestCaseResult['status']): JSX.Element =>
    st === 'passed' ? <CircleCheck size={13} className="ok" /> : st === 'skipped' ? <CircleDashed size={13} className="faint" /> : <CircleX size={13} className="err" />
  return (
    <div className="col" style={{ width: 360, gap: 0, borderRight: '1px solid var(--border)', flexShrink: 0 }}>
      <div className="row" style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
        {failed ? <span className="badge danger">{failed} failed</span> : <span className="badge ok">all passed</span>}
        <span className="faint">{count('passed')} passed · {count('skipped')} skipped · {tests.reduce((n, t) => n + t.time, 0).toFixed(2)}s</span>
        <span className="spacer" />
        <button className={`icon-btn sm${showPassed && !onlyFailed ? ' active' : ''}`} title="Show Passed" onClick={() => { setOnlyFailed(false); setShowPassed(!showPassed) }}><CircleCheck size={13} /></button>
        <button className={`icon-btn sm${showSkipped && !onlyFailed ? ' active' : ''}`} title="Show Ignored" onClick={() => { setOnlyFailed(false); setShowSkipped(!showSkipped) }}><CircleDashed size={13} /></button>
        <button className={`icon-btn sm${onlyFailed ? ' active' : ''}`} title="Show only failed" onClick={() => setOnlyFailed(!onlyFailed)}><CircleX size={13} /></button>
        <button className={`icon-btn sm${stats ? ' active' : ''}`} title="Statistics: slowest tests first" onClick={() => setStats(!stats)}><Timer size={13} /></button>
        <button className="icon-btn sm" title="Rerun failed tests" disabled={!failed} onClick={() => void runSvc.run({ ...run.config, id: run.config.id + ':lf', name: `${run.config.name} (failed)`, args: `${run.config.args} --lf`.trim() })}>
          <RotateCw size={13} className="err" />
        </button>
        <button className="icon-btn sm" title="Rerun all, failed first" disabled={!failed} onClick={() => void runSvc.run({ ...run.config, args: `${run.config.args} --ff`.trim() })}>
          <ListOrdered size={13} />
        </button>
      </div>
      {stats && (
        <div className="panel-body tree" style={{ flex: 'none', maxHeight: '40%', borderBottom: '1px solid var(--border)' }}>
          {[...tests].filter(visible).sort((a, b) => b.time - a.time).map((t) => (
            <div key={`s-${t.id}`} className="tree-row" style={{ paddingLeft: 10 }} onClick={() => setSel(t)} onDoubleClick={() => t.file && void openFile(joinPath(root, t.file), { line: t.line })}>
              {icon(t.status)}
              <span className="name">{t.name}</span>
              <span className="meta">{(t.time * 1000).toFixed(0)} ms · {t.classname}</span>
            </div>
          ))}
        </div>
      )}
      <div className="panel-body tree">
        {groups.map(([cls, list]) => (
          <div key={cls}>
            <div className="tree-row" onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(cls)) n.delete(cls); else n.add(cls); return n })}>
              <Twisty open={!collapsed.has(cls)} />
              {icon(list.some((t) => t.status === 'failed' || t.status === 'error') ? 'failed' : 'passed')}
              <span className="name">{cls || 'tests'}</span>
              <span className="meta">{list.length}</span>
            </div>
            {!collapsed.has(cls) &&
              list.map((t) => (
                <div
                  key={t.id}
                  className={`tree-row${sel?.id === t.id ? ' sel' : ''}`}
                  style={{ paddingLeft: 34 }}
                  onClick={() => setSel(t)}
                  onDoubleClick={() => t.file && void openFile(joinPath(root, t.file), { line: t.line })}
                >
                  {icon(t.status)}
                  <span className="name">{t.name}</span>
                  <span className="meta">{(t.time * 1000).toFixed(0)}ms</span>
                </div>
              ))}
          </div>
        ))}
      </div>
      {sel?.details && (
        <pre className="output selectable" style={{ maxHeight: 220, overflow: 'auto', borderTop: '1px solid var(--border)', margin: 0, color: 'var(--danger)' }}>
          <LinkedText text={sel.details} />
        </pre>
      )}
    </div>
  )
}

function StopAll(): JSX.Element | null {
  const running = useStore((s) => s.runs).filter((r) => r.status === 'running').length
  return running > 1 ? <button className="btn small" title="Stop All (⌘⇧F2)" onClick={() => void runSvc.stopAll()}><Square size={10} fill="currentColor" /> Stop All ({running})</button> : null
}

export function RunView(): JSX.Element {
  const run = useActive(false)
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const failed = run && run.status === 'exited' && run.code !== 0 && run.config.type !== 'pytest'
  return (
    <>
      <PanelHead>
        <SessionTabs debug={false} />
        {run && (
          <>
            <button className="icon-btn sm run-btn" title="Rerun" onClick={() => void runSvc.rerun(run.id)}><RotateCw size={14} /></button>
            <button className="icon-btn sm stop-btn" title="Stop" disabled={run.status !== 'running'} onClick={() => void runSvc.stop(run.id)}><Square size={12} fill="currentColor" /></button>
            <button className="icon-btn sm" title="Clear output" onClick={() => setState((s) => ({ runs: s.runs.map((r) => (r.id === run.id ? { ...r, output: [] } : r)) }))}><Eraser size={14} /></button>
            {failed && <button className="btn small" onClick={() => explainRunError(run.id)}><Bot size={12} /> Explain error</button>}
          </>
        )}
        <StopAll />
      </PanelHead>
      {!run ? (
        <Empty icon={<Play size={22} />} title="Nothing has been run yet">
          <span className="faint">Run the current file with ⌃⇧R or the ▶ button in the toolbar.</span>
        </Empty>
      ) : (
        <div className="split-pane grow" style={{ minHeight: 0 }}>
          {run.config.type === 'pytest' && run.tests && <TestTree run={run} />}
          <div className="col grow" style={{ gap: 0, minHeight: 0 }}>
            {run.config.type === 'pytest' && !run.tests && run.status === 'running' && (
              <div className="row faint" style={{ padding: '6px 12px', fontSize: 12 }}><FlaskConical size={13} /> Running tests…</div>
            )}
            {/* like a terminal: what you type goes right after the program's prompt; a click anywhere in the console focuses it */}
            <OutputView chunks={run.output} cwd={run.config.cwd ? joinPath(getState().project?.root ?? '', run.config.cwd) : undefined} onActivate={run.status === 'running' ? () => inputRef.current?.focus() : undefined}>
              {run.status === 'running' && (
                <input
                  ref={inputRef}
                  className="output-inline-input"
                  aria-label="Input to the program"
                  title="Input to the program (Enter sends it)"
                  placeholder="type input…"
                  spellCheck={false}
                  size={Math.max(12, input.length + 2)}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      runSvc.sendInput(run.id, input + '\n')
                      setInput('')
                    }
                  }}
                />
              )}
            </OutputView>
          </div>
        </div>
      )}
    </>
  )
}

// ======================================================================================= Debug
function VarNode({ v, depth, parent }: { v: DapVariable; depth: number; parent?: number }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [kids, setKids] = useState<DapVariable[] | null>(null)
  const [value, setValue] = useState(v.value)
  const [editing, setEditing] = useState<string | null>(null)
  useEffect(() => setValue(v.value), [v.value])
  // Mark Object: look up this value's object id only while some object is marked
  const marks = useStore((s) => s.debug.marks)
  const hasMarks = !!marks && Object.keys(marks).length > 0
  const [oid, setOid] = useState<string | null>(null)
  useEffect(() => {
    if (!hasMarks || !v.evaluateName) return setOid(null)
    let live = true
    void runSvc.objectId(v).then((id) => live && setOid(id))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMarks, v.evaluateName, value])
  const mark = oid ? marks?.[oid] : undefined
  const menu = (e: React.MouseEvent): void =>
    showMenu(e, [
      ...(mark ? [{ label: `Unmark Object (${mark})`, run: () => void runSvc.unmarkObject(oid!) }] : [{ label: 'Mark Object…', keys: 'F11', disabled: !v.evaluateName, run: () => void runSvc.markObject(v) }]),
      { label: 'Add to Watches', disabled: !v.evaluateName, run: () => setState((s) => ({ debug: { ...s.debug, watches: [...s.debug.watches, v.evaluateName!] } })) },
      { label: 'Copy Value', run: () => void navigator.clipboard.writeText(value) },
      ...(v.evaluateName && TABLE_TYPES.test(v.type ?? '')
        ? [{ label: /DataFrame|Series/.test(v.type ?? '') ? 'View as DataFrame' : 'View as Array', run: () => openVirtualTab('table', v.name, { name: v.name, debug: { expr: v.evaluateName } }, `table:debug:${v.evaluateName}`) }]
        : []),
      ...(parent !== undefined ? [{ label: 'Set Value…', keys: 'F2', run: () => setEditing(value) }] : [])
    ])
  const commit = async (): Promise<void> => {
    if (editing === null || parent === undefined) return setEditing(null)
    try {
      setValue(await runSvc.setVariable(parent, v.name, editing))
    } catch (e) {
      setValue(`⚠ ${errorText(e)}`)
    }
    setEditing(null)
  }
  const expandable = v.variablesReference > 0
  const toggle = async (): Promise<void> => {
    if (!expandable) return
    if (!open && !kids) setKids(await runSvc.variables(v.variablesReference).catch(() => []))
    setOpen(!open)
  }
  return (
    <>
      <div className="tree-row" style={{ paddingLeft: 6 + depth * 14 }} onClick={() => void toggle()} onContextMenu={menu}>
        {expandable ? <Twisty open={open} /> : <span className="twisty" />}
        <span className="name" style={{ color: 'var(--accent-2)' }}>{v.name}</span>
        {mark && <span className="badge accent var-mark" title={`Marked object — use ${mark}_DebugLabel in expressions`}>{mark}</span>}
        <span className="faint" style={{ margin: '0 4px' }}>=</span>
        {v.type && <span className="faint mono" style={{ fontSize: 11.5 }}>{`{${v.type}} `}</span>}
        {editing !== null ? (
          <input className="input mono" autoFocus style={{ height: 20, flex: 1, fontSize: 12 }} value={editing} onClick={(e) => e.stopPropagation()} onChange={(e) => setEditing(e.target.value)} onBlur={() => void commit()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') void commit(); else if (e.key === 'Escape') setEditing(null) }} />
        ) : (
          <span className="mono ellipsis selectable" style={{ fontSize: 12 }} title={parent !== undefined ? 'Double-click (or F2) to set a new value' : undefined} onDoubleClick={(e) => { if (parent === undefined) return; e.stopPropagation(); setEditing(value) }}>{value}</span>
        )}
        {parent !== undefined && editing === null && <Pencil size={11} className="faint var-edit" onClick={(e) => { e.stopPropagation(); setEditing(value) }} />}
      </div>
      {open && kids?.filter((k) => !k.name.startsWith('special variables') && !k.name.startsWith('function variables')).map((k) => <VarNode key={k.name} v={k} depth={depth + 1} parent={v.variablesReference} />)}
    </>
  )
}

function DebugVariables(): JSX.Element {
  const debug = useStore((s) => s.debug)
  const [scopes, setScopes] = useState<Array<{ name: string; ref: number; vars: DapVariable[] }>>([])
  const [watchVals, setWatchVals] = useState<Record<string, DapVariable | string>>({})
  const [newWatch, setNewWatch] = useState('')
  useEffect(() => {
    if (debug.status !== 'stopped' || debug.activeFrame === undefined) {
      setScopes([])
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const sc = await runSvc.scopes(debug.activeFrame!)
        const out: Array<{ name: string; ref: number; vars: DapVariable[] }> = []
        for (const s of sc.filter((x) => !/^Globals$/i.test(x.name) || sc.length === 1)) out.push({ name: s.name, ref: s.variablesReference, vars: await runSvc.variables(s.variablesReference) })
        if (!cancelled) setScopes(out)
      } catch {
        if (!cancelled) setScopes([])
      }
      const vals: Record<string, DapVariable | string> = {}
      for (const w of debug.watches) vals[w] = await runSvc.evaluate(w, 'watch').catch((e) => errorText(e))
      if (!cancelled) setWatchVals(vals)
    })()
    return () => {
      cancelled = true
    }
  }, [debug.status, debug.activeFrame, debug.watches])
  if (debug.status !== 'stopped') return <Empty title={debug.status === 'running' ? 'Program is running…' : 'Variables appear when execution pauses at a breakpoint'} />
  return (
    <div className="panel-body tree">
      <div className="section-title">Watches</div>
      {debug.watches.map((w) => {
        const val = watchVals[w]
        return typeof val === 'object' ? (
          <div key={w} className="row" style={{ paddingRight: 6 }}>
            <div className="grow"><VarNode v={val} depth={0} /></div>
            <X size={12} className="faint" style={{ cursor: 'pointer' }} onClick={() => setState((s) => ({ debug: { ...s.debug, watches: s.debug.watches.filter((x) => x !== w) } }))} />
          </div>
        ) : (
          <div key={w} className="tree-row"><Eye size={12} className="faint" /><span className="name">{w}</span><span className="err ellipsis" style={{ fontSize: 12 }}>{val}</span></div>
        )
      })}
      <div className="row" style={{ padding: '2px 10px' }}>
        <Plus size={12} className="faint" />
        <input className="input" style={{ height: 22, flex: 1 }} placeholder="Add watch expression" value={newWatch} onChange={(e) => setNewWatch(e.target.value)} onKeyDown={(e) => {
          if (e.key === 'Enter' && newWatch.trim()) {
            setState((s) => ({ debug: { ...s.debug, watches: [...s.debug.watches, newWatch.trim()] } }))
            setNewWatch('')
          }
        }} />
      </div>
      {scopes.map((s) => (
        <div key={s.name}>
          <div className="section-title">{s.name}</div>
          {s.vars.filter((v) => !v.name.startsWith('special variables') && !v.name.startsWith('function variables')).map((v) => <VarNode key={v.name} v={v} depth={0} parent={s.ref} />)}
        </div>
      ))}
    </div>
  )
}

function DebugConsole({ run }: { run: RunSession }): JSX.Element {
  const [expr, setExpr] = useState('')
  const [hist, setHist] = useState<string[]>([])
  const stopped = useStore((s) => s.debug.status === 'stopped')
  const append = (stream: 'input' | 'stdout' | 'stderr', text: string): void =>
    setState((s) => ({ runs: s.runs.map((r) => (r.id === run.id ? { ...r, output: [...r.output, { stream, text }] } : r)) }))
  return (
    <div className="col grow" style={{ gap: 0, minHeight: 0 }}>
      <OutputView chunks={run.output} />
      <div className="output-input">
        <ChevronRight size={13} className="faint" />
        <input
          placeholder={stopped ? 'Evaluate expression in the current frame (Enter)' : 'Pause at a breakpoint to evaluate expressions'}
          disabled={!stopped}
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === 'ArrowUp' && hist.length) setExpr(hist[hist.length - 1])
            if (e.key !== 'Enter' || !expr.trim()) return
            const q = expr
            setHist((h) => [...h, q])
            setExpr('')
            append('input', `>>> ${q}\n`)
            try {
              const r = await runSvc.evaluate(q)
              append('stdout', `${r.value}\n`)
            } catch (err) {
              append('stderr', `${errorText(err)}\n`)
            }
          }}
        />
      </div>
    </div>
  )
}

export function DebugView(): JSX.Element {
  const run = useActive(true)
  const debug = useStore((s) => s.debug)
  const [tab, setTab] = useState<'debugger' | 'console' | 'breakpoints'>('debugger')
  const stopped = debug.status === 'stopped'
  const live = !!debug.sessionId && debug.sessionId === run?.id
  const root = useStore((s) => s.project?.root ?? '')
  useEffect(() => {
    const h = (e: Event): void => setTab((e as CustomEvent<'breakpoints'>).detail)
    window.addEventListener('pytechie:debugTab', h)
    return () => window.removeEventListener('pytechie:debugTab', h)
  }, [])
  const isLib = (p?: string): boolean => !p || !p.startsWith(root) || p.includes('site-packages') || p.includes('/.venv/')
  const frames = debug.showLibFrames ? debug.frames : debug.frames.filter((f, i) => i === 0 || !isLib(f.path))
  const hidden = debug.frames.length - frames.length
  const cursorLine = (): { path: string; line: number } | null => {
    const p = currentFile()
    const pos = getActiveEditor()?.getPosition()
    return p && pos ? { path: p, line: pos.lineNumber } : null
  }
  return (
    <>
      <PanelHead>
        <SessionTabs debug />
        <span className="sep" style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 4px' }} />
        <button className="icon-btn sm" title="Resume (⌘⌥R)" disabled={!live || !stopped} onClick={() => void runSvc.step('continue')}><FastForward size={14} className="ok" /></button>
        <button className="icon-btn sm" title="Pause" disabled={!live || stopped} onClick={() => void runSvc.step('pause')}><Pause size={14} /></button>
        <button className="icon-btn sm" title="Step Over (F8)" disabled={!stopped} onClick={() => void runSvc.step('next')}><StepForward size={14} /></button>
        <button className="icon-btn sm" title="Step Into (F7)" disabled={!stopped} onClick={() => void runSvc.step('stepIn')}><ArrowDownRight size={14} /></button>
        <button className="icon-btn sm" title="Step Out (⇧F8)" disabled={!stopped} onClick={() => void runSvc.step('stepOut')}><ArrowUpLeft size={14} /></button>
        <button className="icon-btn sm" title="Smart Step Into (⇧F7)" disabled={!stopped} onClick={() => void runSvc.smartStepInto()}><Split size={14} /></button>
        <button className="icon-btn sm" title="Force Step Into (⌥⇧F7): into library code too" disabled={!stopped} onClick={() => void runSvc.forceStepInto()}><ArrowDownToLine size={14} /></button>
        <button className="icon-btn sm" title="Run to Cursor (⌥F9)" disabled={!stopped} onClick={() => { const c = cursorLine(); if (c) void runSvc.runToCursor(c.path, c.line) }}><TextCursorInput size={14} /></button>
        <button className="icon-btn sm stop-btn" title="Stop" disabled={!live} onClick={() => void runSvc.stopDebug()}><Square size={12} fill="currentColor" /></button>
        {run && <button className="icon-btn sm" title="Rerun" onClick={() => void runSvc.rerun(run.id)}><RotateCw size={13} /></button>}
        <button className={`icon-btn sm${debug.muted ? ' active' : ''}`} title="Mute Breakpoints" onClick={() => void runSvc.toggleMute()}><CircleSlash size={14} /></button>
        <div className="subtabs" style={{ marginLeft: 8 }}>
          <span className={`subtab${tab === 'debugger' ? ' on' : ''}`} onClick={() => setTab('debugger')}>Debugger</span>
          <span className={`subtab${tab === 'console' ? ' on' : ''}`} onClick={() => setTab('console')}>Console</span>
          <span className={`subtab${tab === 'breakpoints' ? ' on' : ''}`} onClick={() => setTab('breakpoints')}>Breakpoints</span>
        </div>
        {stopped && <span className="faint" style={{ fontSize: 12, marginLeft: 8 }}>{debug.exception ? <span className="err">Exception: {debug.exception}</span> : `Paused (${debug.stopReason})`}</span>}
      </PanelHead>
      {tab === 'breakpoints' ? (
        <BreakpointsList />
      ) : !run ? (
        <Empty icon={<Bug size={22} />} title="No debug session">
          <span className="faint">Set a breakpoint by clicking the gutter, then press ⌃D — or attach to a running debugpy server.</span>
          <button className="btn small" onClick={() => void runSvc.attach()}>Attach to debugpy…</button>
        </Empty>
      ) : tab === 'console' ? (
        <DebugConsole run={run} />
      ) : (
        <div className="split-pane grow" style={{ minHeight: 0 }}>
          <div className="pane" style={{ width: 260, borderRight: '1px solid var(--border)' }}>
            <div className="section-title row" style={{ gap: 6 }}>
              <span className="grow">Frames</span>
              <button className={`icon-btn xs${debug.showLibFrames ? ' active' : ''}`} title={`Show library frames${hidden ? ` (${hidden} hidden)` : ''}`} onClick={() => setState((s) => ({ debug: { ...s.debug, showLibFrames: !s.debug.showLibFrames } }))}><Library size={12} /></button>
            </div>
            {stopped && (debug.threads?.length ?? 0) > 1 && (
              <select className="input" style={{ margin: '0 10px 6px', height: 24, width: 'calc(100% - 20px)', fontSize: 12 }} value={debug.threadId ?? ''} onChange={(e) => void runSvc.selectThread(Number(e.target.value))}>
                {debug.threads!.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            )}
            {debug.frames.length === 0 && <div className="faint" style={{ padding: '4px 12px', fontSize: 12 }}>{live ? (stopped ? '' : 'Running…') : 'Session ended'}</div>}
            {frames.map((f) => (
              <div key={f.id} className={`list-row${f.id === debug.activeFrame ? ' sel' : ''}`} style={{ padding: '4px 12px' }} onClick={() => runSvc.selectFrame(f)}>
                <span className="ellipsis" style={{ fontSize: 12.5 }}>{f.name}</span>
                <span className="faint ellipsis" style={{ fontSize: 11.5, marginLeft: 'auto' }}>{f.path?.split('/').pop()}:{f.line}</span>
              </div>
            ))}
          </div>
          <div className="pane grow col" style={{ gap: 0 }}>
            <DebugVariables />
          </div>
        </div>
      )}
    </>
  )
}


/** All breakpoints of the project: enable/disable, edit properties, remove, jump to the line. */
function BreakpointsList(): JSX.Element {
  const bps = useStore((s) => s.cfg.breakpoints)
  const muted = useStore((s) => !!s.debug.muted)
  const root = useStore((s) => s.project?.root ?? '')
  const files = Object.entries(bps).filter(([, l]) => l.length)
  return (
    <div className="panel-body tree">
      <div className="row" style={{ padding: '4px 10px', gap: 6, borderBottom: '1px solid var(--border)' }}>
        <label className="check row" style={{ gap: 6, fontSize: 12 }}><input type="checkbox" checked={muted} onChange={() => void runSvc.toggleMute()} /> Mute all breakpoints</label>
        <span className="spacer" />
        <button className="btn small" disabled={!files.length} onClick={async () => { for (const [f, list] of files) for (const b of list) await runSvc.setBreakpoint(f, b.line, null) }}><Trash2 size={12} /> Remove All</button>
      </div>
      {!files.length && <Empty title="No breakpoints. Click the editor gutter to add one." />}
      {files.map(([file, list]) => (
        <div key={file}>
          <div className="section-title">{relPath(root, file)}</div>
          {list.map((b) => (
            <div key={b.line} className={`tree-row bp-row${b.enabled === false || muted ? ' off' : ''}`} style={{ paddingLeft: 12 }} onDoubleClick={() => void openFile(file, { line: b.line })}>
              <input type="checkbox" checked={b.enabled !== false} title="Enabled" onChange={(e) => void runSvc.setBreakpoint(file, b.line, { enabled: e.target.checked ? undefined : false })} onClick={(e) => e.stopPropagation()} />
              <span className={`bp-dot${b.logMessage ? ' log' : ''}`} />
              <span className="name">{basename(file)}:{b.line}</span>
              <span className="meta">{[b.condition && `if ${b.condition}`, b.logMessage && `log “${b.logMessage}”`, b.hitCondition && `hits ${b.hitCondition}`].filter(Boolean).join(' · ')}</span>
              <button className="icon-btn xs" title="Edit Breakpoint…" onClick={() => void runSvc.editBreakpoint(file, b.line)}><Pencil size={11} /></button>
              <button className="icon-btn xs" title="Remove" onClick={() => void runSvc.setBreakpoint(file, b.line, null)}><X size={11} /></button>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
