import {
  ArrowDownWideNarrow, CaseSensitive, Check, ChevronDown, ChevronRight, Cloud, Copy, Download, Eye, FileDiff, Folder, GitBranch, GitCompare,
  GitFork, PanelLeftClose, PanelLeftOpen, PanelRight, Plus, Regex, RefreshCw, Search, Settings2, Star, Tag, Trash2, X
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { layoutGraph, type GraphRow } from '../../../../shared/graph'
import { basename, dirname, invoke, joinPath } from '../../api'
import * as git from '../../services/git'
import { errorText, notify, useStore } from '../../store'
import { Empty, FileIcon, Modal, PanelHead, showMenu, Splitter, type MenuItem } from '../common'
import { askForm, askText, closeModal, openModal } from '../dialogs/Ask'

// ------------------------------------------------------------------------------------- types
interface Commit {
  hash: string
  parents: string[]
  author: string
  email: string
  authorTime: number
  committer: string
  committerEmail: string
  commitTime: number
  subject: string
  refs: string[]
}
interface Ref { ref: string; name: string; hash: string; kind: 'local' | 'remote' | 'tag'; upstream: string; ahead: number; behind: number; gone: boolean; current: boolean; time: number }
interface Refs { refs: Ref[]; remotes: string[]; head: string }
interface FileChange { status: string; path: string; old?: string }
interface Filters { text: string; regex: boolean; matchCase: boolean; branches: string[]; authors: string[]; since: string; until: string; paths: string[]; range: string; rangeLabel: string; hashes: string[] }
type ChangesMode = { kind: 'commits' } | { kind: 'compare'; title: string; original: string; modified?: string; files: FileChange[] }
type Step = { action: string; hash: string; message?: string }

const ROW = 22
const LANE = 13
const PAGE = 1000
const COLORS = ['#3dd6b5', '#8b7cf6', '#e9b44c', '#5aa7ff', '#f0616d', '#4fc38a', '#f28cd1', '#56c7e8']
const NO_FILTERS: Filters = { text: '', regex: false, matchCase: false, branches: [], authors: [], since: '', until: '', paths: [], range: '', rangeLabel: '', hashes: [] }

const DEFAULT_OPTS = {
  showBranches: true, groupByDir: true, showTags: true, filterOnSelect: false, navigateOnSelect: true,
  showDetails: true, colAuthor: true, colDate: true, colHash: false, commitTimestamp: false, compactRefs: true,
  refsLeft: false, hlMine: true, dimMerges: true, boldCurrent: true, order: 'topo' as 'topo' | 'date', changesByDir: true,
  branchesWidth: 240, detailsWidth: 340
}
type Opts = typeof DEFAULT_OPTS

function loadJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? { ...fallback, ...JSON.parse(v) } : fallback
  } catch {
    return fallback
  }
}

const fmtTime = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}
const short = (h: string): string => h.slice(0, 8)

/** %D decorations with full ref names → labels for the row */
function parseRefs(refs: string[]): Array<{ kind: 'head' | 'local' | 'remote' | 'tag'; name: string }> {
  const out: Array<{ kind: 'head' | 'local' | 'remote' | 'tag'; name: string }> = []
  for (let r of refs) {
    if (r === 'HEAD') { out.push({ kind: 'head', name: 'HEAD' }); continue }
    if (r.startsWith('HEAD -> ')) { out.push({ kind: 'head', name: 'HEAD' }); r = r.slice(8) }
    if (r.startsWith('tag: ')) out.push({ kind: 'tag', name: r.slice(5).replace('refs/tags/', '') })
    else if (r.startsWith('refs/heads/')) out.push({ kind: 'local', name: r.slice(11) })
    else if (r.startsWith('refs/remotes/')) { if (!r.endsWith('/HEAD')) out.push({ kind: 'remote', name: r.slice(13) }) }
  }
  return out
}

