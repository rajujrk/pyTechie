import type { GitStatus } from '../../../shared/types'
import { create } from 'zustand'
import { basename, invoke, on, isAbsPath } from '../api'
import { errorText, getState, notify, setState, showTool } from '../store'
import { headContent, modelFor, openVirtualTab } from './editor'

let timer: ReturnType<typeof setTimeout> | undefined

export async function refreshGit(): Promise<void> {
  const root = getState().project?.root
  if (!root) return
  const git = await invoke<GitStatus>('git:status', root).catch(() => null)
  if (git) setState({ git })
  window.dispatchEvent(new Event('pytechie:gitRefreshed'))
}

on('git:changed', () => {
  clearTimeout(timer)
  timer = setTimeout(() => void refreshGit(), 300)
})
let running = 0
on<string>('git:progress', (s) => {
  if (!running) return // a line after the operation ended must not bring the busy indicator back
  const line = s.split(/[\r\n]/).filter(Boolean).pop()
  if (line) setState({ statusMessage: line.slice(0, 120) })
})

/** Runs a git command with its progress in the status bar; the busy indicator always ends with it. */
export async function withGitProgress<T>(label: string, fn: () => Promise<T>): Promise<T> {
  running++
  setState({ statusMessage: `${label}…` })
  try {
    return await fn()
  } finally {
    if (--running === 0) setState({ statusMessage: '' })
  }
}

async function gitOp(label: string, fn: () => Promise<unknown>, success?: string): Promise<boolean> {
  try {
    await withGitProgress(label, fn)
    if (success) notify('success', success)
    return true
  } catch (e) {
    notify('error', `${label} failed`, errorText(e))
    return false
  } finally {
    void refreshGit()
  }
}

const root = (): string => getState().project!.root

export const push = (): Promise<boolean> => gitOp('Pushing', () => invoke('git:push', root()), 'Pushed successfully')
export const pull = (): Promise<boolean> => gitOp('Pulling', () => invoke('git:pull', root()), 'Pulled successfully')
export const fetchAll = (): Promise<boolean> => gitOp('Fetching', () => invoke('git:fetch', root()), 'Fetched all remotes')
export const initRepo = (): Promise<boolean> => gitOp('Creating Git repository', () => invoke('git:init', root()), 'Git repository created')
export const checkout = (branch: string, create = false): Promise<boolean> =>
  gitOp(create ? `Creating branch ${branch}` : `Checking out ${branch}`, () => invoke('git:checkout', root(), branch, create), `Switched to ${branch}`)

export async function commit(message: string, paths: string[], opts: { amend?: boolean; push?: boolean } = {}): Promise<boolean> {
  if (!message.trim()) {
    notify('warning', 'Commit message is empty')
    return false
  }
  const ok = await gitOp(
    'Committing',
    async () => {
      if (paths.length) await invoke('git:stage', root(), paths)
      await invoke('git:commit', root(), message, { amend: opts.amend })
    },
    `Committed ${paths.length} file${paths.length === 1 ? '' : 's'}`
  )
  if (ok && opts.push) await push()
  return ok
}

