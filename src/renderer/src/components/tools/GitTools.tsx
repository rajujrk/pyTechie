import { Archive, FileDiff, FolderInput, GitBranch, GitCommitHorizontal, RefreshCw, RotateCcw, Sparkles, Undo2, Upload, Download, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { basename, dirname, invoke, joinPath } from '../../api'
import { commitMessage } from '../../services/ai'
import { openFile, openVirtualTab, saveAll } from '../../services/editor'
import * as git from '../../services/git'
import { errorText, getState, notify, updateProjectCfg, useStore } from '../../store'
import { askForm } from '../dialogs/Ask'
import { Empty, FileIcon, PanelHead, showMenu, Twisty } from '../common'

const LABEL: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '?': 'Unversioned', U: 'Conflict' }

const DEFAULT_LIST = 'Changes'

/** Changelists: named groups of changed files; files in no list belong to the active one. */
async function moveToChangelist(paths: string[]): Promise<void> {
  const cfg = getState().cfg
  const lists = cfg.changelists ?? []
  const names = [...new Set([DEFAULT_LIST, ...lists.map((l) => l.name)])]
  const r = await askForm({
    title: 'Move to Another Changelist',
    message: paths.length === 1 ? paths[0] : `${paths.length} files`,
    fields: [
      { key: 'list', label: 'Changelist', type: 'select', value: names[0], options: [...names.map((n) => ({ value: n, label: n })), { value: '', label: '(new changelist…)' }] },
      { key: 'name', label: 'New changelist name', value: '', placeholder: 'Only for a new changelist' }
    ],
    okLabel: 'Move'
  })
  if (!r) return
  const target = (String(r.list) || String(r.name ?? '')).trim()
  if (!target) return void notify('warning', 'Enter a name for the new changelist')
  const without = lists.map((l) => ({ ...l, files: l.files.filter((f) => !paths.includes(f)) }))
  const next = without.some((l) => l.name === target) ? without.map((l) => (l.name === target ? { ...l, files: [...l.files, ...paths] } : l)) : [...without, { name: target, files: paths }]
  await updateProjectCfg({ changelists: next.filter((l) => l.files.length || l.name === (cfg.activeChangelist ?? DEFAULT_LIST) || l.name === target) })
}

type Stash = { ref: string; message: string; branch: string; time: number }