// ------------------------------------------------------------------------------------- view
export function GitLogView(): JSX.Element {
  const g = useStore((s) => s.git)
  const root = useStore((s) => s.project?.root ?? '')
  const [opts, setOptsState] = useState<Opts>(() => loadJson('pytechie.gitlog.opts', DEFAULT_OPTS))
  const setOpts = (patch: Partial<Opts>): void => setOptsState((o) => {
    const n = { ...o, ...patch }
    try { localStorage.setItem('pytechie.gitlog.opts', JSON.stringify(n)) } catch { /* private mode */ }
    return n
  })
  const [favorites, setFavoritesState] = useState<string[]>(() => loadJson<{ v: string[] }>(`pytechie.gitlog.fav:${root}`, { v: ['master', 'main'] }).v)
  const setFavorites = (v: string[]): void => {
    setFavoritesState(v)
    try { localStorage.setItem(`pytechie.gitlog.fav:${root}`, JSON.stringify({ v })) } catch { /* private mode */ }
  }
  const [refs, setRefs] = useState<Refs>({ refs: [], remotes: [], head: '' })
  const [commits, setCommits] = useState<Commit[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [sel, setSel] = useState<string[]>([])
  const [anchor, setAnchor] = useState<string | null>(null)
  const [identity, setIdentity] = useState({ name: '', email: '' })
  const [authors, setAuthors] = useState<string[]>([])
  const [repoState, setRepoState] = useState<string | null>(null)
  const [changesMode, setChangesMode] = useState<ChangesMode>({ kind: 'commits' })
  const [selRef, setSelRef] = useState<Ref | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const loadSeq = useRef(0)

  const query = useCallback((skip: number) => ({
    max: PAGE, skip, order: opts.order, text: filters.text, regex: filters.regex, matchCase: filters.matchCase,
    authors: filters.authors, since: filters.since, until: filters.until, branches: filters.branches, range: filters.range, paths: filters.paths, hashes: filters.hashes
  }), [filters, opts.order])

  const reload = useCallback(async () => {
    if (!root) return
    const seq = ++loadSeq.current
    setLoading(true)
    try {
      const [r, list, st] = await Promise.all([
        invoke<Refs>('git:refs', root).catch(() => ({ refs: [], remotes: [], head: '' })),
        invoke<Commit[]>('git:logQuery', root, query(0)).catch(() => []),
        invoke<string | null>('git:state', root).catch(() => null)
      ])
      if (seq !== loadSeq.current) return
      setRefs(r)
      setCommits(list)
      setHasMore(list.length >= PAGE)
      setRepoState(st)
      setSel((s) => s.filter((h) => list.some((c) => c.hash === h)))
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [root, query])

  const loadMore = useCallback(async (): Promise<void> => {
    if (loading || !hasMore) return
    setLoading(true)
    const more = await invoke<Commit[]>('git:logQuery', root, query(commits.length)).catch(() => [])
    setCommits((c) => [...c, ...more])
    setHasMore(more.length >= PAGE)
    setLoading(false)
  }, [loading, hasMore, root, query, commits.length])

  useEffect(() => {
    if (g.isRepo) void reload()
  }, [g.isRepo, g.branch, g.ahead, g.behind, reload])
  useEffect(() => {
    const r = (): void => void reload()
    window.addEventListener('pytechie:gitRefreshed', r)
    return () => window.removeEventListener('pytechie:gitRefreshed', r)
  }, [reload])
  useEffect(() => {
    if (!root || !g.isRepo) return
    void invoke<{ name: string; email: string }>('git:identity', root).then(setIdentity).catch(() => undefined)
    void invoke<string[]>('git:authors', root).then(setAuthors).catch(() => undefined)
  }, [root, g.isRepo])

  // requests from the editor: file history, selection history, "show commit" from annotations
  const pendingSelect = useRef<string | null>(null)
  useEffect(() => {
    const h = (e: Event): void => {
      const d = (e as CustomEvent<{ paths?: string[]; hashes?: string[]; select?: string; label?: string }>).detail
      if (d.select) {
        pendingSelect.current = d.select
        setFilters((f) => (f === NO_FILTERS ? f : NO_FILTERS))
        setTick((n) => n + 1)
      } else setFilters({ ...NO_FILTERS, paths: d.paths ?? [], hashes: d.hashes ?? [], rangeLabel: d.label ?? '' })
    }
    window.addEventListener('pytechie:gitLog', h)
    return () => window.removeEventListener('pytechie:gitLog', h)
  }, [])
  const [tick, setTick] = useState(0)

  const graph = useMemo<GraphRow[]>(() => layoutGraph(commits), [commits])
  const byHash = useMemo(() => new Map(commits.map((c, i) => [c.hash, i])), [commits])
  // commits reachable from HEAD within what is loaded (bold "current branch" highlight, rewrite actions)
  const inHead = useMemo(() => {
    const set = new Set<string>()
    const stack = refs.head ? [refs.head] : []
    while (stack.length) {
      const h = stack.pop()!
      if (set.has(h) || !byHash.has(h)) continue
      set.add(h)
      stack.push(...commits[byHash.get(h)!].parents)
    }
    return set
  }, [refs.head, byHash, commits])
  const current = refs.refs.find((r) => r.current)
  useEffect(() => {
    const h = pendingSelect.current
    if (h && byHash.has(h)) {
      pendingSelect.current = null
      const i = byHash.get(h)!
      setSel([h])
      setAnchor(h)
      setChangesMode({ kind: 'commits' })
      requestAnimationFrame(() => {
        const el = listRef.current
        if (el) el.scrollTop = Math.max(0, i * ROW - el.clientHeight / 3)
      })
    }
  }, [byHash, tick])
  const selected = useMemo(() => sel.map((h) => commits[byHash.get(h) ?? -1]).filter(Boolean), [sel, commits, byHash])
  const oldestFirst = (cs: Commit[]): Commit[] => [...cs].sort((a, b) => (byHash.get(b.hash) ?? 0) - (byHash.get(a.hash) ?? 0))

  // ------------------------------------------------------------------------ operations
  const op = async (label: string, args: string[], success?: string, progress = false): Promise<boolean> => {
    try {
      await git.withGitProgress(label, () => invoke('git:exec', root, args, { progress }))
      if (success) notify('success', success)
      return true
    } catch (e) {
      notify('error', `${label} failed`, errorText(e))
      return false
    } finally {
      await git.refreshGit()
      await reload()
    }
  }
  const confirm = (message: string, detail: string, buttons = ['OK', 'Cancel']): Promise<number> => invoke<number>('dialog:confirm', message, detail, buttons)

  const select = (hash: string, scroll = true): void => {
    setSel([hash])
    setAnchor(hash)
    setChangesMode({ kind: 'commits' })
    const i = byHash.get(hash)
    if (scroll && i !== undefined && listRef.current) {
      const el = listRef.current
      if (i * ROW < el.scrollTop || i * ROW > el.scrollTop + el.clientHeight - ROW * 2) el.scrollTop = Math.max(0, i * ROW - el.clientHeight / 3)
    }
  }

  const goTo = async (target: string): Promise<void> => {
    let hash = refs.refs.find((r) => r.name === target)?.hash
    if (!hash) hash = (await invoke<string>('git:exec', root, ['rev-parse', '--verify', '-q', `${target}^{commit}`]).catch(() => '')).trim()
    if (!hash) return void notify('warning', `${target} not found`)
    if (byHash.has(hash)) return select(hash)
    void notify('info', `Commit ${short(hash)} doesn't match the filters or isn't loaded`, 'Clear filters or scroll to load more history.')
  }

  const rewriteOk = (c: Commit): boolean => inHead.has(c.hash) && !repoState

  const resetTo = async (c: Commit): Promise<void> => {
    const choice = await confirm(`Reset ${current?.name ?? 'HEAD'} to ${short(c.hash)}?`, 'Mixed: keep changes unstaged · Soft: keep changes staged · Hard: discard all changes · Keep: keep local changes, stop if they conflict.', ['Mixed', 'Soft', 'Hard', 'Keep', 'Cancel'])
    const mode = ['--mixed', '--soft', '--hard', '--keep'][choice]
    if (!mode) return
    if (mode === '--hard' && (await confirm('Discard all local changes?', 'Uncommitted work is lost by a hard reset.', ['Reset Hard', 'Cancel'])) !== 0) return
    await op('Reset', ['reset', mode, c.hash], `Reset to ${short(c.hash)}`)
  }

  /** First-parent chain HEAD → oldest, returned oldest-first (null when oldest is not on it). */
  const chainToHead = (oldest: Commit): Commit[] | null => {
    const chain: Commit[] = []
    let h: string | undefined = refs.head
    while (h && byHash.has(h)) {
      const c: Commit = commits[byHash.get(h)!]
      chain.push(c)
      if (c.hash === oldest.hash) return chain.reverse()
      h = c.parents[0]
    }
    return null
  }
  const linearChain = (label: string, oldest: Commit, must: Commit[] = []): Commit[] | null => {
    const chain = chainToHead(oldest)
    if (!chain || must.some((m) => !chain.includes(m))) { notify('warning', label, 'The commits must be on the first-parent history of the current branch.'); return null }
    if (chain.some((c) => c.parents.length > 1)) { notify('warning', label, 'History containing merge commits cannot be rewritten here — use the terminal for this rebase.'); return null }
    return chain
  }

  const runRebase = async (label: string, oldest: Commit, todo: Step[]): Promise<void> => {
    try {
      await invoke('git:rebaseTodo', root, oldest.parents[0] ?? '--root', todo)
      notify('success', label)
    } catch (e) {
      notify('error', `${label} failed`, `${errorText(e)}\n\nResolve conflicts, then use Continue or Abort in the Git Log.`)
    } finally {
      await git.refreshGit()
      await reload()
    }
  }

  const reword = async (c: Commit): Promise<void> => {
    const body = await invoke<{ body: string }>('git:commitDetails', root, c.hash).then((d) => d.body).catch(() => c.subject)
    const r = await askForm({ title: 'Edit Commit Message', fields: [{ key: 'm', label: `Commit ${short(c.hash)}`, value: body, type: 'textarea' }], okLabel: 'Change' })
    const message = typeof r?.m === 'string' ? r.m.trim() : ''
    if (!message) return
    if (c.hash === refs.head) return void (await op('Edit commit message', ['commit', '--amend', '--only', '-m', message], 'Commit message updated'))
    const chain = linearChain('Edit commit message', c)
    if (chain) await runRebase('Commit message updated', c, chain.map((x) => (x.hash === c.hash ? { action: 'reword', hash: x.hash, message } : { action: 'pick', hash: x.hash })))
  }

  const dropCommits = async (many: Commit[]): Promise<void> => {
    if ((await confirm(`Drop ${many.length} commit${many.length > 1 ? 's' : ''}?`, 'The commits are removed from the branch history.', ['Drop', 'Cancel'])) !== 0) return
    const oldest = oldestFirst(many)[0]
    const chain = linearChain('Drop commits', oldest, many)
    if (chain) await runRebase(`Dropped ${many.length} commit${many.length > 1 ? 's' : ''}`, oldest, chain.map((x) => ({ action: many.includes(x) ? 'drop' : 'pick', hash: x.hash })))
  }

  const squashSelected = async (many: Commit[]): Promise<void> => {
    const ordered = oldestFirst(many)
    const chain = linearChain('Squash commits', ordered[0], ordered)
    if (!chain) return
    const bodies = await Promise.all(ordered.map((c) => invoke<{ body: string }>('git:commitDetails', root, c.hash).then((d) => d.body).catch(() => c.subject)))
    const r = await askForm({ title: `Squash ${many.length} Commits`, fields: [{ key: 'm', label: 'Commit message', value: bodies.join('\n\n'), type: 'textarea' }], okLabel: 'Squash' })
    const message = typeof r?.m === 'string' ? r.m.trim() : ''
    if (!message) return
    // the oldest selected commit gets the combined message; the other selected commits are moved
    // right after it as fixups (fixup keeps the target's message); unselected commits follow
    const todo: Step[] = [
      { action: 'reword', hash: ordered[0].hash, message },
      ...ordered.slice(1).map((c) => ({ action: 'fixup', hash: c.hash })),
      ...chain.filter((c) => !many.includes(c)).map((c) => ({ action: 'pick', hash: c.hash }))
    ]
    await runRebase(`Squashed ${many.length} commits`, ordered[0], todo)
  }

  /** commit staged changes as fixup!/squash! of the target, then fold it in like --autosquash */
  const foldStaged = async (target: Commit, kind: 'fixup' | 'squash'): Promise<void> => {
    if (!(await op(kind === 'fixup' ? 'Fixup' : 'Squash', ['commit', `--${kind}=${target.hash}`]))) return
    const head = (await invoke<string>('git:exec', root, ['rev-parse', 'HEAD'])).trim()
    const chain = linearChain(kind === 'fixup' ? 'Fixup' : 'Squash', target)
    if (!chain) return
    const todo: Step[] = []
    for (const c of chain) {
      todo.push({ action: 'pick', hash: c.hash })
      if (c.hash === target.hash) todo.push({ action: kind, hash: head })
    }
    await runRebase(kind === 'fixup' ? 'Staged changes folded into the commit' : 'Staged changes squashed into the commit', target, todo.filter((s, i) => !(s.hash === head && s.action === 'pick' && i > 0)))
  }

  const newBranch = async (from: string, label: string): Promise<void> => {
    const r = await askForm({ title: `New Branch from ${label}`, fields: [{ key: 'name', label: 'Branch name', placeholder: 'feature/…' }], checks: [{ key: 'checkout', label: 'Checkout branch', value: true }], okLabel: 'Create' })
    const name = typeof r?.name === 'string' ? r.name.trim() : ''
    if (!name) return
    await op('New branch', r!.checkout ? ['checkout', '-b', name, from] : ['branch', name, from], `Created ${name}`)
  }

  const newTag = async (c: Commit): Promise<void> => {
    const r = await askForm({ title: `New Tag on ${short(c.hash)}`, fields: [{ key: 'name', label: 'Tag name', placeholder: 'v1.0.0' }, { key: 'msg', label: 'Message (creates an annotated tag)', type: 'textarea' }], okLabel: 'Create Tag' })
    const name = typeof r?.name === 'string' ? r.name.trim() : ''
    if (!name) return
    const msg = typeof r?.msg === 'string' ? r.msg.trim() : ''
    await op('New tag', msg ? ['tag', '-a', name, '-m', msg, c.hash] : ['tag', name, c.hash], `Tagged ${short(c.hash)} as ${name}`)
  }

  const createPatch = async (cs: Commit[]): Promise<void> => {
    const ordered = oldestFirst(cs)
    let patch = ''
    for (const c of ordered) patch += await invoke<string>('git:exec', root, ['format-patch', '-1', '--stdout', c.hash])
    const dest = await invoke<string | null>('dialog:saveFile', joinPath(root, `${short(ordered[ordered.length - 1].hash)}.patch`))
    if (!dest) return
    await invoke('fs:writeFile', dest, patch)
    notify('success', 'Patch saved', dest)
  }

  const pushUpTo = async (c: Commit): Promise<void> => {
    if (!current) return void notify('warning', 'Push', 'Not on a branch (detached HEAD).')
    const [remote, ...rest] = (current.upstream || `${refs.remotes[0] ?? 'origin'}/${current.name}`).split('/')
    const target = rest.join('/') || current.name
    if ((await confirm(`Push commits up to ${short(c.hash)} to ${remote}/${target}?`, 'Later local commits stay unpushed.', ['Push', 'Cancel'])) !== 0) return
    await op('Push', ['push', ...(current.upstream ? [] : ['-u']), remote, `${c.hash}:refs/heads/${target}`], `Pushed up to ${short(c.hash)}`, true)
  }

  const compareWithLocal = async (c: Commit): Promise<void> => {
    const files = await invoke<FileChange[]>('git:diffFiles', root, [c.hash]).catch(() => [])
    setChangesMode({ kind: 'compare', title: `${short(c.hash)} ↔ working tree`, original: c.hash, files })
  }
  const compareVersions = async (a: Commit, b: Commit): Promise<void> => {
    const [older, newer] = oldestFirst([a, b])
    const files = await invoke<FileChange[]>('git:diffFiles', root, [older.hash, newer.hash]).catch(() => [])
    setChangesMode({ kind: 'compare', title: `${short(older.hash)} ↔ ${short(newer.hash)}`, original: older.hash, modified: newer.hash, files })
  }

  const interactiveRebase = (c: Commit): void => {
    const chain = linearChain('Interactive rebase', c)
    if (chain) openModal(<RebaseDialog commits={chain} onRun={(todo) => { closeModal(); void runRebase('Rebase finished', c, todo) }} />)
  }

  const commitMenu = (e: React.MouseEvent, c: Commit): void => {
    const many = selected.length > 1 && selected.includes(c) ? selected : [c]
    const isHead = c.hash === refs.head
    const ok = rewriteOk(c)
    const items: MenuItem[] = [
      { label: 'Copy Revision Number', icon: <Copy size={14} />, keys: '⇧⌘C', run: () => void navigator.clipboard.writeText(many.map((x) => x.hash).join(' ')) },
      { label: 'Create Patch…', run: () => void createPatch(many) },
      { label: many.length > 1 ? `Cherry-Pick ${many.length} Commits` : 'Cherry-Pick', disabled: many.every((x) => inHead.has(x.hash)) || !!repoState, run: () => void op('Cherry-pick', ['cherry-pick', ...oldestFirst(many).map((x) => x.hash)], 'Cherry-picked') },
      'sep',
      { label: 'Checkout Revision', disabled: many.length > 1, run: async () => { if ((await confirm(`Checkout ${short(c.hash)}?`, 'You will be in "detached HEAD" state. Create a branch to keep new commits.', ['Checkout', 'Cancel'])) === 0) await op('Checkout', ['checkout', c.hash], `HEAD is now at ${short(c.hash)}`) } },
      { label: 'Compare with Local', disabled: many.length > 1, run: () => void compareWithLocal(c) },
      { label: 'Compare Versions', disabled: many.length !== 2, run: () => void compareVersions(many[0], many[1]) },
      'sep',
      { label: 'Reset Current Branch to Here…', disabled: many.length > 1 || !!repoState, run: () => void resetTo(c) },
      { label: many.length > 1 ? `Revert ${many.length} Commits` : 'Revert Commit', disabled: !!repoState, run: () => void op('Revert', ['revert', '--no-edit', ...(c.parents.length > 1 ? ['-m', '1'] : []), ...many.map((x) => x.hash)], 'Reverted') },
      { label: 'Undo Commit…', disabled: !isHead || many.length > 1 || !c.parents.length || !!repoState, run: async () => { if ((await confirm('Undo the last commit?', 'Its changes stay in the working tree, staged.', ['Undo Commit', 'Cancel'])) === 0) await op('Undo commit', ['reset', '--soft', 'HEAD~1'], 'Commit undone — changes are staged') } },
      { label: 'Edit Commit Message…', keys: 'F2', disabled: many.length > 1 || !ok, run: () => void reword(c) },
      { label: 'Fixup with Staged Changes', disabled: many.length > 1 || !ok, run: () => void foldStaged(c, 'fixup') },
      { label: 'Squash Staged Changes Into…', disabled: many.length > 1 || !ok, run: () => void foldStaged(c, 'squash') },
      { label: many.length > 1 ? `Squash ${many.length} Commits…` : 'Squash Commits…', disabled: many.length < 2 || !many.every(rewriteOk), run: () => void squashSelected(many) },
      { label: many.length > 1 ? `Drop ${many.length} Commits` : 'Drop Commit', disabled: !many.every(rewriteOk), run: () => void dropCommits(many) },
      { label: 'Interactively Rebase from Here…', disabled: many.length > 1 || !ok, run: () => interactiveRebase(c) },
      'sep',
      { label: 'Push All up to Here…', disabled: many.length > 1 || !inHead.has(c.hash), run: () => void pushUpTo(c) },
      { label: 'New Branch…', icon: <GitBranch size={14} />, disabled: many.length > 1, run: () => void newBranch(c.hash, short(c.hash)) },
      { label: 'New Tag…', icon: <Tag size={14} />, disabled: many.length > 1, run: () => void newTag(c) },
      'sep',
      { label: 'Go to Parent Commit', keys: '←', disabled: !c.parents.length, run: () => void goTo(c.parents[0]) },
      { label: 'Go to Child Commit', keys: '→', disabled: !commits.some((x) => x.parents.includes(c.hash)), run: () => { const child = commits.find((x) => x.parents.includes(c.hash)); if (child) select(child.hash) } }
    ]
    showMenu(e, items)
  }

  // --------------------------------------------------------------------------- branches
  const checkoutRef = async (r: Ref): Promise<void> => {
    if (r.kind === 'remote') {
      const local = r.name.split('/').slice(1).join('/')
      const exists = refs.refs.some((x) => x.kind === 'local' && x.name === local)
      await op('Checkout', exists ? ['checkout', local] : ['checkout', '--track', r.name], `Checked out ${local}`)
    } else if (r.kind === 'tag') {
      if ((await confirm(`Checkout tag ${r.name}?`, 'You will be in "detached HEAD" state.', ['Checkout', 'Cancel'])) === 0) await op('Checkout', ['checkout', `refs/tags/${r.name}`], `Checked out ${r.name}`)
    } else await op('Checkout', ['checkout', r.name], `Checked out ${r.name}`)
  }
  const refName = (x: string): string => (x === 'HEAD' ? (current?.name ?? 'HEAD') : x)
  const compareRef = (r: Ref): void => setFilters({ ...NO_FILTERS, range: `HEAD..${r.name}`, rangeLabel: `Commits in '${r.name}' that are not in '${refName('HEAD')}'` })
  const diffRefWithWorkingTree = async (r: Ref): Promise<void> => {
    const files = await invoke<FileChange[]>('git:diffFiles', root, [r.name]).catch(() => [])
    setChangesMode({ kind: 'compare', title: `${r.name} ↔ working tree`, original: r.name, files })
  }
  const updateRef = async (r: Ref): Promise<void> => {
    if (r.current) return void (await git.pull())
    if (r.kind === 'remote') return void (await op('Fetch', ['fetch', r.name.split('/')[0], r.name.split('/').slice(1).join('/')], `Fetched ${r.name}`, true))
    const [remote, ...b] = r.upstream.split('/')
    await op('Update', ['fetch', remote, `${b.join('/')}:${r.name}`], `Updated ${r.name}`, true)
  }
  const pushRef = async (r: Ref): Promise<void> => {
    const remote = r.upstream?.split('/')[0] || refs.remotes[0] || 'origin'
    if (r.kind === 'tag') return void (await op('Push tag', ['push', remote, `refs/tags/${r.name}`], `Pushed tag ${r.name}`, true))
    await op('Push', ['push', ...(r.upstream ? [] : ['-u']), remote, r.name], `Pushed ${r.name}`, true)
  }
  const renameRef = async (r: Ref): Promise<void> => {
    const name = await askText(`Rename Branch '${r.name}'`, 'New name', r.name)
    if (!name || name === r.name) return
    if (await op('Rename', ['branch', '-m', r.name, name], `Renamed to ${name}`)) if (favorites.includes(r.name)) setFavorites(favorites.map((f) => (f === r.name ? name : f)))
  }
  const deleteRef = async (r: Ref): Promise<void> => {
    if (r.kind === 'tag') {
      const c = await confirm(`Delete tag ${r.name}?`, 'Optionally delete it on the remote too.', ['Delete Locally', 'Delete Locally and on Remote', 'Cancel'])
      if (c === 2) return
      if ((await op('Delete tag', ['tag', '-d', r.name], `Deleted tag ${r.name}`)) && c === 1) await op('Delete remote tag', ['push', refs.remotes[0] ?? 'origin', `:refs/tags/${r.name}`], undefined, true)
      return
    }
    if (r.kind === 'remote') {
      const [remote, ...b] = r.name.split('/')
      if ((await confirm(`Delete remote branch ${r.name}?`, `This runs "git push ${remote} --delete ${b.join('/')}".`, ['Delete', 'Cancel'])) === 0) await op('Delete remote branch', ['push', remote, '--delete', b.join('/')], `Deleted ${r.name}`, true)
      return
    }
    if ((await confirm(`Delete branch ${r.name}?`, '', ['Delete', 'Cancel'])) !== 0) return
    try {
      await invoke('git:exec', root, ['branch', '-d', r.name])
      notify('success', `Deleted ${r.name}`)
    } catch (e) {
      if (/not fully merged/.test(errorText(e)) && (await confirm(`${r.name} is not fully merged`, 'Delete it anyway? Its unmerged commits may be lost.', ['Force Delete', 'Cancel'])) === 0) await op('Delete branch', ['branch', '-D', r.name], `Deleted ${r.name}`)
      else if (!/not fully merged/.test(errorText(e))) notify('error', 'Delete failed', errorText(e))
    } finally {
      await reload()
    }
  }
  const toggleFavorite = (r: Ref): void => setFavorites(favorites.includes(r.name) ? favorites.filter((f) => f !== r.name) : [...favorites, r.name])

  const refMenu = (e: React.MouseEvent, r: Ref): void => {
    const cur = current?.name ?? 'HEAD'
    const isCur = r.current
    const items: MenuItem[] = [
      { label: 'Checkout', disabled: isCur, run: () => void checkoutRef(r) },
      { label: `New Branch from '${r.name}'…`, icon: <GitBranch size={14} />, run: () => void newBranch(r.kind === 'tag' ? `refs/tags/${r.name}` : r.name, r.name) },
      { label: `Checkout and Rebase onto '${cur}'`, disabled: isCur || r.kind !== 'local' || !current, run: async () => { if (await op('Checkout', ['checkout', r.name])) await op('Rebase', ['rebase', cur], `Rebased ${r.name} onto ${cur}`) } },
      'sep',
      { label: `Compare with '${cur}'`, icon: <GitCompare size={14} />, disabled: isCur, run: () => compareRef(r) },
      { label: 'Show Diff with Working Tree', icon: <FileDiff size={14} />, run: () => void diffRefWithWorkingTree(r) },
      'sep',
      { label: `Rebase '${cur}' onto '${r.name}'`, disabled: isCur || !current || !!repoState, run: () => void op('Rebase', ['rebase', r.name], `Rebased ${cur} onto ${r.name}`) },
      { label: `Merge '${r.name}' into '${cur}'`, disabled: isCur || !current || !!repoState, run: () => void op('Merge', ['merge', '--no-edit', r.name], `Merged ${r.name} into ${cur}`) },
      'sep',
      { label: 'Update', icon: <Download size={14} />, disabled: r.kind === 'tag' || (r.kind === 'local' && !r.upstream), run: () => void updateRef(r) },
      { label: r.kind === 'tag' ? 'Push Tag' : 'Push…', disabled: r.kind === 'remote', run: () => void pushRef(r) },
      { label: 'Rename…', disabled: r.kind !== 'local', run: () => void renameRef(r) },
      { label: r.kind === 'tag' ? 'Delete Tag…' : 'Delete…', icon: <Trash2 size={14} />, disabled: isCur, run: () => void deleteRef(r) },
      'sep',
      { label: favorites.includes(r.name) ? 'Remove from Favorites' : 'Add to Favorites', icon: <Star size={14} />, run: () => toggleFavorite(r) }
    ]
    showMenu(e, items)
  }

  const onRefSelect = (r: Ref): void => {
    setSelRef(r)
    if (opts.filterOnSelect) setFilters((f) => ({ ...f, branches: [r.kind === 'tag' ? `refs/tags/${r.name}` : r.name], range: '', rangeLabel: '' }))
    else if (opts.navigateOnSelect && byHash.has(r.hash)) select(r.hash)
  }

  // --------------------------------------------------------------------------- render
  if (!g.isRepo) return (<><PanelHead /><Empty icon={<GitBranch size={22} />} title="Not a Git repository"><button className="btn small" onClick={() => void git.initRepo()}>Create Git Repository</button></Empty></>)
  const filtered = filters.text || filters.branches.length || filters.authors.length || filters.since || filters.until || filters.paths.length || filters.range || filters.hashes.length
  const maxLanes = Math.min(14, graph.reduce((m, r) => Math.max(m, r.width), 1))

  return (
    <>
      <PanelHead title={<span className="row" style={{ gap: 6 }}>Git <span className="subtab on" style={{ padding: '1px 8px' }}>Log</span></span>}>
        <button className="icon-btn sm" title="Go to Hash/Branch/Tag" onClick={async () => { const t = await askText('Go to Hash/Branch/Tag', 'Hash, branch or tag'); if (t) await goTo(t) }}><Search size={13} /></button>
        <button className="icon-btn sm" title="Refresh" onClick={() => void reload()}><RefreshCw size={13} className={loading ? 'spin' : ''} /></button>
        <button className="icon-btn sm" title="View Options" onClick={(e) => showMenu(e, viewOptionsMenu(opts, setOpts))}><Eye size={13} /></button>
        <button className={`icon-btn sm${opts.showDetails ? ' active' : ''}`} title="Show Details" onClick={() => setOpts({ showDetails: !opts.showDetails })}><PanelRight size={13} /></button>
      </PanelHead>
      {repoState && (
        <div className="banner row gitlog-state">
          <span className="grow">A {repoState} is in progress. Resolve any conflicts in the Commit window, then continue — or abort to go back.</span>
          <button className="btn small primary" onClick={() => void op('Continue', repoState === 'merge' ? ['commit', '--no-edit'] : [repoState, '--continue'], `The ${repoState} continued`)}>Continue</button>
          <button className="btn small" onClick={() => void op('Abort', [repoState, '--abort'], `The ${repoState} was aborted`)}>Abort</button>
        </div>
      )}
      <div className="gitlog">
        {opts.showBranches ? (
          <>
            <BranchesPane
              width={opts.branchesWidth} refs={refs} favorites={favorites} opts={opts} setOpts={setOpts} selected={selRef}
              onSelect={onRefSelect} onMenu={refMenu}
              onFilter={(r) => setFilters({ ...NO_FILTERS, branches: [r.kind === 'tag' ? `refs/tags/${r.name}` : r.name] })}
              onNew={() => void newBranch(selRef ? (selRef.kind === 'tag' ? `refs/tags/${selRef.name}` : selRef.name) : 'HEAD', selRef?.name ?? current?.name ?? 'HEAD')}
              onUpdate={() => selRef && void updateRef(selRef)}
              onDelete={() => selRef && void deleteRef(selRef)}
              onCompare={() => selRef && compareRef(selRef)}
              onDiff={() => selRef && void diffRefWithWorkingTree(selRef)}
              onFavorite={() => selRef && toggleFavorite(selRef)}
            />
            <Splitter dir="v" onDrag={(d) => setOpts({ branchesWidth: Math.max(160, Math.min(520, opts.branchesWidth + d)) })} />
          </>
        ) : (
          <div className="gitlog-rail"><button className="icon-btn sm" title="Show Branches" onClick={() => setOpts({ showBranches: true })}><PanelLeftOpen size={14} /></button></div>
        )}
        <div className="gitlog-main">
          <FilterBar filters={filters} setFilters={setFilters} refs={refs} favorites={favorites} authors={authors} identity={identity} opts={opts} setOpts={setOpts} root={root} />
          {(filters.range || filters.rangeLabel) && (
            <div className="gitlog-range row">
              <GitCompare size={13} /> <span className="grow ellipsis">{filters.rangeLabel}</span>
              {filters.range && <button className="btn small" onClick={() => { const [a, b] = filters.range.split('..'); setFilters({ ...filters, range: `${b}..${a}`, rangeLabel: `Commits in '${refName(a)}' that are not in '${refName(b)}'` }) }}>Swap</button>}
              <button className="icon-btn sm" title="Close comparison" onClick={() => setFilters(NO_FILTERS)}><X size={13} /></button>
            </div>
          )}
          <div
            className="gitlog-list"
            ref={listRef}
            tabIndex={0}
            onKeyDown={(e) => {
              const i = sel.length ? (byHash.get(sel[sel.length - 1]) ?? -1) : -1
              if (e.key === 'ArrowDown' && i < commits.length - 1) { e.preventDefault(); select(commits[i + 1].hash) }
              else if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); select(commits[i - 1].hash) }
              else if (e.key === 'ArrowLeft' && selected[0]?.parents[0]) { e.preventDefault(); void goTo(selected[0].parents[0]) }
              else if (e.key === 'ArrowRight' && selected[0]) { const child = commits.find((x) => x.parents.includes(selected[0].hash)); if (child) { e.preventDefault(); select(child.hash) } }
              else if (e.key === 'F2' && selected.length === 1 && rewriteOk(selected[0])) void reword(selected[0])
              else if (e.key.toLowerCase() === 'c' && e.metaKey && e.shiftKey && selected.length) void navigator.clipboard.writeText(selected.map((x) => x.hash).join(' '))
            }}
          >
            <VirtualRows
              count={commits.length}
              listRef={listRef}
              onEnd={loadMore}
              render={(i) => {
                const c = commits[i]
                const labels = parseRefs(c.refs)
                const mine = opts.hlMine && identity.email && c.email === identity.email
                return (
                  <div
                    key={c.hash}
                    className={`gitlog-row${sel.includes(c.hash) ? ' sel' : ''}${opts.dimMerges && c.parents.length > 1 ? ' merge' : ''}${opts.boldCurrent && inHead.has(c.hash) ? ' head' : ''}`}
                    style={{ top: i * ROW }}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return
                      if (e.metaKey) setSel((s) => (s.includes(c.hash) ? s.filter((h) => h !== c.hash) : [...s, c.hash]))
                      else if (e.shiftKey && anchor && byHash.has(anchor)) {
                        const [a, b] = [byHash.get(anchor)!, i].sort((x, y) => x - y)
                        setSel(commits.slice(a, b + 1).map((x) => x.hash))
                      } else select(c.hash, false)
                      setChangesMode({ kind: 'commits' })
                    }}
                    onContextMenu={(e) => {
                      if (!sel.includes(c.hash)) select(c.hash, false)
                      commitMenu(e, c)
                    }}
                  >
                    <GraphCell row={graph[i]} lanes={maxLanes} merge={c.parents.length > 1} head={c.hash === refs.head} />
                    {opts.refsLeft && <RefLabels labels={labels} opts={opts} refs={refs} />}
                    <span className="subject ellipsis" title={c.subject}>{c.subject}</span>
                    {!opts.refsLeft && <RefLabels labels={labels} opts={opts} refs={refs} />}
                    {opts.colAuthor && <span className={`author ellipsis${mine ? ' mine' : ''}`}>{c.author}</span>}
                    {opts.colDate && <span className="date">{fmtTime(opts.commitTimestamp ? c.commitTime : c.authorTime)}</span>}
                    {opts.colHash && <span className="hash mono">{short(c.hash)}</span>}
                  </div>
                )
              }}
            />
            {!commits.length && !loading && <Empty title={filtered ? 'No commits match the filters' : 'No commits yet'}>{filtered && <button className="btn small" onClick={() => setFilters(NO_FILTERS)}>Clear Filters</button>}</Empty>}
          </div>
        </div>
        {opts.showDetails && (
          <>
            <Splitter dir="v" onDrag={(d) => setOpts({ detailsWidth: Math.max(240, Math.min(700, opts.detailsWidth - d)) })} />
            <DetailsPane width={opts.detailsWidth} root={root} selected={selected} mode={changesMode} byDir={opts.changesByDir} setByDir={(v) => setOpts({ changesByDir: v })} refs={refs} onClearMode={() => setChangesMode({ kind: 'commits' })} />
          </>
        )}
      </div>
    </>
  )
}