export async function openDiff(path: string, ref = 'HEAD', compareRef?: string): Promise<void> {
  const r = root()
  const abs = isAbsPath(path) ? path : `${r}/${path}`
  const original = (ref === 'HEAD' ? await headContent(abs, true) : null) ?? (await invoke<string | null>('git:show', r, abs, ref)) ?? ''
  const modified = compareRef ? ((await invoke<string | null>('git:show', r, abs, compareRef)) ?? '') : undefined
  const short = (r: string): string => (/^[0-9a-f]{40}$/.test(r) ? r.slice(0, 8) : r.replace(/^refs\/tags\//, ''))
  // a branch/revision against the editor text gets its own tab and an honest header
  const label = !compareRef && ref !== 'HEAD' ? `${short(ref)} ↔ working copy` : undefined
  openVirtualTab('diff', `${basename(abs)} (${compareRef ? compareRef.slice(0, 7) : ref === 'HEAD' ? 'changes' : short(ref)})`, { path: abs, original, modified, ref, compareRef, label }, `diff:${abs}:${ref}:${compareRef ?? ''}`)
}

// ------------------------------------------------------------------ annotate & file history
export interface BlameLine { hash: string; author: string; email: string; time: number; summary: string }

/** Annotations shown in the editor gutter, per file (absent = annotations off). */
export const useBlame = create<{ on: Record<string, BlameLine[]> }>(() => ({ on: {} }))

export async function annotate(path: string): Promise<void> {
  const text = modelFor(path)?.getValue()
  if (text === undefined) return
  try {
    const lines = await invoke<BlameLine[]>('git:blame', root(), path, text)
    useBlame.setState((s) => ({ on: { ...s.on, [path]: lines } }))
  } catch (e) {
    notify('error', 'Annotate failed', errorText(e).replace(/^fatal: /, ''))
  }
}
export function closeAnnotations(path: string): void {
  useBlame.setState((s) => {
    const on = { ...s.on }
    delete on[path]
    return { on }
  })
}
export const toggleAnnotate = (path: string): Promise<void> => (useBlame.getState().on[path] ? Promise.resolve(closeAnnotations(path)) : annotate(path))

/** Opens the Git Log filtered to one file, a set of commits or a single commit. */
export function showInLog(filter: { paths?: string[]; hashes?: string[]; select?: string; label?: string }): void {
  showTool('git')
  // the log may mount on this call: give it a frame to subscribe
  setTimeout(() => window.dispatchEvent(new CustomEvent('pytechie:gitLog', { detail: filter })), 50)
}

export function fileHistory(path: string): void {
  const rel = path.slice(root().length + 1)
  showInLog({ paths: [rel], label: `History of ${rel}` })
}

export async function selectionHistory(path: string, start: number, end: number): Promise<void> {
  try {
    const hashes = await invoke<string[]>('git:lineHistory', root(), path, start, end)
    if (!hashes.length) return void notify('info', 'No committed history for these lines')
    showInLog({ hashes, label: `History of ${basename(path)}, lines ${start}–${end} (${hashes.length} commit${hashes.length === 1 ? '' : 's'})` })
  } catch (e) {
    notify('error', 'Show History for Selection', errorText(e))
  }
}

export async function compareWithBranch(path: string): Promise<void> {
  const out = await invoke<{ refs: Array<{ name: string; kind: string; current: boolean }> }>('git:refs', root())
  const options = out.refs.filter((r) => !r.current && r.kind !== 'tag').map((r) => ({ value: r.name, label: r.kind === 'remote' ? `${r.name} (remote)` : r.name }))
  options.push(...out.refs.filter((r) => r.kind === 'tag').map((r) => ({ value: `refs/tags/${r.name}`, label: `${r.name} (tag)` })))
  if (!options.length) return void notify('info', 'There is no other branch or tag to compare with')
  const { askForm } = await import('../components/dialogs/Ask')
  const r = await askForm({ title: `Compare ${basename(path)} with Branch`, fields: [{ key: 'ref', label: 'Branch or tag', type: 'select', options, value: options[0].value }], okLabel: 'Compare' })
  if (r?.ref) await openDiff(path, String(r.ref))
}

export async function compareWithRevision(path: string): Promise<void> {
  const revs = await invoke<Array<{ hash: string; author: string; time: number; subject: string }>>('git:fileRevisions', root(), path)
  if (!revs.length) return void notify('info', `${basename(path)} has no committed revisions`)
  const { askForm } = await import('../components/dialogs/Ask')
  const options = revs.map((v) => ({ value: v.hash, label: `${v.hash.slice(0, 8)} · ${new Date(v.time).toLocaleDateString()} · ${v.author} · ${v.subject.slice(0, 60)}` }))
  const r = await askForm({ title: `Compare ${basename(path)} with Revision`, fields: [{ key: 'rev', label: 'Revision', type: 'select', options, value: options[0].value }], okLabel: 'Compare', width: 640 })
  if (r?.rev) await openDiff(path, String(r.rev))
}
