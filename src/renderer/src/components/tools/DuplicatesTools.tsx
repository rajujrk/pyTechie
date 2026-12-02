import { Copy, FileDiff, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { create } from 'zustand'
import { basename, invoke, relPath, uriPath } from '../../api'
import { monaco } from '../../monaco/setup'
import { currentFile, modelFor, openFile, openVirtualTab } from '../../services/editor'
import { reasonOf } from '../../services/refactor'
import { errorText, getState, showTool, useStore } from '../../store'
import { askForm } from '../dialogs/Ask'
import { Empty, PanelHead, Twisty } from '../common'

/** Locate Duplicates: groups of repeated code (python/pytechie_duplicates.py), each copy leading to its lines, any
 *  copy comparable with the group's first one. */
type CopyAt = { path: string; start: number; end: number }
type Group = { size: number; lines: number; copies: CopyAt[] }
type Options = { scope: 'project' | 'file'; file?: string; minSize: number; anonymizeNames: boolean; anonymizeLiterals: boolean }
type Found = { groups: Group[]; files: number; truncated: boolean; options: Options }

const useDuplicates = create<{ found: Found | null; busy: boolean; error: string }>(() => ({ found: null, busy: false, error: '' }))

async function search(options: Options): Promise<void> {
  const root = getState().project?.root
  if (!root) return
  useDuplicates.setState({ busy: true, error: '' })
  showTool('duplicates')
  // what is open in an editor counts, saved or not
  const sources = Object.fromEntries(monaco.editor.getModels().filter((m) => m.uri.scheme === 'file' && uriPath(m.uri).endsWith('.py')).map((m) => [uriPath(m.uri), m.getValue()]))
  try {
    const r = await invoke<Omit<Found, 'options'>>('insight:request', 'find_duplicates', { root, paths: [root], minSize: options.minSize, anonymizeNames: options.anonymizeNames, anonymizeLiterals: options.anonymizeLiterals, sources })
    const groups = options.scope === 'file' ? r.groups.filter((g) => g.copies.some((c) => c.path === options.file)) : r.groups
    useDuplicates.setState({ found: { ...r, groups, options }, busy: false })
  } catch (e) {
    useDuplicates.setState({ busy: false, error: reasonOf(e) || errorText(e) })
  }
}

/** Locate Duplicates…: scope, minimum size and what is made anonymous before comparing. */
export async function locateDuplicates(): Promise<void> {
  const file = currentFile()
  const last = useDuplicates.getState().found?.options
  const r = await askForm({
    title: 'Locate Duplicates',
    fields: [
      {
        key: 'scope', label: 'Scope', type: 'select', value: 'project',
        options: [{ value: 'project', label: 'Whole project' }, ...(file?.endsWith('.py') ? [{ value: 'file', label: `Copies of code in ${basename(file)}` }] : [])]
      },
      {
        key: 'size', label: 'Minimum size', type: 'select', value: String(last?.minSize ?? 40),
        options: [{ value: '25', label: 'Small fragments' }, { value: '40', label: 'Medium' }, { value: '80', label: 'Large blocks only' }]
      }
    ],
    checks: [
      { key: 'names', label: 'Variable names may differ', value: last?.anonymizeNames ?? true },
      { key: 'literals', label: 'Literals may differ', value: last?.anonymizeLiterals ?? true }
    ],
    okLabel: 'Find'
  })
  if (!r) return
  await search({ scope: r.scope === 'file' ? 'file' : 'project', file: file ?? undefined, minSize: Number(r.size), anonymizeNames: !!r.names, anonymizeLiterals: !!r.literals })
}

async function fragment(c: CopyAt): Promise<string> {
  const text = modelFor(c.path)?.getValue() ?? (await invoke<string>('fs:readFile', c.path))
  return text.split('\n').slice(c.start - 1, c.end).join('\n') + '\n'
}

async function compare(a: CopyAt, b: CopyAt, root: string): Promise<void> {
  const where = (c: CopyAt): string => `${relPath(root, c.path)}:${c.start}–${c.end}`
  const [original, modified] = await Promise.all([fragment(a), fragment(b)])
  openVirtualTab('diff', `${basename(a.path)} ↔ ${basename(b.path)}`, { path: a.path, original, modified, label: `${where(a)} ↔ ${where(b)}` }, `dup:${where(a)}:${where(b)}`)
}

export function DuplicatesView(): JSX.Element {
  const { found, busy, error } = useDuplicates()
  const root = useStore((s) => s.project?.root ?? '')
  const [open, setOpen] = useState<Set<number>>(new Set([0]))
  const flip = (i: number): void => setOpen((s) => {
    const x = new Set(s)
    if (x.has(i)) x.delete(i)
    else x.add(i)
    return x
  })
  const where = (c: CopyAt): string => `${relPath(root, c.path) || basename(c.path)}:${c.start}–${c.end}`
  return (
    <>
      <PanelHead>
        <button className="icon-btn sm" title="Locate Duplicates…" onClick={() => void locateDuplicates()}><Copy size={12} /></button>
        {found && <button className="icon-btn sm" title="Search Again" onClick={() => void search(found.options)}><RefreshCw size={12} className={busy ? 'info' : ''} /></button>}
        {found && <span className="faint" style={{ fontSize: 12 }}>{found.groups.length} duplicate{found.groups.length === 1 ? '' : 's'} in {found.files} files{found.truncated ? ' (the largest shown)' : ''}</span>}
      </PanelHead>
      {error && <div className="banner">{error}</div>}
      {busy && !found && <div className="empty"><span className="progress-line" />Comparing the project's code…</div>}
      {!busy && !found && !error && (
        <Empty icon={<Copy size={22} />} title="No search yet">
          <button className="btn" onClick={() => void locateDuplicates()}>Locate Duplicates…</button>
        </Empty>
      )}
      {found && !found.groups.length && <Empty icon={<Copy size={22} />} title="No duplicates found"><span className="faint">Try a smaller minimum size.</span></Empty>}
      {found && found.groups.length > 0 && (
        <div className="panel-body">
          {found.groups.map((g, i) => (
            <div key={i}>
              <div className="tree-row dup-group" onClick={() => flip(i)}>
                <Twisty open={open.has(i)} />
                <span className="name">{g.copies.length} copies · {g.lines} lines</span>
                <span className="meta faint ellipsis">{g.copies.map((c) => basename(c.path)).filter((n, k, all) => all.indexOf(n) === k).join(', ')} · size {g.size}</span>
              </div>
              {open.has(i) &&
                g.copies.map((c, k) => (
                  <div key={`${c.path}:${c.start}`} className="tree-row dup-copy" style={{ paddingLeft: 34 }} title={c.path} onClick={() => void openFile(c.path, { line: c.start, endLine: c.end, endColumn: 1e6 })}>
                    <span className="name ellipsis grow">{where(c)}</span>
                    {k > 0 && (
                      <button className="icon-btn sm" title={`Compare with ${where(g.copies[0])}`} onClick={(e) => (e.stopPropagation(), void compare(g.copies[0], c, root))}>
                        <FileDiff size={12} />
                      </button>
                    )}
                  </div>
                ))}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