function viewOptionsMenu(opts: Opts, setOpts: (p: Partial<Opts>) => void): MenuItem[] {
  const t = (label: string, key: keyof Opts): MenuItem => ({ label, icon: opts[key] ? <Check size={13} /> : undefined, run: () => setOpts({ [key]: !opts[key] } as Partial<Opts>) })
  return [
    t('Show Branches Panel', 'showBranches'), t('Show Details', 'showDetails'), 'sep',
    t('Compact References View', 'compactRefs'), t('Show Tag Names', 'showTags'), t('References on the Left', 'refsLeft'), t('Commit Timestamp', 'commitTimestamp'), 'sep',
    t('Author Column', 'colAuthor'), t('Date Column', 'colDate'), t('Hash Column', 'colHash'), 'sep',
    t('Highlight My Commits', 'hlMine'), t('Bold Current Branch Commits', 'boldCurrent'), t('Dim Merge Commits', 'dimMerges')
  ]
}

// ------------------------------------------------------------------------------ virtual rows
function VirtualRows({ count, render, listRef, onEnd }: { count: number; render: (i: number) => ReactNode; listRef: React.RefObject<HTMLDivElement | null>; onEnd: () => void }): JSX.Element {
  const [range, setRange] = useState({ top: 0, height: 600 })
  const endRef = useRef(onEnd)
  endRef.current = onEnd
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const upd = (): void => {
      setRange({ top: el.scrollTop, height: el.clientHeight })
      if (el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight > el.scrollHeight - ROW * 20) endRef.current()
    }
    upd()
    el.addEventListener('scroll', upd)
    const ro = new ResizeObserver(upd)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', upd)
      ro.disconnect()
    }
  }, [listRef])
  const first = Math.max(0, Math.floor(range.top / ROW) - 10)
  const last = Math.min(count, Math.ceil((range.top + range.height) / ROW) + 10)
  const rows: ReactNode[] = []
  for (let i = first; i < last; i++) rows.push(render(i))
  return <div style={{ position: 'relative', height: count * ROW }}>{rows}</div>
}

