import { globToRegExp } from '../../../shared/editorconfig'
import { copyrightComment, watcherCommand, withCopyright } from '../../../shared/fileTools'
import { invoke, isWin, relPath, shellArgv } from '../api'
import { errorText, getState, notify, updateSettings } from '../store'
import type { FileWatcher } from '../../../shared/types'
import { applyFileText, currentFile, modelFor, saveFile } from './editor'

/** Copyright headers and File Watchers, from the project's settings (.pml). */
const header = (): string | null => {
  const s = getState()
  const text = s.cfg.copyright?.text?.trim()
  return text && s.project ? copyrightComment(text, { year: new Date().getFullYear(), project: s.project.name }) : null
}

/** Update Copyright: the header added to (or renewed in) Python files; the current file when none are given. */
export async function updateCopyright(paths?: string[]): Promise<void> {
  const h = header()
  if (!h) return void notify('info', 'No copyright text', 'Write one in Settings → Project.')
  const files = (paths ?? [currentFile() ?? '']).filter((p) => p.endsWith('.py'))
  let n = 0
  for (const p of files) {
    const text = modelFor(p)?.getValue() ?? (await invoke<string>('fs:readFile', p))
    const next = withCopyright(text, h)
    if (next === text) continue
    await applyFileText(p, next) // an open file keeps its undo history
    if (getState().dirty[p]) await saveFile(p, { silent: true })
    n++
  }
  notify('success', n ? `Copyright updated in ${n} file${n === 1 ? '' : 's'}` : 'The copyright is up to date')
}

/** Update Copyright in every Python file of the project. */
export async function updateProjectCopyright(): Promise<void> {
  const root = getState().project?.root
  if (root) await updateCopyright((await invoke<string[]>('fs:listFiles', root)).filter((p) => p.endsWith('.py')))
}

/** The text a new file starts with: the copyright header when the project adds it to new Python files. */
export function newFileText(path: string): string {
  return path.endsWith('.py') && getState().cfg.copyright?.onNewFiles ? header() ?? '' : ''
}

const running = new Set<string>()
const asked = new Set<string>()

/** A watcher's identity for trust: the project, its file pattern and its command. */
async function watcherHash(root: string, w: Pick<FileWatcher, 'files' | 'command'>): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${root}\n${w.files.trim()}\n${w.command.trim()}`))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Allows a watcher to run (the user wrote it in Settings, or allowed it). */
export async function trustWatcher(root: string, w: Pick<FileWatcher, 'files' | 'command'>): Promise<void> {
  if (!w.command.trim()) return
  const h = await watcherHash(root, w)
  const have = getState().settings?.trustedWatchers ?? []
  if (!have.includes(h)) await updateSettings({ trustedWatchers: [...have, h] })
}

/** File Watchers: the commands whose file pattern matches a saved file (one run per watcher and file at a time). */
export async function runWatchers(path: string): Promise<void> {
  const s = getState()
  const root = s.project?.root
  if (!root || !path.startsWith(root + '/')) return
  const rel = relPath(root, path)
  for (const w of s.cfg.fileWatchers ?? []) {
    if (!w.enabled || !w.command.trim() || !globToRegExp(w.files.trim() || '*').test(rel)) continue
    // a project file is shared (version control): its commands run only once the user has allowed them
    if (!(s.settings?.trustedWatchers ?? []).includes(await watcherHash(root, w))) {
      const ask = `${w.id}\n${w.files}\n${w.command}`
      if (!asked.has(ask)) {
        asked.add(ask)
        notify('warning', `Allow the File Watcher “${w.name}”?`, `It runs \`${w.command}\` when ${w.files || '*'} files are saved. It comes from the project settings (.pml), not from you.`, [
          { label: 'Allow', run: () => void trustWatcher(root, w) }
        ])
      }
      continue
    }
    const key = `${w.id}:${path}`
    if (running.has(key)) continue
    running.add(key)
    try {
      const r = await invoke<{ code: number; stdout: string; stderr: string }>('plugins:exec', ...shellArgv(watcherCommand(w.command, path, root, isWin)), { cwd: root, timeout: 120000 })
      if (r.code !== 0) notify('warning', `File watcher “${w.name}” failed (exit ${r.code})`, (r.stderr || r.stdout).trim().split('\n').slice(-6).join('\n'))
    } catch (e) {
      notify('warning', `File watcher “${w.name}” could not run`, errorText(e))
    } finally {
      running.delete(key)
    }
  }
}
