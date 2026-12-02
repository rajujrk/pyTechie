import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile, access } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { projectRootOf } from './projectFile'
import { userDir } from './settings'

const NO_DESCEND = new Set(['.git', 'node_modules', '.venv', 'venv', 'env', '.tox', '.nox', 'site-packages'])
/** Clean Python Compiled Files: __pycache__ folders and stray .pyc / .pyo files under a project, never inside a
 *  virtual environment (a folder with pyvenv.cfg) and never through symbolic links. */
async function cleanCompiled(root: string): Promise<{ dirs: number; files: number }> {
  if (!(await stat(root)).isDirectory()) throw new Error(`${root} is not a folder`)
  let dirs = 0
  let files = 0
  const walk = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => [])
    if (entries.some((e) => e.isFile() && e.name === 'pyvenv.cfg')) return
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (e.name === '__pycache__') {
          await rm(p, { recursive: true, force: true })
          dirs++
        } else if (!NO_DESCEND.has(e.name)) await walk(p)
      } else if (e.isFile() && /\.py[co]$/.test(e.name)) {
        await rm(p, { force: true })
        files++
      }
    }
  }
  await walk(root)
  return { dirs, files }
}

const historyKey = (p: string): string => createHash('sha1').update(p).digest('hex').slice(0, 16)
const historyDir = (p: string): string => join(userDir(), 'local-history', historyKey(p))
const historyIndex = (): string => join(userDir(), 'local-history', 'index.json')
let indexCache: Record<string, string> | null = null
/** hash → path, so a folder's history can find the snapshots of the files under it */
async function readHistoryIndex(): Promise<Record<string, string>> {
  indexCache ??= await readFile(historyIndex(), 'utf8').then((t) => JSON.parse(t) as Record<string, string>).catch(() => ({}))
  return indexCache
}
import { BrowserWindow, dialog, shell, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { parseEditorConfig, resolveEditorConfig } from '../shared/editorconfig'
import type { FileEntry } from '../shared/types'
import { emit, runProc, which } from './util'

const HIDDEN = new Set(['.git', '.DS_Store', '__pycache__', '.ruff_cache', '.mypy_cache', '.pytest_cache', '.ipynb_checkpoints', '.idea'])
const HEAVY = new Set([...HIDDEN, 'node_modules', '.venv', 'venv', 'env', '.tox', '.nox', 'site-packages', 'dist', 'build', '.eggs', '.next', 'wandb', 'mlruns', 'lightning_logs'])
const MAX_FILE = 15 * 1024 * 1024

async function readDir(path: string): Promise<FileEntry[]> {
  const ents = await readdir(path, { withFileTypes: true })
  return ents
    .filter((e) => !HIDDEN.has(e.name))
    .map((e) => ({ name: e.name, path: join(path, e.name), isDir: e.isDirectory() || (e.isSymbolicLink() && false) }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.isDir ? -1 : 1))
}

export async function listFiles(root: string, limit = 60000): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= limit) return
    let ents
    try {
      ents = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      if (out.length >= limit) return
      if (HEAVY.has(e.name) || e.name.endsWith('.egg-info')) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) await walk(p)
      else if (e.isFile()) out.push(p)
    }
  }
  await walk(root)
  return out
}

export interface SearchOpts {
  regex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  include?: string
  /** project-relative folders marked as Excluded */
  exclude?: string[]
}

export interface SearchHit {
  path: string
  line: number
  column: number
  length: number
  text: string
}

function buildRegex(q: string, o: SearchOpts): RegExp {
  let src = o.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (o.wholeWord) src = `\\b${src}\\b`
  return new RegExp(src, o.caseSensitive ? 'g' : 'gi')
}