// ---------------------------------------------------------------------------------- graph
function GraphCell({ row, lanes, merge, head }: { row: GraphRow; lanes: number; merge: boolean; head: boolean }): JSX.Element {
  const w = lanes * LANE + 6
  const x = (i: number): number => Math.min(i, lanes - 1) * LANE + LANE / 2 + 2
  const y = (v: 0 | 1 | 2): number => (v * ROW) / 2
  const col = (c: number): string => COLORS[c % COLORS.length]
  return (
    <svg width={w} height={ROW} style={{ flexShrink: 0 }}>
      {row.segs.map((s, i) => (
        <path key={i} d={s.from === s.to ? `M${x(s.from)} ${y(s.y1)}V${y(s.y2)}` : `M${x(s.from)} ${y(s.y1)}C${x(s.from)} ${(y(s.y1) + y(s.y2)) / 2} ${x(s.to)} ${(y(s.y1) + y(s.y2)) / 2} ${x(s.to)} ${y(s.y2)}`} stroke={col(s.color)} strokeWidth={1.6} fill="none" />
      ))}
      <circle cx={x(row.node)} cy={ROW / 2} r={head ? 4.5 : 3.6} fill={merge ? 'var(--bg)' : col(row.color)} stroke={col(row.color)} strokeWidth={merge ? 1.8 : 0} />
    </svg>
  )
}