/** Stashes: view files and diffs, apply / pop / drop. */
function StashPanel({ root, onChange }: { root: string; onChange: () => void }): JSX.Element {
  const files = useStore((s) => s.git.files)
  const [list, setList] = useState<Stash[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [content, setContent] = useState<Record<string, Array<{ status: string; path: string }>>>({})
  const [keepIndex, setKeepIndex] = useState(false)
  const load = (): void => void invoke<Stash[]>('git:stashList', root).then(setList).catch(() => setList([]))
  useEffect(load, [root, files.length])
  const run = async (args: string[], done: string): Promise<void> => {
    try {
      await invoke('git:exec', root, ['stash', ...args])
      notify('success', done)
    } catch (e) {
      notify('error', `git stash ${args[0]} failed`, `${errorText(e)}\n\nConflicts are listed in the Commit window.`)
    }
    setOpen(null)
    load()
    onChange()
  }
  const toggle = async (ref: string): Promise<void> => {
    if (open === ref) return setOpen(null)
    setOpen(ref)
    if (!content[ref]) setContent({ ...content, [ref]: await invoke<Array<{ status: string; path: string }>>('git:stashFiles', root, ref).catch(() => []) })
  }
  const diff = async (s: Stash, f: { status: string; path: string }): Promise<void> => {
    // stash commit: ^1 = HEAD when stashed, ^3 = untracked files (when stashed with -u)
    const original = (await invoke<string | null>('git:show', root, f.path, `${s.ref}^1`)) ?? ''
    const modified = (await invoke<string | null>('git:show', root, f.path, s.ref)) ?? (await invoke<string | null>('git:show', root, f.path, `${s.ref}^3`)) ?? ''
    openVirtualTab('diff', `${basename(f.path)} (${s.ref})`, { path: joinPath(root, f.path), original, modified, label: `${s.ref}^ ↔ ${s.ref}` }, `stash:${s.ref}:${f.path}`)
  }
  if (list && !list.length) return <Empty icon={<Archive size={22} />} title="No stashes">Stash changes from the Changes tab to put them aside.</Empty>
  return (
    <div className="panel-body tree">
      <label className="check faint" style={{ padding: '4px 12px', fontSize: 12 }}><input type="checkbox" checked={keepIndex} onChange={(e) => setKeepIndex(e.target.checked)} /> Restore staged state when applying</label>
      {(list ?? []).map((s) => (
        <div key={s.ref}>
          <div className="tree-row stash-row" onClick={() => void toggle(s.ref)}>
            <Twisty open={open === s.ref} />
            <Archive size={13} className="faint" />
            <span className="name">{s.message || s.ref}</span>
            <span className="meta">{s.branch} · {new Date(s.time).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
            <button className="btn small" title="Apply and keep the stash" onClick={(e) => (e.stopPropagation(), void run(['apply', ...(keepIndex ? ['--index'] : []), s.ref], `Applied ${s.ref}`))}>Apply</button>
            <button className="btn small" title="Apply and drop the stash" onClick={(e) => (e.stopPropagation(), void run(['pop', ...(keepIndex ? ['--index'] : []), s.ref], `Popped ${s.ref}`))}>Pop</button>
            <button className="btn small danger" onClick={async (e) => {
              e.stopPropagation()
              if ((await invoke<number>('dialog:confirm', `Drop ${s.message || s.ref}?`, 'The stashed changes are deleted.', ['Drop', 'Cancel'])) === 0) await run(['drop', s.ref], `Dropped ${s.ref}`)
            }}>Drop</button>
          </div>
          {open === s.ref && (content[s.ref] ?? []).map((f) => (
            <div key={f.path} className={`tree-row stash-file git-${f.status === 'A' ? 'A' : f.status === 'D' ? 'D' : 'M'}`} style={{ paddingLeft: 40 }} onClick={() => void diff(s, f)} title="Show diff">
              <FileIcon path={f.path} />
              <span className="name">{basename(f.path)}</span>
              <span className="meta">{dirname(f.path) === f.path ? '' : dirname(f.path)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function CommitView(): JSX.Element {
  const g = useStore((s) => s.git)
  const cfg = useStore((s) => s.cfg)
  const [tab, setTab] = useState<'changes' | 'stash'>('changes')
  const [stashCount, setStashCount] = useState(0)
  const [collapsedLists, setCollapsedLists] = useState<Set<string>>(new Set())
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
  useEffect(() => {
    if (g.isRepo) void invoke<Stash[]>('git:stashList', root).then((l) => setStashCount(l.length)).catch(() => setStashCount(0))
  }, [g.isRepo, g.files.length, root, tab])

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

  // changelists: files in no named list belong to the active one
  const active = cfg.activeChangelist ?? DEFAULT_LIST
  const named = cfg.changelists ?? []
  const listOf = (p: string): string => named.find((l) => l.files.includes(p))?.name ?? active
  const listNames = [...new Set([active, ...named.map((l) => l.name), ...changes.map((f) => listOf(f.path))])]
  const listMenu = (e: React.MouseEvent, name: string): void =>
    showMenu(e, [
      { label: 'Set Active Changelist', disabled: name === active, run: () => void updateProjectCfg({ activeChangelist: name }) },
      { label: 'New Changelist…', run: async () => {
        const r = await askForm({ title: 'New Changelist', fields: [{ key: 'name', label: 'Name', value: '' }], checks: [{ key: 'active', label: 'Make active', value: true }], okLabel: 'Create' })
        const n = String(r?.name ?? '').trim()
        if (!r || !n || listNames.includes(n)) return
        await updateProjectCfg({ changelists: [...named, { name: n, files: [] }], ...(r.active ? { activeChangelist: n } : {}) })
      } },
      { label: 'Rename Changelist…', run: async () => {
        const r = await askForm({ title: 'Rename Changelist', fields: [{ key: 'name', label: 'Name', value: name }], okLabel: 'Rename' })
        const n = String(r?.name ?? '').trim()
        if (!r || !n || n === name) return
        const exists = named.some((l) => l.name === name)
        await updateProjectCfg({ changelists: exists ? named.map((l) => (l.name === name ? { ...l, name: n } : l)) : [...named, { name: n, files: [] }], ...(active === name ? { activeChangelist: n } : {}) })
      } },
      'sep',
      { label: 'Delete Changelist', disabled: name === active, run: () => void updateProjectCfg({ changelists: named.filter((l) => l.name !== name) }) }
    ])
  const stashChanges = async (): Promise<void> => {
    const partial = checked.size > 0 && checked.size < g.files.length
    const r = await askForm({
      title: 'Stash Changes',
      fields: [{ key: 'message', label: 'Message', value: '', placeholder: 'What these changes are' }],
      checks: [
        { key: 'untracked', label: 'Include unversioned files', value: false },
        { key: 'keepIndex', label: 'Keep staged changes in the working tree', value: false },
        ...(partial ? [{ key: 'only', label: `Only the ${checked.size} checked file${checked.size > 1 ? 's' : ''}`, value: true }] : [])
      ],
      okLabel: 'Create Stash'
    })
    if (!r) return
    await saveAll()
    const args = ['stash', 'push', ...(String(r.message ?? '').trim() ? ['-m', String(r.message).trim()] : []), ...(r.untracked ? ['-u'] : []), ...(r.keepIndex ? ['--keep-index'] : []), ...(partial && r.only ? ['--', ...checked] : [])]
    try {
      await invoke('git:exec', root, args)
      notify('success', 'Changes stashed', String(r.message ?? '') || undefined)
      await git.refreshGit()
      setTab('stash')
    } catch (e) {
      notify('error', 'git stash failed', errorText(e))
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
            ...(c !== '?' ? [{ label: 'Move to Another Changelist…', icon: <FolderInput size={14} />, run: () => void moveToChangelist([f.path]) }] : []),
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
        <button className="icon-btn sm" title="Stash Changes…" disabled={!g.files.length} onClick={() => void stashChanges()}><Archive size={13} /></button>
        <button className="icon-btn sm" title="Refresh" onClick={() => void git.refreshGit()}><RefreshCw size={13} /></button>
        <button className="icon-btn sm" title="Rollback selected" disabled={!checked.size} onClick={() => void rollback([...checked])}><RotateCcw size={13} /></button>
        <button className="icon-btn sm" title="Pull" onClick={() => void git.pull()}><Download size={13} /></button>
        <button className="icon-btn sm" title="Push" onClick={() => void git.push()}><Upload size={13} /></button>
      </PanelHead>
      <div className="subtabs commit-tabs">
        <span className={`subtab${tab === 'changes' ? ' on' : ''}`} onClick={() => setTab('changes')}>Changes</span>
        <span className={`subtab${tab === 'stash' ? ' on' : ''}`} onClick={() => setTab('stash')}>Stash{stashCount ? <span className="badge" style={{ marginLeft: 4 }}>{stashCount}</span> : null}</span>
      </div>
      {tab === 'stash' ? (
        <StashPanel root={root} onChange={() => void git.refreshGit()} />
      ) : (
      <>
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
        {listNames.map((name) => {
          const items = changes.filter((f) => listOf(f.path) === name)
          if (!items.length && name !== active && listNames.length > 1) return null
          const all = items.length > 0 && items.every((f) => checked.has(f.path))
          return (
            <div key={name}>
              <div className="section-title row changelist-head" onContextMenu={(e) => listMenu(e, name)} onClick={() => setCollapsedLists((c) => { const n = new Set(c); if (n.has(name)) n.delete(name); else n.add(name); return n })}>
                <Twisty open={!collapsedLists.has(name)} />
                <input type="checkbox" checked={all} title={`Commit the files in ${name}`} onClick={(e) => e.stopPropagation()} onChange={(e) => setChecked(e.target.checked ? new Set([...checked, ...items.map((f) => f.path)]) : new Set([...checked].filter((p) => !items.some((f) => f.path === p))))} />
                <span className="changelist-name">{name}</span>
                {name === active && listNames.length > 1 && <span className="faint" style={{ fontSize: 11 }}>active</span>}
                <span className="badge">{items.length}</span>
              </div>
              {!collapsedLists.has(name) && items.map(row)}
            </div>
          )
        })}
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
      )}
    </>
  )
}