async function search(root: string, q: string, o: SearchOpts = {}): Promise<SearchHit[]> {
  if (!q) return []
  const hits: SearchHit[] = []
  const rg = which('rg')
  if (rg) {
    const args = ['--json', '--max-count', '500', '--max-columns', '400', '-g', '!.git', '-g', '!node_modules', '-g', '!.venv', '-g', '!venv', '-g', '!__pycache__']
    if (!o.caseSensitive) args.push('-i')
    if (!o.regex) args.push('-F')
    if (o.wholeWord) args.push('-w')
    if (o.include) for (const g of o.include.split(',')) args.push('-g', g.trim())
    for (const d of o.exclude ?? []) args.push('-g', `!/${d.replace(/^\/+|\/+$/g, '')}/**`)
    args.push('--', q, root)
    const r = await runProc(rg, args, { timeout: 60000 })
    for (const line of r.stdout.split('\n')) {
      if (!line.startsWith('{"type":"match"')) continue
      const m = JSON.parse(line).data
      const text: string = m.lines.text ?? ''
      for (const sm of m.submatches) {
        // rg reports byte offsets; convert to UTF-16 columns
        const col = Buffer.from(text, 'utf8').subarray(0, sm.start).toString('utf8').length
        hits.push({ path: m.path.text, line: m.line_number, column: col + 1, length: sm.match.text.length, text: text.replace(/\n$/, '') })
        if (hits.length >= 5000) return hits
      }
    }
    return hits
  }
  const re = buildRegex(q, o)
  const inc = o.include ? o.include.split(',').map((g) => new RegExp('^' + g.trim().replace(/\./g, '\\.').replace(/\*/g, '.*') + '$')) : null
  for (const f of await listFiles(root)) {
    if (inc && !inc.some((r) => r.test(basename(f)))) continue
    let content: string
    try {
      const s = await stat(f)
      if (s.size > 2_000_000) continue
      content = await readFile(f, 'utf8')
    } catch {
      continue
    }
    if (content.includes('\0')) continue
    content.split('\n').forEach((text, i) => {
      for (const m of text.matchAll(re)) {
        hits.push({ path: f, line: i + 1, column: m.index! + 1, length: m[0].length, text })
        if (hits.length >= 5000) return
      }
    })
    if (hits.length >= 5000) break
  }
  return hits
}

async function replaceAll(paths: string[], q: string, replacement: string, o: SearchOpts): Promise<number> {
  const re = buildRegex(q, o)
  let count = 0
  for (const p of [...new Set(paths)]) {
    const content = await readFile(p, 'utf8')
    let n = 0
    const next = content.replace(re, (...args) => {
      n++
      return o.regex ? replacement.replace(/\$(\d)/g, (_, d) => args[Number(d)] ?? '') : replacement
    })
    if (n) {
      await writeFile(p, next)
      count += n
    }
  }
  return count
}

async function todos(root: string, patterns: string[] = ['TODO', 'FIXME', 'XXX', 'HACK', 'BUG']): Promise<SearchHit[]> {
  const words = patterns.filter((p) => /^\w+$/.test(p))
  const hits = await search(root, `(#|//|<!--)\\s*(${(words.length ? words : ['TODO']).join('|')})\\b`, { regex: true, caseSensitive: true })
  return hits.map((h) => ({ ...h, text: h.text.trim() }))
}

const watchers = new Map<number, FSWatcher>()

function watchRoot(wc: WebContents, root: string): void {
  watchers.get(wc.id)?.close()
  let pending = new Set<string>()
  let gitTouched = false
  let timer: NodeJS.Timeout | null = null
  try {
    const w = watch(root, { recursive: true }, (_ev, file) => {
      if (!file) return
      const f = file.toString()
      if (f.startsWith('.git/') || f === '.git') {
        if (/^\.git\/(index|HEAD|refs\/)/.test(f)) gitTouched = true
      } else if (!f.split('/').some((p) => HEAVY.has(p))) pending.add(join(root, f))
      else return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        if (pending.size) emit(wc, 'fs:changed', [...pending])
        if (gitTouched || pending.size) emit(wc, 'git:changed', null)
        pending = new Set()
        gitTouched = false
      }, 250)
    })
    watchers.set(wc.id, w)
    wc.once('destroyed', () => w.close())
  } catch {
    /* watching is best effort */
  }
}