function RefLabels({ labels, opts, refs }: { labels: ReturnType<typeof parseRefs>; opts: Opts; refs: Refs }): JSX.Element | null {
  if (!labels.length) return null
  let shown = labels.filter((l) => (opts.showTags || l.kind !== 'tag') && l.kind !== 'head')
  const isHead = labels.some((l) => l.kind === 'head')
  const isCurrent = (name: string): boolean => refs.refs.some((r) => r.current && r.name === name)
  const out: Array<{ kind: string; text: string; current?: boolean }> = []
  if (opts.compactRefs) {
    // "origin & main" when a local branch and its remote counterpart point at the same commit
    const used = new Set<string>()
    for (const l of shown.filter((x) => x.kind === 'local')) {
      const remotes = shown.filter((r) => r.kind === 'remote' && r.name.split('/').slice(1).join('/') === l.name)
      remotes.forEach((r) => used.add(r.name))
      out.push({ kind: 'local', text: remotes.length ? `${remotes.map((r) => r.name.split('/')[0]).join(' & ')} & ${l.name}` : l.name, current: isCurrent(l.name) })
    }
    shown = shown.filter((l) => l.kind !== 'local' && !used.has(l.name))
  }
  for (const l of shown) out.push({ kind: l.kind, text: l.name, current: l.kind === 'local' && isCurrent(l.name) })
  if (isHead && !out.some((o) => o.current)) out.unshift({ kind: 'head', text: 'HEAD' })
  return (
    <span className="gitlog-refs">
      {out.map((o) => (
        <span key={o.kind + o.text} className={`ref ref-${o.kind}${o.current ? ' current' : ''}`} title={o.text}>
          {o.kind === 'tag' ? <Tag size={10} /> : o.kind === 'remote' ? <Cloud size={10} /> : <GitBranch size={10} />}
          {o.text}
        </span>
      ))}
    </span>
  )
}

