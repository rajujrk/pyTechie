import { existsSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shell, type IpcMainInvokeEvent } from 'electron'
import { parseGitStatus } from '../shared/parse'
import type { GitStatus } from '../shared/types'
import { emit, runProc, shellEnv } from './util'

async function git(root: string, args: string[], opts: { input?: string; onData?: (s: string) => void; timeout?: number } = {}): Promise<string> {
  const r = await runProc('git', args, { cwd: root, env: { ...shellEnv(), ...gitEnv() }, ...opts })
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`)
  return r.stdout
}

function gitEnv(): Record<string, string> {
  // never block on an interactive prompt from a GUI app
  return { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
}

async function runGit(root: string, args: string[], opts: { env?: Record<string, string>; onData?: (s: string) => void; timeout?: number } = {}): Promise<string> {
  const r = await runProc('git', args, { cwd: root, env: { ...shellEnv(), ...gitEnv(), ...opts.env }, onData: opts.onData, timeout: opts.timeout })
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`)
  return r.stdout
}

const GIT_ALLOWED = new Set(['branch', 'checkout', 'switch', 'merge', 'rebase', 'cherry-pick', 'revert', 'reset', 'tag', 'push', 'fetch', 'pull', 'format-patch', 'commit', 'rev-parse', 'stash'])

export interface LogQuery {
  max?: number
  skip?: number
  order?: 'topo' | 'date'
  text?: string
  regex?: boolean
  matchCase?: boolean
  authors?: string[]
  since?: string
  until?: string
  branches?: string[]
  range?: string
  paths?: string[]
  noMerges?: boolean
  /** exact commits (selection history); replaces the branch/range selection */
  hashes?: string[]
}

async function diffNameStatus(root: string, revs: string[], show = false): Promise<Array<{ status: string; path: string; old?: string }>> {
  const out = await git(root, show ? ['show', '--name-status', '-M', '--format=', ...revs.filter((r) => r !== '--root')] : ['diff', '--name-status', '-M', ...revs, '--'])
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [st, a, b] = l.split('\t')
      return b ? { status: st[0], path: b, old: a } : { status: st[0], path: a }
    })
}

export async function status(root: string): Promise<GitStatus> {
  const r = await runProc('git', ['status', '--porcelain=v1', '-b', '-z', '-uall'], { cwd: root, env: { ...shellEnv(), ...gitEnv() } })
  if (r.code !== 0) return { isRepo: false, branch: '', ahead: 0, behind: 0, files: [] }
  return parseGitStatus(r.stdout)
}