export const handlers = {
  'fs:readDir': (_e: IpcMainInvokeEvent, p: string) => readDir(p),
  'fs:readFile': async (_e: IpcMainInvokeEvent, p: string) => {
    const s = await stat(p)
    if (s.size > MAX_FILE) throw new Error(`File is too large to open (${Math.round(s.size / 1e6)} MB)`)
    return readFile(p, 'utf8')
  },
  'fs:readBase64': async (_e: IpcMainInvokeEvent, p: string) => (await readFile(p)).toString('base64'),
  'fs:writeFile': async (_e: IpcMainInvokeEvent, p: string, content: string) => {
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, content)
  },
  // Local History: snapshots of a file's content, independent of git
  'history:save': async (_e: IpcMainInvokeEvent, p: string, content: string) => {
    if (content.length > 2_000_000) return
    const dir = historyDir(p)
    await mkdir(dir, { recursive: true })
    const files = (await readdir(dir)).filter((f) => f.endsWith('.txt')).sort()
    const last = files[files.length - 1]
    if (last && (await readFile(join(dir, last), 'utf8')) === content) return // unchanged since the last snapshot
    await writeFile(join(dir, `${Date.now()}.txt`), content)
    for (const f of files.slice(0, Math.max(0, files.length + 1 - 100))) await rm(join(dir, f), { force: true })
    const index = await readHistoryIndex()
    if (index[historyKey(p)] !== p) {
      index[historyKey(p)] = p
      await writeFile(historyIndex(), JSON.stringify(index))
    }
  },
  /** Snapshots of every file under a folder, newest first (Local History for directories). */
  'history:listDir': async (_e: IpcMainInvokeEvent, d: string) => {
    const index = await readHistoryIndex()
    const out: Array<{ path: string; id: string; time: number }> = []
    for (const [key, path] of Object.entries(index)) {
      if (!path.startsWith(d.endsWith('/') ? d : `${d}/`)) continue
      const files = await readdir(join(userDir(), 'local-history', key)).catch(() => [] as string[])
      for (const f of files) if (/^\d+\.txt$/.test(f)) out.push({ path, id: f, time: Number(f.slice(0, -4)) })
    }
    return out.sort((a, b) => b.time - a.time).slice(0, 300)
  },
  'history:list': async (_e: IpcMainInvokeEvent, p: string) => {
    const files = await readdir(historyDir(p)).catch(() => [] as string[])
    return files.filter((f) => /^\d+\.txt$/.test(f)).map((f) => ({ id: f, time: Number(f.slice(0, -4)) })).sort((a, b) => b.time - a.time)
  },
  'history:read': (_e: IpcMainInvokeEvent, p: string, id: string) => readFile(join(historyDir(p), basename(id)), 'utf8'),
  'fs:writeBase64': async (_e: IpcMainInvokeEvent, p: string, b64: string) => {
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, Buffer.from(b64, 'base64'))
  },
  'fs:create': async (_e: IpcMainInvokeEvent, p: string, isDir: boolean) => {
    try {
      await access(p)
      throw new Error(`${basename(p)} already exists`)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    if (isDir) await mkdir(p, { recursive: true })
    else {
      await mkdir(dirname(p), { recursive: true })
      await writeFile(p, '')
    }
  },
  'fs:rename': (_e: IpcMainInvokeEvent, from: string, to: string) => rename(from, to),
  'fs:trash': (_e: IpcMainInvokeEvent, p: string) => shell.trashItem(p),
  'fs:cleanCompiled': (_e: IpcMainInvokeEvent, root: string) => cleanCompiled(root),
  /** Removes a folder that holds nothing but __pycache__ (refuses anything else). */
  'fs:removeEmptyDir': async (_e: IpcMainInvokeEvent, p: string) => {
    const left = (await readdir(p)).filter((n) => n !== '__pycache__')
    if (left.length) throw new Error(`${basename(p)} is not empty (${left.slice(0, 3).join(', ')})`)
    await rm(p, { recursive: true, force: true })
  },
  'fs:exists': async (_e: IpcMainInvokeEvent, p: string) => {
    try {
      await access(p)
      return true
    } catch {
      return false
    }
  },
  'fs:stat': async (_e: IpcMainInvokeEvent, p: string) => {
    const s = await stat(p)
    return { size: s.size, mtime: s.mtimeMs, isDir: s.isDirectory() }
  },
  'fs:listFiles': (_e: IpcMainInvokeEvent, root: string) => listFiles(root),
  'fs:search': (_e: IpcMainInvokeEvent, root: string, q: string, o: SearchOpts) => search(root, q, o),
  'fs:replaceAll': (_e: IpcMainInvokeEvent, paths: string[], q: string, r: string, o: SearchOpts) => replaceAll(paths, q, r, o),
  'fs:todos': (_e: IpcMainInvokeEvent, root: string, patterns?: string[]) => todos(root, patterns),
  'fs:watch': (e: IpcMainInvokeEvent, root: string) => watchRoot(e.sender, root),
  /** a project folder, or a .pml project file (resolved to its folder) */
  'dialog:openProject': async (e: IpcMainInvokeEvent, title?: string) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender)!, { title, properties: ['openDirectory', 'openFile', 'createDirectory'], filters: [{ name: 'PyTechie Project', extensions: ['pml'] }] })
    return r.canceled ? null : projectRootOf(r.filePaths[0])
  },
  'dialog:openFolder': async (e: IpcMainInvokeEvent, title?: string) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender)!, { title, properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  },
  'dialog:openFile': async (e: IpcMainInvokeEvent, opts: { title?: string; filters?: Electron.FileFilter[]; defaultPath?: string } = {}) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender)!, { ...opts, properties: ['openFile', 'showHiddenFiles'] })
    return r.canceled ? null : r.filePaths[0]
  },
  /** A project file's real path, refused when it resolves outside the project (a symbolic link leading out). */
  'fs:realInside': async (_e: IpcMainInvokeEvent, root: string, path: string): Promise<string> => {
    const { realpath } = await import('node:fs/promises')
    const [r, p] = await Promise.all([realpath(root), realpath(path)])
    if (p !== r && !p.startsWith(r + '/')) throw new Error(`${path} leads outside the project`)
    return p
  },
  /** The EditorConfig properties of a file: .editorconfig files from its folder up to one with root = true. */
  'editorconfig:resolve': (_e: IpcMainInvokeEvent, path: string): Record<string, string> => {
    const files: Array<{ dir: string; text: string }> = []
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      const f = join(dir, '.editorconfig')
      if (existsSync(f)) {
        const text = readFileSync(f, 'utf8')
        files.push({ dir, text })
        if (parseEditorConfig(text).root) break
      }
      if (dirname(dir) === dir) break
    }
    return resolveEditorConfig(files, path)
  },
  'dialog:saveFile': async (e: IpcMainInvokeEvent, defaultPath?: string) => {
    const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender)!, { defaultPath })
    return r.canceled ? null : r.filePath
  },
  'dialog:confirm': async (e: IpcMainInvokeEvent, message: string, detail?: string, buttons = ['OK', 'Cancel']) => {
    const r = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender)!, { type: 'question', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 })
    return r.response
  },
  'shell:reveal': (_e: IpcMainInvokeEvent, p: string) => shell.showItemInFolder(p),
  'shell:openExternal': (_e: IpcMainInvokeEvent, url: string) => {
    if (!/^https?:\/\//.test(url)) throw new Error('Only http(s) URLs can be opened')
    return shell.openExternal(url)
  }
}
