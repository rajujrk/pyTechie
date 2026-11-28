import { Check, ChevronDown, ChevronUp, GitMerge } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { parseConflicts, resolveAll, resolveConflict, type ConflictChoice } from '../../../shared/merge'
import { basename, invoke, relPath } from '../api'
import { monaco } from '../monaco/setup'
import { closeTab, languageFor, reloadFromDisk } from '../services/editor'
import { refreshGit } from '../services/git'
import { errorText, getState, notify, type Tab } from '../store'

/**
 * Three-way merge for a conflicted file: your version (left), the result (centre, editable, starts as
 * the working file with conflict markers) and their version (right). Each conflict can take yours,
 * theirs or both; Apply writes the result and marks the file resolved (git add).
 */
export function MergeView({ tab }: { tab: Tab }): JSX.Element {
  const { path } = tab.data as { path: string }
  const root = getState().project?.root ?? ''
  const rel = relPath(root, path)
  const host = useRef<HTMLDivElement>(null)
  const result = useRef<monaco.editor.ITextModel | null>(null)
  const center = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const [count, setCount] = useState(0)
  const [labels, setLabels] = useState({ ours: 'Yours', theirs: 'Theirs' })
  const [error, setError] = useState('')

  useEffect(() => {
    let disposed = false
    const made: monaco.IDisposable[] = []
    void (async () => {
      try {
        const [ours, theirs, working] = await Promise.all([
          invoke<string | null>('git:show', root, path, ':2'),
          invoke<string | null>('git:show', root, path, ':3'),
          invoke<string>('fs:readFile', path)
        ])
        if (disposed || !host.current) return
        const lang = languageFor(path)
        const mk = (text: string): monaco.editor.ITextModel => {
          const m = monaco.editor.createModel(text, lang)
          made.push(m)
          return m
        }
        const opts = { automaticLayout: true, minimap: { enabled: false }, fontSize: getState().settings?.editorFontSize ?? 13, scrollBeyondLastLine: false, glyphMargin: false }
        const [l, c, r] = host.current.querySelectorAll<HTMLDivElement>('.merge-pane-body')
        const left = monaco.editor.create(l, { ...opts, model: mk(ours ?? ''), readOnly: true })
        const res = mk(working)
        const mid = monaco.editor.create(c, { ...opts, model: res })
        const right = monaco.editor.create(r, { ...opts, model: mk(theirs ?? ''), readOnly: true })
        made.push(left, mid, right)
        result.current = res
        center.current = mid
        const decos = mid.createDecorationsCollection()
        const sync = (): void => {
          const blocks = parseConflicts(res.getValue())
          setCount(blocks.length)
          if (blocks[0]) setLabels({ ours: blocks[0].oursLabel || 'Yours', theirs: blocks[0].theirsLabel || 'Theirs' })
          decos.set(blocks.map((b) => ({ range: new monaco.Range(b.startLine, 1, b.endLine, 1), options: { isWholeLine: true, className: 'merge-conflict-line', overviewRuler: { color: '#e9b44c', position: monaco.editor.OverviewRulerLane.Full } } })))
        }
        made.push(res.onDidChangeContent(sync))
        sync()
      } catch (e) {
        setError(errorText(e))
      }
    })()
    return () => {
      disposed = true
      // editors before their models
      made.reverse().forEach((d) => d.dispose())
      result.current = null
      center.current = null
    }
  }, [path, root])

  /** Replaces the result as one undoable edit. */
  const setResult = (text: string): void => {
    const m = result.current
    if (!m) return
    m.pushEditOperations([], [{ range: m.getFullModelRange(), text }], () => null)
  }
  const resolve = (i: number, choice: ConflictChoice): void => {
    const m = result.current
    if (m) setResult(resolveConflict(m.getValue(), i, choice))
  }
  const go = (dir: 1 | -1): void => {
    const ed = center.current
    const m = result.current
    if (!ed || !m) return
    const line = ed.getPosition()?.lineNumber ?? 0
    const blocks = parseConflicts(m.getValue())
    const next = dir > 0 ? (blocks.find((b) => b.startLine > line) ?? blocks[0]) : ([...blocks].reverse().find((b) => b.startLine < line) ?? blocks[blocks.length - 1])
    if (next) {
      ed.revealLineInCenter(next.startLine)
      ed.setPosition({ lineNumber: next.startLine, column: 1 })
      ed.focus()
    }
  }
  const apply = async (): Promise<void> => {
    const m = result.current
    if (!m) return
    if (count && (await invoke<number>('dialog:confirm', `${count} conflict${count > 1 ? 's are' : ' is'} not resolved`, 'Save the result with the conflict markers and mark the file resolved anyway?', ['Apply Anyway', 'Cancel'])) !== 0) return
    try {
      await invoke('fs:writeFile', path, m.getValue())
      await invoke('git:stage', root, [rel])
      await reloadFromDisk([path], true)
      await refreshGit()
      notify('success', `Resolved ${basename(path)}`)
      await closeTab(tab.id, true)
    } catch (e) {
      notify('error', `Could not save ${basename(path)}`, errorText(e))
    }
  }
  // `count` re-renders this list whenever the result changes
  const blocks = count && result.current ? parseConflicts(result.current.getValue()) : []

  return (
    <div className="col grow merge-view" ref={host} style={{ gap: 0, height: '100%' }}>
      <div className="diff-head">
        <GitMerge size={14} className="info" />
        <span className="mono">{rel}</span>
        <span className={`badge ${count ? 'warn' : 'ok'} merge-count`}>{count ? `${count} conflict${count > 1 ? 's' : ''}` : 'all conflicts resolved'}</span>
        <span className="spacer" />
        <button className="icon-btn sm" title="Previous conflict" disabled={!count} onClick={() => go(-1)}><ChevronUp size={14} /></button>
        <button className="icon-btn sm" title="Next conflict" disabled={!count} onClick={() => go(1)}><ChevronDown size={14} /></button>
        <button className="btn small" disabled={!count} onClick={() => result.current && setResult(resolveAll(result.current.getValue(), 'ours'))}>Accept All Yours</button>
        <button className="btn small" disabled={!count} onClick={() => result.current && setResult(resolveAll(result.current.getValue(), 'theirs'))}>Accept All Theirs</button>
        <button className="btn small primary" onClick={() => void apply()}><Check size={12} /> Apply</button>
      </div>
      {error && <div className="banner">{error}</div>}
      {blocks.length > 0 && (
        <div className="merge-conflicts">
          {blocks.map((b, i) => (
            <div key={`${b.startLine}:${i}`} className="row merge-conflict-row">
              <a className="mono" onClick={() => { center.current?.revealLineInCenter(b.startLine); center.current?.setPosition({ lineNumber: b.startLine, column: 1 }) }}>Conflict {i + 1} · line {b.startLine}</a>
              <span className="spacer" />
              <button className="btn small" onClick={() => resolve(i, 'ours')}>Accept Yours</button>
              <button className="btn small" onClick={() => resolve(i, 'theirs')}>Accept Theirs</button>
              <button className="btn small" onClick={() => resolve(i, 'both')}>Accept Both</button>
            </div>
          ))}
        </div>
      )}
      <div className="merge-panes grow">
        <div className="merge-pane"><div className="merge-pane-title">{labels.ours} <span className="faint">(yours)</span></div><div className="merge-pane-body" /></div>
        <div className="merge-pane"><div className="merge-pane-title">Result <span className="faint">(editable)</span></div><div className="merge-pane-body" /></div>
        <div className="merge-pane"><div className="merge-pane-title">{labels.theirs} <span className="faint">(theirs)</span></div><div className="merge-pane-body" /></div>
      </div>
    </div>
  )
}