export const handlers = {
  'git:status': (_e: IpcMainInvokeEvent, root: string) => status(root),
  'git:init': (_e: IpcMainInvokeEvent, root: string) => git(root, ['init']),
  'git:branches': async (_e: IpcMainInvokeEvent, root: string) => {
    const out = await git(root, ['branch', '-a', '--format=%(refname:short)%09%(HEAD)%09%(upstream:short)'])
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [name, head, upstream] = l.split('\t')
        return { name, current: head === '*', upstream, remote: name.startsWith('origin/') || name.includes('/') }
      })
      .filter((b) => !b.name.endsWith('/HEAD') && b.name !== 'origin')
  },
  'git:checkout': (_e: IpcMainInvokeEvent, root: string, branch: string, create?: boolean) => {
    if (create) return git(root, ['checkout', '-b', branch])
    const local = branch.replace(/^origin\//, '')
    return git(root, branch.startsWith('origin/') ? ['checkout', '-t', branch] : ['checkout', local])
  },
  'git:show': async (_e: IpcMainInvokeEvent, root: string, path: string, ref = 'HEAD') => {
    const rel = path.startsWith(root) ? path.slice(root.length + 1) : path
    try {
      return await git(root, ['show', `${ref}:${rel}`])
    } catch {
      return null // new / untracked file
    }
  },
  'git:stage': (_e: IpcMainInvokeEvent, root: string, paths: string[]) => git(root, ['add', '--', ...paths]),
  /** stashes, newest first: { ref: 'stash@{0}', message, time (ms), branch } */
  'git:stashList': async (_e: IpcMainInvokeEvent, root: string) => {
    const out = await git(root, ['stash', 'list', '--format=%gd%x1f%gs%x1f%ct']).catch(() => '')
    return out.split('\n').filter(Boolean).map((l) => {
      const [ref, subject, ct] = l.split('\x1f')
      // "On main: message" / "WIP on main: abc123 subject"
      const m = /^(?:WIP on|On) ([^:]+): (.*)$/.exec(subject)
      return { ref, message: m ? m[2] : subject, branch: m ? m[1] : '', time: Number(ct) * 1000 }
    })
  },
  /** files in a stash, including its untracked part */
  'git:stashFiles': async (_e: IpcMainInvokeEvent, root: string, ref: string) => {
    if (!/^stash@\{\d+\}$/.test(ref)) throw new Error(`Not a stash: ${ref}`)
    const out = await git(root, ['stash', 'show', '--name-status', '--include-untracked', ref]).catch(() => git(root, ['stash', 'show', '--name-status', ref]))
    return out.split('\n').filter(Boolean).map((l) => {
      const [status, ...rest] = l.split('\t')
      return { status: status[0], path: rest[rest.length - 1] }
    })
  },
  'git:unstage': (_e: IpcMainInvokeEvent, root: string, paths: string[]) => git(root, ['reset', '-q', 'HEAD', '--', ...paths]).catch(() => git(root, ['rm', '--cached', '-q', '--', ...paths])),
  'git:discard': async (_e: IpcMainInvokeEvent, root: string, paths: string[], untracked: string[]) => {
    if (paths.length) await git(root, ['checkout', '--', ...paths])
    for (const p of untracked) {
      const abs = join(root, p)
      if (existsSync(abs)) await shell.trashItem(abs) // recoverable from the Trash
    }
  },
  'git:commit': (_e: IpcMainInvokeEvent, root: string, message: string, opts: { amend?: boolean; all?: boolean } = {}) =>
    git(root, ['commit', '-m', message, ...(opts.amend ? ['--amend'] : []), ...(opts.all ? ['-a'] : [])]),
  'git:push': async (e: IpcMainInvokeEvent, root: string) => {
    const st = await status(root)
    const args = st.upstream ? ['push'] : ['push', '-u', 'origin', 'HEAD']
    return git(root, [...args, '--progress'], { onData: (s) => emit(e.sender, 'git:progress', s), timeout: 300000 })
  },
  'git:pull': (e: IpcMainInvokeEvent, root: string) => git(root, ['pull', '--progress'], { onData: (s) => emit(e.sender, 'git:progress', s), timeout: 300000 }),
  'git:fetch': (e: IpcMainInvokeEvent, root: string) => git(root, ['fetch', '--all', '--prune', '--progress'], { onData: (s) => emit(e.sender, 'git:progress', s), timeout: 300000 }),
  'git:log': async (_e: IpcMainInvokeEvent, root: string, path?: string) => {
    const sep = '\x1f'
    const out = await git(root, ['log', '-n', '300', '--date=iso-strict', `--pretty=format:%H${sep}%h${sep}%an${sep}%ad${sep}%s${sep}%D${sep}%P`, ...(path ? ['--', path] : [])]).catch(() => '')
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [hash, short, author, date, subject, refs, parents] = l.split(sep)
        return { hash, short, author, date, subject, refs, parents: parents ? parents.split(' ') : [] }
      })
  },
  'git:commitFiles': async (_e: IpcMainInvokeEvent, root: string, hash: string) => {
    const out = await git(root, ['show', '--name-status', '--format=', hash])
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [st, ...p] = l.split('\t')
        return { status: st, path: p[p.length - 1] }
      })
  },
  'git:diffText': (_e: IpcMainInvokeEvent, root: string, args: string[]) => git(root, ['diff', '--no-color', ...args]),
  // ---------------------------------------------------------------- Git Log tool window
  'git:logQuery': async (_e: IpcMainInvokeEvent, root: string, q: LogQuery) => {
    const RS = '\x1e'
    const US = '\x1f'
    const args = ['log', `--max-count=${q.max ?? 1000}`, `--skip=${q.skip ?? 0}`, q.order === 'date' ? '--date-order' : '--topo-order', '--decorate=full', `--pretty=format:%H${US}%P${US}%an${US}%ae${US}%at${US}%cn${US}%ce${US}%ct${US}%s${US}%D${RS}`]
    if (q.text) {
      args.push(`--grep=${q.text}`, q.regex ? '--extended-regexp' : '--fixed-strings')
      if (!q.matchCase) args.push('--regexp-ignore-case')
    }
    for (const a of q.authors ?? []) args.push(`--author=${a}`)
    if (q.since) args.push(`--since=${q.since}`)
    if (q.until) args.push(`--until=${q.until}`)
    if (q.noMerges) args.push('--no-merges')
    if (q.hashes?.length) args.push('--no-walk=unsorted', ...q.hashes)
    else if (q.range) args.push(q.range)
    else if (q.branches?.length) args.push(...q.branches)
    else args.push('--exclude=refs/stash', '--all')
    args.push('--', ...(q.paths ?? []))
    let out = await git(root, args).catch(() => '')
    // the text filter also matches commit hashes directly ("Text or hash")
    if (q.text && /^[0-9a-f]{4,40}$/i.test(q.text) && !q.skip) {
      const hit = await git(root, ['log', '-1', '--decorate=full', `--pretty=format:%H${US}%P${US}%an${US}%ae${US}%at${US}%cn${US}%ce${US}%ct${US}%s${US}%D${RS}`, q.text, '--']).catch(() => '')
      if (hit && !out.includes(hit.split(US)[0])) out = hit + out
    }
    return out
      .split(RS)
      .map((r) => r.replace(/^\n/, ''))
      .filter(Boolean)
      .map((r) => {
        const [hash, parents, an, ae, at, cn, ce, ct, subject, refs] = r.split(US)
        return { hash, parents: parents ? parents.split(' ') : [], author: an, email: ae, authorTime: Number(at) * 1000, committer: cn, committerEmail: ce, commitTime: Number(ct) * 1000, subject, refs: refs ? refs.split(', ') : [] }
      })
  },
  'git:refs': async (_e: IpcMainInvokeEvent, root: string) => {
    const out = await git(root, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(upstream:short)%09%(upstream:track,nobracket)%09%(HEAD)%09%(committerdate:unix)', 'refs/heads', 'refs/remotes', 'refs/tags'])
    const remotes = (await git(root, ['remote']).catch(() => '')).split('\n').filter(Boolean)
    const refs = out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [ref, hash, upstream, track, head, time] = l.split('\t')
        const kind = ref.startsWith('refs/heads/') ? 'local' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag'
        const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '')
        const ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0)
        const behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0)
        return { ref, name, hash, kind, upstream, ahead, behind, gone: track === 'gone', current: head === '*', time: Number(time) * 1000 }
      })
      .filter((r) => !(r.kind === 'remote' && r.name.endsWith('/HEAD')))
    const head = (await git(root, ['rev-parse', 'HEAD']).catch(() => '')).trim()
    return { refs, remotes, head }
  },
  'git:commitDetails': async (_e: IpcMainInvokeEvent, root: string, hash: string, parent?: string) => {
    const body = await git(root, ['show', '-s', '--format=%B', hash])
    const files = await diffNameStatus(root, [parent ?? `${hash}^`, hash]).catch(() => diffNameStatus(root, ['--root', hash], true))
    return { body: body.trim(), files }
  },
  'git:diffFiles': (_e: IpcMainInvokeEvent, root: string, revs: string[]) => diffNameStatus(root, revs),
  'git:containing': async (_e: IpcMainInvokeEvent, root: string, hash: string) => {
    const out = await git(root, ['branch', '-a', '--contains', hash, '--format=%(refname:short)'], { timeout: 20000 }).catch(() => '')
    return out.split('\n').filter((b) => b && !b.endsWith('/HEAD'))
  },
  'git:identity': async (_e: IpcMainInvokeEvent, root: string) => ({
    name: (await git(root, ['config', 'user.name']).catch(() => '')).trim(),
    email: (await git(root, ['config', 'user.email']).catch(() => '')).trim()
  }),
  'git:authors': async (_e: IpcMainInvokeEvent, root: string) => {
    const out = await git(root, ['log', '--all', '--max-count=5000', '--format=%an']).catch(() => '')
    return [...new Set(out.split('\n').filter(Boolean))].sort((a, b) => a.localeCompare(b))
  },
  /**
   * Annotate: blame of the editor's current text (`--contents -`), so unsaved edits line up and show
   * as "Not Committed Yet".
   */
  'git:blame': async (_e: IpcMainInvokeEvent, root: string, path: string, content: string) => {
    const rel = path.startsWith(root) ? path.slice(root.length + 1) : path
    const out = await git(root, ['blame', '--porcelain', '--contents', '-', '--', rel], { input: content, timeout: 60000 })
    const info = new Map<string, { hash: string; author: string; email: string; time: number; summary: string }>()
    const lines: Array<{ hash: string; author: string; email: string; time: number; summary: string }> = []
    let cur: { hash: string; author: string; email: string; time: number; summary: string } | null = null
    for (const l of out.split('\n')) {
      const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l)
      if (head) {
        cur = info.get(head[1]) ?? { hash: head[1], author: '', email: '', time: 0, summary: '' }
        info.set(head[1], cur)
      } else if (!cur) continue
      else if (l.startsWith('author ')) cur.author = l.slice(7)
      else if (l.startsWith('author-mail ')) cur.email = l.slice(12).replace(/[<>]/g, '')
      else if (l.startsWith('author-time ')) cur.time = Number(l.slice(12)) * 1000
      else if (l.startsWith('summary ')) cur.summary = l.slice(8)
      else if (l.startsWith('\t')) lines.push(cur)
    }
    return lines
  },
  /** Commits that touched a line range (Show History for Selection). */
  'git:lineHistory': async (_e: IpcMainInvokeEvent, root: string, path: string, start: number, end: number) => {
    const rel = path.startsWith(root) ? path.slice(root.length + 1) : path
    const out = await git(root, ['log', `-L${start},${end}:${rel}`, '--format=@@%H'], { timeout: 60000 })
    return out.split('\n').filter((l) => l.startsWith('@@')).map((l) => l.slice(2))
  },
  /** Recent revisions of one file (Compare with Revision…). */
  'git:fileRevisions': async (_e: IpcMainInvokeEvent, root: string, path: string) => {
    const rel = path.startsWith(root) ? path.slice(root.length + 1) : path
    const out = await git(root, ['log', '-n', '100', '--follow', '--format=%H%x1f%an%x1f%at%x1f%s', '--', rel]).catch(() => '')
    return out.split('\n').filter(Boolean).map((l) => {
      const [hash, author, time, subject] = l.split('\x1f')
      return { hash, author, time: Number(time) * 1000, subject }
    })
  },
  /** Repository state that needs a Continue/Abort banner (rebase, cherry-pick, revert, merge in progress). */
  'git:state': async (_e: IpcMainInvokeEvent, root: string) => {
    const dir = (await git(root, ['rev-parse', '--absolute-git-dir']).catch(() => '')).trim()
    if (!dir) return null
    if (existsSync(join(dir, 'rebase-merge')) || existsSync(join(dir, 'rebase-apply'))) return 'rebase'
    if (existsSync(join(dir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick'
    if (existsSync(join(dir, 'REVERT_HEAD'))) return 'revert'
    if (existsSync(join(dir, 'MERGE_HEAD'))) return 'merge'
    return null
  },
  /** Runs one allowlisted git command for the log/branches UI (no hooks into arbitrary programs). */
  'git:exec': (e: IpcMainInvokeEvent, root: string, args: string[], opts: { progress?: boolean } = {}) => {
    if (!GIT_ALLOWED.has(args[0]) || args.some((a) => /^--(upload-pack|receive-pack|exec)\b/.test(a))) throw new Error(`git ${args[0]} is not allowed here`)
    // continue/commit-producing commands must never open an editor in a GUI app
    return runGit(root, args, { env: { GIT_EDITOR: 'true' }, onData: opts.progress ? (s) => emit(e.sender, 'git:progress', s) : undefined, timeout: opts.progress ? 300000 : 60000 })
  },
  /**
   * Non-interactive "interactive rebase": the todo list built in the UI is copied over git's todo
   * file by GIT_SEQUENCE_EDITOR; reworded messages are applied with `exec git commit --amend -F`.
   */
  'git:rebaseTodo': async (_e: IpcMainInvokeEvent, root: string, base: string, todo: Array<{ action: string; hash: string; message?: string }>, opts: { autosquash?: boolean } = {}) => {
    const dir = await mkdtemp(join(tmpdir(), 'pytechie-rebase-'))
    try {
      const lines: string[] = []
      todo.forEach((t, i) => {
        if (!/^(pick|reword|edit|squash|fixup|drop)$/.test(t.action) || !/^[0-9a-f]{4,40}$/i.test(t.hash)) throw new Error('Invalid rebase step')
        if (t.action === 'reword') {
          const msg = join(dir, `msg-${i}.txt`)
          writeFileSync(msg, t.message ?? '')
          lines.push(`pick ${t.hash}`, `exec git commit --amend --allow-empty -q -F ${JSON.stringify(msg)}`)
        } else lines.push(`${t.action} ${t.hash}`)
      })
      const plan = join(dir, 'todo.txt')
      writeFileSync(plan, lines.join('\n') + '\n')
      const editor = `cp ${JSON.stringify(plan)}`
      return await runGit(root, ['rebase', '-i', ...(opts.autosquash ? ['--autosquash'] : []), ...(base === '--root' ? ['--root'] : [base])], { env: { GIT_SEQUENCE_EDITOR: editor, GIT_EDITOR: 'true' }, timeout: 120000 })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
  'git:clone': async (e: IpcMainInvokeEvent, url: string, dest: string) => {
    if (!/^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(url)) throw new Error('Unsupported repository URL')
    await git(process.env.HOME ?? '/', ['clone', '--progress', '--', url, dest], { onData: (s) => emit(e.sender, 'git:progress', s), timeout: 1800000 })
    return dest
  }
}