// ------------------------------------------------------------------------------ filter bar
function FilterBar({ filters, setFilters, refs, favorites, authors, identity, opts, setOpts, root }: { filters: Filters; setFilters: (f: Filters) => void; refs: Refs; favorites: string[]; authors: string[]; identity: { name: string; email: string }; opts: Opts; setOpts: (p: Partial<Opts>) => void; root: string }): JSX.Element {
  const [text, setText] = useState(filters.text)
  useEffect(() => setText(filters.text), [filters.text])
  useEffect(() => {
    const t = setTimeout(() => text !== filters.text && setFilters({ ...filters, text }), 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
  const chip = (label: string, value: string, onClick: (e: React.MouseEvent) => void, clear: () => void): JSX.Element => (
    <span className={`gitlog-chip${value ? ' on' : ''}`} onClick={onClick}>
      {label}{value ? `: ${value}` : ''} {value ? <X size={11} onClick={(e) => { e.stopPropagation(); clear() }} /> : <ChevronDown size={11} />}
    </span>
  )
  const pick = (title: string, values: string[], current: string[], set: (v: string[]) => void, extra: MenuItem[] = []): MenuItem[] => [
    { label: 'All', icon: !current.length ? <Check size={13} /> : undefined, run: () => set([]) },
    ...extra,
    ...(values.length ? ['sep' as const] : []),
    ...values.slice(0, 60).map((v) => ({ label: v, icon: current.includes(v) ? <Check size={13} /> : undefined, run: () => set(current.includes(v) ? current.filter((x) => x !== v) : [v]) })),
    'sep',
    { label: `Select ${title}…`, run: async () => { const t = await askText(`Filter by ${title}`, 'One or more values, separated by commas', current.join(', ')); if (t !== null) set(t.split(',').map((s) => s.trim()).filter(Boolean)) } }
  ]
  const locals = refs.refs.filter((r) => r.kind === 'local').map((r) => r.name)
  const remotes = refs.refs.filter((r) => r.kind === 'remote').map((r) => r.name)
  const dateLabel = filters.since && filters.until ? `${filters.since} – ${filters.until}` : filters.since ? `since ${filters.since}` : filters.until ? `until ${filters.until}` : ''
  const setBranches = (v: string[]): void => setFilters({ ...filters, branches: v, range: '', rangeLabel: '' })
  return (
    <div className="gitlog-filters">
      <div className="row input gitlog-search">
        <Search size={12} className="faint" />
        <input placeholder="Text or hash" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setFilters({ ...filters, text })} />
        <button className={`icon-btn xs${filters.regex ? ' active' : ''}`} title="Regex" onClick={() => setFilters({ ...filters, regex: !filters.regex })}><Regex size={12} /></button>
        <button className={`icon-btn xs${filters.matchCase ? ' active' : ''}`} title="Match Case" onClick={() => setFilters({ ...filters, matchCase: !filters.matchCase })}><CaseSensitive size={12} /></button>
      </div>
      {chip('Branch', filters.branches.map((b) => b.replace('refs/tags/', '')).join(', '), (e) => showMenu(e, pick('Branches', [...favorites.filter((f) => locals.includes(f)), ...locals.filter((l) => !favorites.includes(l)), ...remotes], filters.branches, setBranches, [{ label: 'HEAD', icon: filters.branches[0] === 'HEAD' ? <Check size={13} /> : undefined, run: () => setBranches(['HEAD']) }])), () => setBranches([]))}
      {chip('User', filters.authors.map((a) => (a === identity.name ? 'me' : a)).join(', '), (e) => showMenu(e, pick('Users', authors, filters.authors, (v) => setFilters({ ...filters, authors: v }), identity.name ? [{ label: 'me', icon: filters.authors[0] === identity.name ? <Check size={13} /> : undefined, run: () => setFilters({ ...filters, authors: [identity.name] }) }] : [])), () => setFilters({ ...filters, authors: [] }))}
      {chip('Date', dateLabel, (e) => showMenu(e, [
        { label: 'All', run: () => setFilters({ ...filters, since: '', until: '' }) },
        { label: 'Last 24 hours', run: () => setFilters({ ...filters, since: new Date(Date.now() - 864e5).toISOString().slice(0, 16), until: '' }) },
        { label: 'Last 7 days', run: () => setFilters({ ...filters, since: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), until: '' }) },
        'sep',
        { label: 'Select…', run: async () => { const r = await askForm({ title: 'Select Period', fields: [{ key: 'since', label: 'Since', type: 'date', value: filters.since.slice(0, 10) }, { key: 'until', label: 'Until', type: 'date', value: filters.until.slice(0, 10) }] }); if (r) setFilters({ ...filters, since: String(r.since), until: String(r.until) }) } }
      ]), () => setFilters({ ...filters, since: '', until: '' }))}
      {chip('Paths', filters.paths.join(', '), (e) => showMenu(e, [
        { label: 'All', run: () => setFilters({ ...filters, paths: [] }) },
        { label: 'Select…', run: async () => { const t = await askText('Filter by Paths', 'Files or folders relative to the project, separated by commas', filters.paths.join(', '), 'src, README.md'); if (t !== null) setFilters({ ...filters, paths: t.split(',').map((s) => s.trim().replace(root + '/', '')).filter(Boolean) }) } }
      ]), () => setFilters({ ...filters, paths: [] }))}
      <button className="icon-btn sm" title={`Sort: ${opts.order === 'topo' ? 'topological' : 'by date'}`} onClick={(e) => showMenu(e, [
        { label: 'Topological', icon: opts.order === 'topo' ? <Check size={13} /> : undefined, run: () => setOpts({ order: 'topo' }) },
        { label: 'By Date', icon: opts.order === 'date' ? <Check size={13} /> : undefined, run: () => setOpts({ order: 'date' }) }
      ])}><ArrowDownWideNarrow size={13} /></button>
    </div>
  )
}

// ------------------------------------------------------------------------------ branches pane
interface TreeNode { key: string; label: string; ref?: Ref; children?: TreeNode[] }

function BranchesPane(p: {
  width: number; refs: Refs; favorites: string[]; opts: Opts; setOpts: (o: Partial<Opts>) => void; selected: Ref | null
  onSelect: (r: Ref) => void; onMenu: (e: React.MouseEvent, r: Ref) => void; onFilter: (r: Ref) => void
  onNew: () => void; onUpdate: () => void; onDelete: () => void; onCompare: () => void; onDiff: () => void; onFavorite: () => void
}): JSX.Element {
  const [q, setQ] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(['tags']))
  const match = (r: Ref): boolean => !q || r.name.toLowerCase().includes(q.toLowerCase())
  const group = (list: Ref[], prefix: string, strip = ''): TreeNode[] => {
    const ordered = [...list.filter((r) => p.favorites.includes(r.name)), ...list.filter((r) => !p.favorites.includes(r.name))]
    if (!p.opts.groupByDir || q) return ordered.map((r) => ({ key: r.ref, label: r.name.slice(strip.length), ref: r }))
    const top: TreeNode[] = []
    for (const r of ordered) {
      const parts = r.name.slice(strip.length).split('/')
      let level = top
      let path = prefix
      for (const dir of parts.slice(0, -1)) {
        path += `/${dir}`
        let n = level.find((x) => x.key === path)
        if (!n) level.push((n = { key: path, label: dir, children: [] }))
        level = n.children!
      }
      level.push({ key: r.ref, label: parts[parts.length - 1], ref: r })
    }
    return top
  }
  const current = p.refs.refs.find((r) => r.current)
  const tree: TreeNode[] = [
    ...(current && match(current) ? [{ key: 'HEAD', label: 'HEAD (Current Branch)', ref: current }] : []),
    { key: 'local', label: 'Local', children: group(p.refs.refs.filter((r) => r.kind === 'local' && match(r)), 'local') },
    { key: 'remote', label: 'Remote', children: p.refs.remotes.map((rm) => ({ key: `remote/${rm}`, label: rm, children: group(p.refs.refs.filter((r) => r.kind === 'remote' && r.name.startsWith(`${rm}/`) && match(r)), `remote/${rm}`, `${rm}/`) })) },
    ...(p.opts.showTags ? [{ key: 'tags', label: 'Tags', children: p.refs.refs.filter((r) => r.kind === 'tag' && match(r)).sort((a, b) => b.time - a.time).map((r) => ({ key: r.ref, label: r.name, ref: r })) }] : [])
  ]
  const toggle = (k: string): void => setCollapsed((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const renderNode = (n: TreeNode, depth: number): ReactNode => {
    if (n.children) {
      if (!n.children.length && depth > 0) return null
      const open = q ? true : !collapsed.has(n.key)
      return (
        <div key={n.key}>
          <div className="tree-row" style={{ paddingLeft: 6 + depth * 14 }} onClick={() => toggle(n.key)}>
            <span className="twisty">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
            {depth > 0 && <Folder size={13} className="faint" />}
            <span className="name" style={{ fontWeight: depth === 0 ? 600 : 400 }}>{n.label}</span>
          </div>
          {open && n.children.map((c) => renderNode(c, depth + 1))}
        </div>
      )
    }
    const r = n.ref!
    const fav = p.favorites.includes(r.name)
    return (
      <div
        key={`${n.key}:${depth}`}
        className={`tree-row${p.selected?.ref === r.ref && n.key !== 'HEAD' ? ' sel' : ''}`}
        style={{ paddingLeft: 20 + depth * 14 }}
        title={r.upstream ? `${r.name} → ${r.upstream}${r.ahead || r.behind ? ` (${r.ahead}↑ ${r.behind}↓)` : ''}` : r.name}
        onClick={() => p.onSelect(r)}
        onDoubleClick={() => p.onFilter(r)}
        onContextMenu={(e) => { p.onSelect(r); p.onMenu(e, r) }}
      >
        {r.kind === 'tag' ? <Tag size={13} className="faint" /> : fav ? <Star size={13} style={{ color: 'var(--warn)' }} fill="currentColor" /> : r.kind === 'remote' ? <Cloud size={13} className="faint" /> : <GitBranch size={13} style={{ color: r.current ? 'var(--accent)' : 'var(--text-faint)' }} />}
        <span className="name" style={{ fontWeight: r.current ? 600 : 400 }}>{n.label}</span>
        <span className="meta">{r.ahead ? `${r.ahead}↑` : ''}{r.behind ? ` ${r.behind}↓` : ''}{r.gone ? ' gone' : ''}</span>
      </div>
    )
  }
  const sel = p.selected
  const check = (on: boolean): ReactNode => (on ? <Check size={13} /> : undefined)
  return (
    <div className="gitlog-branches" style={{ width: p.width }}>
      <div className="gitlog-branch-tools">
        <button className="icon-btn sm" title="Hide Branches Panel" onClick={() => p.setOpts({ showBranches: false })}><PanelLeftClose size={14} /></button>
        <button className="icon-btn sm" title="New Branch…" onClick={p.onNew}><Plus size={14} /></button>
        <button className="icon-btn sm" title="Update Selected" disabled={!sel || sel.kind === 'tag'} onClick={p.onUpdate}><Download size={14} /></button>
        <button className="icon-btn sm" title="Delete" disabled={!sel || sel.current} onClick={p.onDelete}><Trash2 size={14} /></button>
        <button className="icon-btn sm" title="Compare with Current" disabled={!sel || sel.current} onClick={p.onCompare}><GitCompare size={14} /></button>
        <button className="icon-btn sm" title="Show Diff with Working Tree" disabled={!sel} onClick={p.onDiff}><FileDiff size={14} /></button>
        <button className="icon-btn sm" title="Mark/Unmark as Favorite" disabled={!sel} onClick={p.onFavorite}><Star size={14} /></button>
        <button className="icon-btn sm" title="Branches Settings" onClick={(e) => showMenu(e, [
          { label: 'Group by Directory', icon: check(p.opts.groupByDir), run: () => p.setOpts({ groupByDir: !p.opts.groupByDir }) },
          { label: 'Show Tags', icon: check(p.opts.showTags), run: () => p.setOpts({ showTags: !p.opts.showTags }) },
          'sep',
          { label: 'Filter Log on Selection', icon: check(p.opts.filterOnSelect), run: () => p.setOpts({ filterOnSelect: !p.opts.filterOnSelect }) },
          { label: 'Navigate Log to Branch on Selection', icon: check(p.opts.navigateOnSelect), run: () => p.setOpts({ navigateOnSelect: !p.opts.navigateOnSelect }) }
        ])}><Settings2 size={14} /></button>
      </div>
      <div className="gitlog-branch-tree">
        <div className="row input gitlog-search" style={{ margin: '6px 8px' }}>
          <Search size={12} className="faint" />
          <input placeholder="Branch or tag" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="panel-body">{tree.map((n) => renderNode(n, 0))}</div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------ details pane
function DetailsPane({ width, root, selected, mode, byDir, setByDir, refs, onClearMode }: { width: number; root: string; selected: Commit[]; mode: ChangesMode; byDir: boolean; setByDir: (v: boolean) => void; refs: Refs; onClearMode: () => void }): JSX.Element {
  const [files, setFiles] = useState<FileChange[]>([])
  const [body, setBody] = useState('')
  const [branches, setBranches] = useState<string[] | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [parentIdx, setParentIdx] = useState(0)
  const one = selected.length === 1 ? selected[0] : null
  const key = selected.map((s) => s.hash).join()
  const span = (): { oldest: Commit; newest: Commit } => ({
    newest: selected.reduce((a, b) => (a.commitTime >= b.commitTime ? a : b)),
    oldest: selected.reduce((a, b) => (a.commitTime <= b.commitTime ? a : b))
  })
  useEffect(() => setParentIdx(0), [one?.hash])
  useEffect(() => {
    let live = true
    setBranches(null)
    setShowAll(false)
    if (mode.kind === 'compare') { setFiles(mode.files); return }
    if (!selected.length) { setFiles([]); setBody(''); return }
    const { oldest, newest } = span()
    const req = one
      ? invoke<{ body: string; files: FileChange[] }>('git:commitDetails', root, one.hash, one.parents[parentIdx])
      : invoke<FileChange[]>('git:diffFiles', root, [oldest.parents[0] ?? oldest.hash, newest.hash]).then((f) => ({ body: '', files: f }))
    void req.then((d) => { if (live) { setFiles(d.files); setBody(d.body) } }).catch(() => live && setFiles([]))
    if (one) void invoke<string[]>('git:containing', root, one.hash).then((b) => live && setBranches(b))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, mode, root, parentIdx])

  const openFileDiff = (f: FileChange): void => {
    const abs = joinPath(root, f.path)
    if (mode.kind === 'compare') void git.openDiff(abs, mode.original, mode.modified)
    else if (one) void git.openDiff(abs, one.parents[parentIdx] ?? `${one.hash}^`, one.hash)
    else if (selected.length) {
      const { oldest, newest } = span()
      void git.openDiff(abs, oldest.parents[0] ?? oldest.hash, newest.hash)
    }
  }
  const grouped = useMemo(() => {
    if (!byDir) return [{ dir: '', files }]
    const m = new Map<string, FileChange[]>()
    for (const f of files) { const d = dirname(f.path) === f.path ? '' : dirname(f.path); m.set(d, [...(m.get(d) ?? []), f]) }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([dir, fs]) => ({ dir, files: fs }))
  }, [files, byDir])
  const cls = (s: string): string => (s === 'A' ? 'git-A' : s === 'D' ? 'git-D' : 'git-M')
  const refLabels = one ? parseRefs(one.refs) : []
  const rest = body.split('\n').slice(1).join('\n').trim()
  return (
    <div className="gitlog-details" style={{ width }}>
      <div className="gitlog-changes">
        <div className="panel-head" style={{ gap: 6 }}>
          <span className="title ellipsis">{mode.kind === 'compare' ? mode.title : selected.length > 1 ? `${selected.length} commits` : 'Changes'}</span>
          {files.length > 0 && <span className="badge">{files.length}</span>}
          <span className="spacer" />
          {one && one.parents.length > 1 && (
            <select className="input" style={{ height: 22, fontSize: 11.5 }} value={parentIdx} onChange={(e) => setParentIdx(Number(e.target.value))} title="Show changes to parent">
              {one.parents.map((h, i) => <option key={h} value={i}>Changes to {short(h)}</option>)}
            </select>
          )}
          <button className={`icon-btn sm${byDir ? ' active' : ''}`} title="Group by Directory" onClick={() => setByDir(!byDir)}><Folder size={13} /></button>
          {mode.kind === 'compare' && <button className="icon-btn sm" title="Back to selected commit" onClick={onClearMode}><X size={13} /></button>}
        </div>
        <div className="panel-body">
          {!selected.length && mode.kind !== 'compare' && <div className="empty">Select commit to view changes</div>}
          {grouped.map((gr) => (
            <div key={gr.dir}>
              {byDir && gr.dir && <div className="tree-row" style={{ paddingLeft: 8 }}><Folder size={13} className="faint" /><span className="name faint">{gr.dir}</span><span className="meta">{gr.files.length}</span></div>}
              {gr.files.map((f) => (
                <div key={f.path} className={`tree-row ${cls(f.status)}`} style={{ paddingLeft: byDir && gr.dir ? 26 : 10 }} title={f.old ? `${f.old} → ${f.path}` : f.path} onDoubleClick={() => openFileDiff(f)} onContextMenu={(e) => showMenu(e, [
                  { label: 'Show Diff', icon: <FileDiff size={14} />, run: () => openFileDiff(f) },
                  { label: 'Open File', run: () => void import('../../services/editor').then((m) => m.openFile(joinPath(root, f.path))) },
                  { label: 'Copy Path', icon: <Copy size={14} />, run: () => void navigator.clipboard.writeText(f.path) }
                ])}>
                  <FileIcon path={f.path} />
                  <span className="name">{basename(f.path)}</span>
                  <span className="meta">{f.old ? `← ${f.old}` : byDir ? '' : dirname(f.path) === f.path ? '' : dirname(f.path)}</span>
                </div>
              ))}
            </div>
          ))}
          {(selected.length > 0 || mode.kind === 'compare') && !files.length && <div className="empty">No changes</div>}
        </div>
      </div>
      <div className="gitlog-commit">
        {!one ? (
          <div className="empty">{selected.length > 1 ? `${selected.length} commits selected` : 'Commit details'}</div>
        ) : (
          <div className="selectable" style={{ padding: '10px 12px', overflow: 'auto', height: '100%' }}>
            <div style={{ whiteSpace: 'pre-wrap', fontWeight: 600, marginBottom: 6 }}>{body.split('\n')[0] || one.subject}</div>
            {rest && <div style={{ whiteSpace: 'pre-wrap', marginBottom: 8, fontSize: 12.5 }}>{rest}</div>}
            <div className="faint" style={{ fontSize: 12, lineHeight: 1.7 }}>
              <div><a className="mono" title="Copy hash" onClick={() => void navigator.clipboard.writeText(one.hash)}>{short(one.hash)}</a> {one.author} &lt;{one.email}&gt; on {fmtTime(one.authorTime)}</div>
              {(one.committer !== one.author || Math.abs(one.commitTime - one.authorTime) > 60000) && <div>committed by {one.committer} on {fmtTime(one.commitTime)}</div>}
              {one.parents.length > 0 && <div>Parents: {one.parents.map(short).join(', ')}</div>}
              {refLabels.length > 0 && <div style={{ margin: '4px 0' }}><RefLabels labels={refLabels} opts={{ ...DEFAULT_OPTS, compactRefs: false }} refs={refs} /></div>}
              <div>
                {branches === null ? 'In branches: loading…' : !branches.length ? 'Not in any branch' : (
                  <>In {branches.length} branch{branches.length > 1 ? 'es' : ''}: {(showAll ? branches : branches.slice(0, 6)).join(', ')}{branches.length > 6 && <a onClick={() => setShowAll(!showAll)}> {showAll ? 'Hide' : 'Show all'}</a>}</>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------- interactive rebase
const ACTIONS = ['pick', 'reword', 'squash', 'fixup', 'drop'] as const
function RebaseDialog({ commits, onRun }: { commits: Commit[]; onRun: (todo: Step[]) => void }): JSX.Element {
  const [rows, setRows] = useState(() => commits.map((c) => ({ c, action: 'pick' as string, message: c.subject })))
  const move = (i: number, d: number): void => setRows((r) => { const n = [...r]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n })
  const invalid = rows[0] && (rows[0].action === 'squash' || rows[0].action === 'fixup')
  return (
    <Modal title="Interactively Rebase" icon={<GitFork size={16} />} onClose={closeModal} width={760} footer={<>
      <span className="faint grow" style={{ fontSize: 12 }}>{invalid ? 'The first commit cannot be squashed or fixed up.' : `${rows.length} commits, oldest first.`}</span>
      <button className="btn" onClick={closeModal}>Cancel</button>
      <button className="btn primary" disabled={!!invalid} onClick={() => onRun(rows.map((r) => ({ action: r.action, hash: r.c.hash, message: r.action === 'reword' ? r.message : undefined })))}>Start Rebasing</button>
    </>}>
      <div className="col" style={{ gap: 4, maxHeight: '60vh', overflow: 'auto' }}>
        {rows.map((r, i) => (
          <div key={r.c.hash} className="row rebase-row" style={{ gap: 6, opacity: r.action === 'drop' ? 0.5 : 1 }}>
            <select className="input" style={{ width: 90, height: 26 }} value={r.action} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, action: e.target.value } : x)))}>
              {ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <span className="mono faint" style={{ width: 70, fontSize: 11.5 }}>{short(r.c.hash)}</span>
            {r.action === 'reword' ? <input className="input grow" value={r.message} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, message: e.target.value } : x)))} /> : <span className="grow ellipsis" style={{ textDecoration: r.action === 'drop' ? 'line-through' : undefined }}>{r.c.subject}</span>}
            <button className="icon-btn sm" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button className="icon-btn sm" title="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
