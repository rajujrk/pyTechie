import { Copy, Download, Maximize2, Network, RefreshCw, ZoomIn, ZoomOut } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { basename, invoke, relPath, uriPath } from '../api'
import { monaco } from '../monaco/setup'
import { openFile, openVirtualTab } from '../services/editor'
import { reasonOf } from '../services/refactor'
import { errorText, getState, notify, useStore, type Tab } from '../store'
import { Empty, renderMermaidIn } from './common'

/** Diagrams from the Python sources (python/pytechie_diagram.py): a class diagram of files / packages, and the
 *  FastAPI dependency graph. Rendered with Mermaid; a class or a node leads to its source. */
type Kind = 'classes' | 'fastapi'
type NavItem = { id: string; name: string; path: string | null; line: number | null; module?: string }
type Result = { mermaid: string | null; items: NavItem[]; note: string }

export function showClassDiagram(paths: string[], title: string): void {
  openVirtualTab('diagram', `Diagram: ${title}`, { kind: 'classes', paths }, `diagram:classes:${paths.join('|')}`)
}

export function showFastApiGraph(): void {
  const root = getState().project?.root
  if (root) openVirtualTab('diagram', 'FastAPI Dependencies', { kind: 'fastapi', paths: [root] }, `diagram:fastapi:${root}`)
}

/** Node id in Mermaid's SVG → the diagram's own id (class diagrams: classId-<id>-<n>, flowcharts: flowchart-<id>-<n>). */
const nodeId = (el: Element): string | null => /(?:classId|flowchart)-(.+)-\d+$/.exec(el.id)?.[1] ?? null

export function DiagramView({ tab }: { tab: Tab }): JSX.Element {
  const { kind, paths } = tab.data as { kind: Kind; paths: string[] }
  const root = useStore((s) => s.project?.root ?? '')
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const host = useRef<HTMLDivElement>(null)

  const load = async (): Promise<void> => {
    setError('')
    // what is open in an editor counts, saved or not
    const inScope = (p: string): boolean => paths.some((x) => p === x || p.startsWith(x + '/'))
    const sources = Object.fromEntries(monaco.editor.getModels().filter((m) => m.uri.scheme === 'file' && uriPath(m.uri).endsWith('.py') && inScope(uriPath(m.uri))).map((m) => [uriPath(m.uri), m.getValue()]))
    try {
      if (kind === 'classes') {
        const r = await invoke<{ mermaid: string | null; classes: NavItem[]; truncated: boolean }>('insight:request', 'diagram_classes', { root, paths, sources })
        setResult({ mermaid: r.mermaid, items: r.classes, note: r.truncated ? `The first ${r.classes.length} classes are shown.` : '' })
      } else {
        const r = await invoke<{ mermaid: string | null; nodes: NavItem[]; endpoints: number }>('insight:request', 'diagram_fastapi', { root, paths, sources })
        setResult({ mermaid: r.mermaid, items: r.nodes, note: r.endpoints ? `${r.endpoints} endpoint${r.endpoints === 1 ? '' : 's'}` : '' })
      }
    } catch (e) {
      setResult(null)
      setError(reasonOf(e) || errorText(e))
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id])

  const go = (item: NavItem | undefined): void => {
    if (item?.path) void openFile(item.path, { line: item.line ?? 1 })
  }
  useEffect(() => {
    const el = host.current
    if (!el || !result?.mermaid) return
    el.replaceChildren()
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.className = 'language-mermaid'
    code.textContent = result.mermaid
    pre.append(code)
    el.append(pre)
    void renderMermaidIn(el).then(() => {
      for (const node of el.querySelectorAll('g.node')) {
        const item = result.items.find((i) => i.id === nodeId(node))
        if (!item?.path) continue
        node.classList.add('diagram-link')
        node.addEventListener('click', () => go(item))
      }
      if (el.querySelector('.mermaid-error')) setError(`The diagram could not be drawn: ${el.querySelector('.mermaid-error')?.getAttribute('title') ?? ''}`)
    })
  }, [result])

  const save = async (): Promise<void> => {
    if (!result?.mermaid) return
    const name = kind === 'fastapi' ? 'fastapi-dependencies' : basename(paths[0] ?? 'diagram').replace(/\.py$/, '')
    const target = await invoke<string | null>('dialog:saveFile', `${root}/${name}.mmd`)
    if (!target) return
    const svg = host.current?.querySelector('svg')?.outerHTML
    if (target.endsWith('.svg') && !svg) return void notify('error', 'The diagram is not drawn yet')
    await invoke('fs:writeFile', target, target.endsWith('.svg') ? svg : result.mermaid + '\n')
    notify('success', 'Diagram saved', target.endsWith('.svg') ? relPath(root, target) : `${relPath(root, target)} (Mermaid; save as .svg for a picture)`)
  }

  return (
    <div className="diagram-view">
      <div className="diagram-toolbar">
        <Network size={14} className="faint" />
        <span className="ellipsis" title={paths.join('\n')}>{kind === 'fastapi' ? 'FastAPI dependencies' : paths.map((p) => relPath(root, p) || basename(p)).join(', ')}</span>
        {result?.note && <span className="faint">{result.note}</span>}
        <span className="spacer" />
        <button className="icon-btn sm" title="Refresh" onClick={() => void load()}><RefreshCw size={13} /></button>
        <button className="icon-btn sm" title="Zoom Out" onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}><ZoomOut size={13} /></button>
        <span className="faint mono" style={{ fontSize: 11, minWidth: 34, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
        <button className="icon-btn sm" title="Zoom In" onClick={() => setZoom((z) => Math.min(4, z * 1.25))}><ZoomIn size={13} /></button>
        <button className="icon-btn sm" title="Actual Size" onClick={() => setZoom(1)}><Maximize2 size={13} /></button>
        <button className="icon-btn sm" title="Copy Mermaid" disabled={!result?.mermaid} onClick={() => result?.mermaid && void navigator.clipboard.writeText(result.mermaid).then(() => notify('info', 'Mermaid copied'))}><Copy size={13} /></button>
        <button className="icon-btn sm" title="Save As… (.mmd, or .svg)" disabled={!result?.mermaid} onClick={() => void save()}><Download size={13} /></button>
      </div>
      {error && <div className="banner">{error}</div>}
      {result && !result.mermaid ? (
        <Empty icon={<Network size={22} />} title={kind === 'fastapi' ? 'No FastAPI endpoints found' : 'No classes found'}>
          <span className="faint">{kind === 'fastapi' ? 'Endpoints are functions decorated with @app.get(…), @router.post(…) and the like.' : 'The selected files define no classes.'}</span>
        </Empty>
      ) : (
        <div className="diagram-body">
          <div className="diagram-list">
            {result?.items.map((i) => (
              <div key={i.id} className={`list-row${i.path ? '' : ' faint'}`} title={i.path ? `${i.path}:${i.line}` : 'not in the scanned files'} onClick={() => go(i)}>
                <span className="ellipsis grow">{i.name}</span>
                {i.module && <span className="faint ellipsis" style={{ fontSize: 11 }}>{i.module}</span>}
              </div>
            ))}
          </div>
          <div className="diagram-canvas">
            {!result && !error && <div className="empty"><span className="progress-line" />Reading the sources…</div>}
            <div ref={host} className="diagram-svg" style={{ zoom }} />
          </div>
        </div>
      )}
    </div>
  )
}
