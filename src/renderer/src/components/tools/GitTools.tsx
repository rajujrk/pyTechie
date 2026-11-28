import { FileDiff, GitBranch, GitCommitHorizontal, RefreshCw, RotateCcw, Sparkles, Undo2, Upload, Download, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { basename, dirname, invoke, joinPath } from '../../api'
import { commitMessage } from '../../services/ai'
import { openFile, openVirtualTab, saveAll } from '../../services/editor'
import * as git from '../../services/git'
import { errorText, notify, useStore } from '../../store'
import { Empty, FileIcon, PanelHead, showMenu } from '../common'

const LABEL: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '?': 'Unversioned', U: 'Conflict' }

export function CommitView(): JSX.Element {
  const g = useStore((s) => s.git)
  const root = useStore((s) => s.project?.root ?? '')
  const [msg, setMsg] = useState(() => localStorage.getItem(`pytechie.commitMsg:${root}`) ?? '')
  const [amend, setAmend] = useState(false)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [aiBusy, setAiBusy] = useState(false)
  const [busy, setBusy] = useState(false)

  // unmerged paths (UU, AA, DD, AU, UA, DU, UD) after a merge / rebase / cherry-pick / stash apply
  const isConflict = (f: { index: string; worktree: string }): boolean => f.index === 'U' || f.worktree === 'U' || (f.index === f.worktree && (f.index === 'A' || f.index === 'D'))
  const conflicts = g.files.filter(isConflict)
  const changes = g.files.filter((f) => f.index !== '?' && !isConflict(f))
  const unversioned = g.files.filter((f) => f.index === '?')
  useEffect(() => {
    setChecked((prev) => {
      const next = new Set([...prev].filter((p) => g.files.some((f) => f.path === p)))
      for (const f of changes) if (!prev.size || !prev.has(f.path)) next.add(f.path)
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.files.length])
  useEffect(() => localStorage.setItem(`pytechie.commitMsg:${root}`, msg), [msg, root])

  if (!g.isRepo)
    return (
      <>
        <PanelHead />
        <Empty icon={<GitBranch size={22} />} title="This project is not under Git">
          <button className="btn small" onClick={() => void git.initRepo()}>Create Git Repository</button>
        </Empty>
      </>
    )

  const code = (f: { index: string; worktree: string }): string => (f.index === '?' ? '?' : f.index !== ' ' && f.index !== '?' ? f.index : f.worktree)
  const cls = (c: string): string => (c === '?' ? 'git-Q' : c === 'A' ? 'git-A' : c === 'D' ? 'git-D' : 'git-M')
  const toggle = (p: string): void => setChecked((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n })

  const rollback = async (paths: string[]): Promise<void> => {
    // files new to git (unversioned, or staged as added) are not in HEAD: unstage them and move
    // them to the Trash; `git checkout` would fail on them and abort the whole rollback
    const isNew = (p: string): boolean => g.files.some((f) => f.path === p && (f.index === '?' || f.index === 'A'))
    const tracked = paths.filter((p) => !isNew(p))
    const untracked = paths.filter(isNew)
    const staged = paths.filter((p) => g.files.some((f) => f.path === p && f.index !== '?' && f.index !== ' '))
    const ok = (await invoke<number>('dialog:confirm', `Roll back ${paths.length} file${paths.length > 1 ? 's' : ''}?`, untracked.length ? 'Unversioned files are moved to the Trash; tracked files are restored to HEAD.' : 'Local changes will be discarded.', ['Rollback', 'Cancel'])) === 0
    if (!ok) return
    try {
      if (staged.length) await invoke('git:unstage', root, staged).catch(() => undefined)
      await invoke('git:discard', root, tracked, untracked)
      await git.refreshGit()
    } catch (e) {
      notify('error', 'Rollback failed', errorText(e))
    }
  }

  const doCommit = async (push: boolean): Promise<void> => {
    setBusy(true)
    await saveAll()
    const ok = await git.commit(msg, [...checked], { amend, push })
    if (ok) {
      setMsg('')
      setAmend(false)
    }
    setBusy(false)
  }

  const row = (f: { path: string; index: string; worktree: string }): JSX.Element => {
    const c = code(f)
    const abs = joinPath(root, f.path)
    return (
      <div
        key={f.path}
        className={`tree-row ${cls(c)}`}
        style={{ paddingLeft: 12 }}
        onClick={() => c !== '?' && c !== 'A' ? void git.openDiff(abs) : void openFile(abs, { preview: true })}
        onContextMenu={(e) =>
          showMenu(e, [
            { label: 'Show Diff', icon: <FileDiff size={14} />, run: () => void git.openDiff(abs), disabled: c === '?' },
            { label: 'Open File', run: () => void openFile(abs) },
            { label: c === '?' ? 'Add to Git' : 'Stage', icon: <Plus size={14} />, run: () => void invoke('git:stage', root, [f.path]).then(() => git.refreshGit()) },
            'sep',
            { label: c === '?' ? 'Delete (move to Trash)…' : 'Rollback…', icon: <Undo2 size={14} />, run: () => void rollback([f.path]) }
          ])
        }
        title={`${LABEL[c] ?? c}: ${f.path}`}
      >
        <input type="checkbox" checked={checked.has(f.path)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(f.path)} />
        <FileIcon path={f.path} />
        <span className="name">{basename(f.path)}</span>
        <span className="meta">{dirname(f.path) === f.path ? '' : dirname(f.path)}</span>
      </div>
    )
  }

  return (
    <>
      <PanelHead>
        <button className="icon-btn sm" title="Refresh" onClick={() => void git.refreshGit()}><RefreshCw size={13} /></button>
        <button className="icon-btn sm" title="Rollback selected" disabled={!checked.size} onClick={() => void rollback([...checked])}><RotateCcw size={13} /></button>
        <button className="icon-btn sm" title="Pull" onClick={() => void git.pull()}><Download size={13} /></button>
        <button className="icon-btn sm" title="Push" onClick={() => void git.push()}><Upload size={13} /></button>
      </PanelHead>
      <div className="panel-body tree">
        {conflicts.length > 0 && (
          <>
            <div className="section-title row merge-section">Merge Conflicts <span className="badge warn">{conflicts.length}</span></div>
            {conflicts.map((f) => (
              <div key={f.path} className="tree-row git-conflict" style={{ paddingLeft: 12 }} title={`Conflict: ${f.path}`} onClick={() => openVirtualTab('merge', `Merge ${basename(f.path)}`, { path: joinPath(root, f.path) }, `merge:${f.path}`)}>
                <FileIcon path={f.path} />
                <span className="name">{basename(f.path)}</span>
                <span className="meta">{dirname(f.path) === f.path ? '' : dirname(f.path)}</span>
                <button className="btn small" onClick={(e) => (e.stopPropagation(), openVirtualTab('merge', `Merge ${basename(f.path)}`, { path: joinPath(root, f.path) }, `merge:${f.path}`))}>Resolve…</button>
              </div>
            ))}
          </>
        )}
        <div className="section-title row">
          <input type="checkbox" checked={changes.length > 0 && changes.every((f) => checked.has(f.path))} onChange={(e) => setChecked(e.target.checked ? new Set([...checked, ...changes.map((f) => f.path)]) : new Set([...checked].filter((p) => !changes.some((f) => f.path === p))))} />
          Changes <span className="badge">{changes.length}</span>
        </div>
        {changes.map(row)}
        {unversioned.length > 0 && (
          <>
            <div className="section-title row">Unversioned Files <span className="badge">{unversioned.length}</span></div>
            {unversioned.map(row)}
          </>
        )}
        {!g.files.length && <Empty title="No local changes" />}
      </div>
      <div className="col" style={{ padding: 10, borderTop: '1px solid var(--border)', gap: 8 }}>
        <div className="row">
          <label className="check" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} /> Amend
          </label>
          <span className="spacer" />
          <button
            className="btn small"
            title="Generate commit message with AI"
            disabled={aiBusy}
            onClick={async () => {
              setAiBusy(true)
              try {
                if (checked.size) await invoke('git:stage', root, [...checked])
                setMsg(await commitMessage())
              } catch (e) {
                notify('warning', 'AI commit message', errorText(e))
              } finally {
                setAiBusy(false)
              }
            }}
          >
            <Sparkles size={12} /> {aiBusy ? 'Writing…' : 'Generate'}
          </button>
        </div>
        <textarea className="input" rows={4} placeholder="Commit message" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.metaKey && void doCommit(false)} />
        <div className="row">
          <button className="btn primary" disabled={busy || !msg.trim() || (!checked.size && !amend)} onClick={() => void doCommit(false)}>
            <GitCommitHorizontal size={14} /> Commit
          </button>
          <button className="btn" disabled={busy || !msg.trim() || (!checked.size && !amend)} onClick={() => void doCommit(true)}>
            Commit and Push…
          </button>
        </div>
      </div>
    </>
  )
}
