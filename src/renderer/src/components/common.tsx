import {
  Braces, ChevronRight, File, FileCode2, FileJson, FileText, FlaskConical, Folder, FolderOpen, Image, Info, NotebookPen,
  Settings2, Sheet, TerminalSquare, X, CircleAlert, CircleCheck, TriangleAlert, Database, Container, Lock, Minus
} from 'lucide-react'
import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { create } from 'zustand'
import { findFileLinks } from '../../../shared/parse'
import { basename, extname, joinPath, isAbsPath } from '../api'
import { getState, setState, useStore, type OutputChunk, type ToolSide } from '../store'
import { openFile } from '../services/editor'
import { renderMarkdown } from '../plugins/host'

// ---------- splitter ----------
export function Splitter({ dir, onDrag, onEnd }: { dir: 'v' | 'h'; onDrag: (delta: number) => void; onEnd?: () => void }): JSX.Element {
  const [drag, setDrag] = useState(false)
  return (
    <div
      className={`splitter ${dir}${drag ? ' drag' : ''}`}
      onMouseDown={(e) => {
        e.preventDefault()
        let last = dir === 'v' ? e.clientX : e.clientY
        setDrag(true)
        document.body.style.cursor = dir === 'v' ? 'col-resize' : 'row-resize'
        const move = (ev: MouseEvent): void => {
          const cur = dir === 'v' ? ev.clientX : ev.clientY
          onDrag(cur - last)
          last = cur
        }
        const up = (): void => {
          setDrag(false)
          document.body.style.cursor = ''
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
          onEnd?.()
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }}
    />
  )
}

// ---------- markdown ----------
export function Markdown({ text, className = '' }: { text: string; className?: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) void renderMermaidIn(ref.current)
  }, [text])
  return <div ref={ref} className={`md-render ${className}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
}

// Mermaid diagrams (```mermaid blocks): the library is loaded on first use; strict mode sanitizes its SVG
let mermaidLib: Promise<typeof import('mermaid').default> | null = null
let mermaidSeq = 0
export async function renderMermaidIn(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')]
  if (!blocks.length) return
  mermaidLib ??= import('mermaid').then((m) => {
    const light = /light/.test(getState().settings?.theme ?? '')
    m.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: light ? 'default' : 'dark' })
    return m.default
  })
  const mermaid = await mermaidLib
  for (const code of blocks) {
    const pre = code.parentElement
    if (!pre?.isConnected) continue
    try {
      const { svg } = await mermaid.render(`pytechie-mermaid-${++mermaidSeq}`, code.textContent ?? '')
      const div = document.createElement('div')
      div.className = 'mermaid-diagram'
      div.innerHTML = svg
      pre.replaceWith(div)
    } catch (e) {
      pre.classList.add('mermaid-error')
      pre.title = `Mermaid: ${e instanceof Error ? e.message : String(e)}`
    }
  }
}

// ---------- file icons ----------
export function FileIcon({ path, isDir, open, size = 15 }: { path: string; isDir?: boolean; open?: boolean; size?: number }): JSX.Element {
  const style: CSSProperties = { flexShrink: 0 }
  if (isDir) return open ? <FolderOpen size={size} style={{ ...style, color: 'var(--accent)' }} /> : <Folder size={size} style={{ ...style, color: 'var(--text-dim)' }} />
  const b = basename(path).toLowerCase()
  const e = extname(path)
  if (/^test_.*\.py$|_test\.py$/.test(b)) return <FlaskConical size={size} style={{ ...style, color: 'var(--ok)' }} />
  if (e === 'py' || e === 'pyi') return <FileCode2 size={size} style={{ ...style, color: '#4f9cf0' }} />
  if (e === 'ipynb') return <NotebookPen size={size} style={{ ...style, color: '#f59e0b' }} />
  if (e === 'md' || e === 'rst' || e === 'txt') return <FileText size={size} style={{ ...style, color: 'var(--text-dim)' }} />
  if (e === 'json' || e === 'jsonl') return <FileJson size={size} style={{ ...style, color: '#e9b44c' }} />
  if (e === 'csv' || e === 'tsv' || e === 'xlsx' || e === 'parquet') return <Sheet size={size} style={{ ...style, color: '#4fc38a' }} />
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(e)) return <Image size={size} style={{ ...style, color: '#c084fc' }} />
  if (['toml', 'cfg', 'ini', 'yaml', 'yml'].includes(e) || b.startsWith('.env') || b === 'requirements.txt') return <Settings2 size={size} style={{ ...style, color: '#94a3b8' }} />
  if (['sh', 'zsh', 'bash'].includes(e)) return <TerminalSquare size={size} style={{ ...style, color: '#4fc38a' }} />
  if (['sqlite', 'db', 'sqlite3', 'sql'].includes(e)) return <Database size={size} style={{ ...style, color: '#5aa7ff' }} />
  if (b === 'dockerfile' || b.startsWith('docker-compose')) return <Container size={size} style={{ ...style, color: '#5aa7ff' }} />
  if (['js', 'ts', 'tsx', 'jsx', 'html', 'css'].includes(e)) return <Braces size={size} style={{ ...style, color: '#e9b44c' }} />
  if (b.endsWith('.lock')) return <Lock size={size} style={{ ...style, color: 'var(--text-faint)' }} />
  return <File size={size} style={{ ...style, color: 'var(--text-faint)' }} />
}

// ---------- fuzzy matching ----------
export function fuzzy(query: string, text: string): { score: number; idx: number[] } | null {
  if (!query) return { score: 0, idx: [] }
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  const idx: number[] = []
  let score = 0
  let ti = 0
  let prev = -2
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found < 0) return null
    const boundary = found === 0 || /[/_\-. ]/.test(text[found - 1]) || (text[found] !== t[found] && text[found - 1] === t[found - 1])
    score += found === prev + 1 ? 6 : boundary ? 8 : 1
    score -= Math.min(found - ti, 10) * 0.2
    idx.push(found)
    prev = found
    ti = found + 1
  }
  if (t.startsWith(q)) score += 15
  score -= text.length * 0.02
  return { score, idx }
}

export function Highlight({ text, idx }: { text: string; idx: number[] }): JSX.Element {
  if (!idx.length) return <>{text}</>
  const set = new Set(idx)
  return <>{[...text].map((c, i) => (set.has(i) ? <mark key={i}>{c}</mark> : c))}</>
}

// ---------- output with clickable file links ----------
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g

export function resolveLinkPath(p: string, cwd?: string): string {
  if (isAbsPath(p)) return p
  return joinPath(cwd || getState().project?.root || '/', p)
}

export function LinkedText({ text, cwd }: { text: string; cwd?: string }): JSX.Element {
  const clean = text.replace(ANSI, '').replace(/\r(?!\n)/g, '\n')
  const links = findFileLinks(clean)
  if (!links.length) return <>{clean}</>
  const parts: ReactNode[] = []
  let at = 0
  links.forEach((l, i) => {
    if (l.start > at) parts.push(clean.slice(at, l.start))
    parts.push(
      <span key={i} className="flink" onClick={() => void openFile(resolveLinkPath(l.path, cwd), { line: l.line, column: l.column })}>
        {clean.slice(l.start, l.end)}
      </span>
    )
    at = l.end
  })
  parts.push(clean.slice(at))
  return <>{parts}</>
}

// Memoized: appending output replaces only the last chunk object, so a training loop printing many
// lines per second re-renders one chunk instead of re-running link detection over the whole log.
const OutputChunkView = memo(function OutputChunkView({ chunk, cwd }: { chunk: OutputChunk; cwd?: string }) {
  return (
    <span className={chunk.stream}>
      <LinkedText text={chunk.text} cwd={cwd} />
    </span>
  )
})

/** `children` go after the last chunk (the Run console's inline input); `onActivate`: a click without selecting text. */
export function OutputView({ chunks, cwd, follow = true, children, onActivate }: { chunks: OutputChunk[]; cwd?: string; follow?: boolean; children?: ReactNode; onActivate?: () => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useLayoutEffect(() => {
    if (follow && stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  }, [chunks, follow])
  return (
    <div
      ref={ref}
      className="output panel-body"
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
      }}
      onMouseUp={(e) => {
        if (onActivate && !window.getSelection()?.toString() && !(e.target as HTMLElement).closest('.flink')) onActivate()
      }}
    >
      {chunks.map((c, i) => (
        <OutputChunkView key={i} chunk={c} cwd={cwd} />
      ))}
      {children}
    </div>
  )
}

// ---------- context menu ----------
export type MenuItem = { label: string; icon?: ReactNode; keys?: string; run: () => void; disabled?: boolean } | 'sep'
const useMenu = create<{ menu: { x: number; y: number; items: MenuItem[] } | null }>(() => ({ menu: null }))

export function showMenu(e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]): void {
  e.preventDefault?.()
  useMenu.setState({ menu: { x: e.clientX, y: e.clientY, items } })
}

export function MenuHost(): JSX.Element | null {
  const menu = useMenu((s) => s.menu)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  useLayoutEffect(() => {
    if (!menu || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setPos({ x: Math.min(menu.x, window.innerWidth - r.width - 8), y: Math.min(menu.y, window.innerHeight - r.height - 8) })
  }, [menu])
  useEffect(() => {
    if (!menu) return
    const close = (): void => useMenu.setState({ menu: null })
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    setTimeout(() => window.addEventListener('mousedown', close), 0)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  if (!menu) return null
  return (
    <div className="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
      {menu.items.map((it, i) =>
        it === 'sep' ? (
          <div key={i} className="menu-sep" />
        ) : (
          <div
            key={i}
            className={`menu-item${it.disabled ? ' disabled' : ''}`}
            onClick={() => {
              useMenu.setState({ menu: null })
              it.run()
            }}
          >
            <span style={{ width: 16, display: 'inline-flex' }}>{it.icon}</span>
            {it.label}
            {it.keys && <span className="k">{it.keys}</span>}
          </div>
        )
      )}
    </div>
  )
}

// ---------- modal ----------
export function Modal({ title, icon, onClose, children, footer, width = 560, className = '' }: { title?: ReactNode; icon?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number; className?: string }): JSX.Element {
  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [onClose])
  return (
    <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog ${className}`} style={{ width }}>
        {title && (
          <div className="dialog-head">
            {icon}
            {title}
            <span className="spacer" />
            <button className="icon-btn sm" onClick={onClose} aria-label="Close">
              <X size={14} />
            </button>
          </div>
        )}
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  )
}

// ---------- toasts ----------
export function Toasts(): JSX.Element {
  const toasts = useStore((s) => s.toasts)
  const notices = useStore((s) => s.notices)
  const shown = toasts.map((id) => notices.find((n) => n.id === id)).filter(Boolean).slice(-4)
  const icon = { info: <Info size={17} className="info" />, success: <CircleCheck size={17} className="ok" />, warning: <TriangleAlert size={17} className="warn" />, error: <CircleAlert size={17} className="err" /> }
  return (
    <div className="toasts">
      {shown.map((n) => (
        <div key={n!.id} className="toast">
          <div style={{ paddingTop: 1 }}>{icon[n!.kind]}</div>
          <div className="grow">
            <div className="t-title">{n!.title}</div>
            {n!.body && <div className="t-body">{n!.body}</div>}
            {n!.actions && (
              <div className="row" style={{ marginTop: 8 }}>
                {n!.actions.map((a) => (
                  <a
                    key={a.label}
                    onClick={() => {
                      a.run()
                      setState((s) => ({ toasts: s.toasts.filter((t) => t !== n!.id) }))
                    }}
                  >
                    {a.label}
                  </a>
                ))}
              </div>
            )}
          </div>
          <button className="icon-btn sm" onClick={() => setState((s) => ({ toasts: s.toasts.filter((t) => t !== n!.id) }))}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}

export function Twisty({ open }: { open: boolean }): JSX.Element {
  return (
    <span className="twisty">
      <ChevronRight size={13} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform .1s' }} />
    </span>
  )
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }): JSX.Element {
  return (
    <div className="empty">
      {icon}
      <div>{title}</div>
      {children}
    </div>
  )
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export const ToolCtx = createContext<{ id: string; side: ToolSide; title: string } | null>(null)

/** Tool-window header; adds the "hide" button for the window it is rendered in. */
export function PanelHead({ title, children }: { title?: ReactNode; children?: ReactNode }): JSX.Element {
  const ctx = useContext(ToolCtx)
  return (
    <div className="panel-head">
      <span className="title">{title ?? ctx?.title}</span>
      {children}
      <span className="spacer" />
      {ctx && (
        <button className="icon-btn sm" title="Hide" onClick={() => setState((s) => ({ tool: { ...s.tool, [ctx.side]: null } }))}>
          <Minus size={14} />
        </button>
      )}
    </div>
  )
}

/** Renders a Jupyter-style MIME bundle (kernel display/result output). */
export function MimeView({ data }: { data: Record<string, string> }): JSX.Element {
  if (data['image/png']) return <img className="rich-img" src={`data:image/png;base64,${data['image/png']}`} />
  if (data['image/jpeg']) return <img className="rich-img" src={`data:image/jpeg;base64,${data['image/jpeg']}`} />
  if (data['image/svg+xml']) return <div className="rich-html" dangerouslySetInnerHTML={{ __html: renderSvg(data['image/svg+xml']) }} />
  if (data['text/html']) return <div className="rich-html" dangerouslySetInnerHTML={{ __html: renderHtml(data['text/html']) }} />
  if (data['text/markdown']) return <Markdown text={data['text/markdown']} />
  return <pre className="selectable" style={{ margin: 0, font: '12.5px/1.5 var(--mono)', whiteSpace: 'pre-wrap' }}>{data['text/plain'] ?? ''}</pre>
}

import DOMPurify from 'dompurify'
const renderHtml = (h: string): string => DOMPurify.sanitize(h, { FORBID_TAGS: ['script', 'iframe', 'object', 'embed'], FORBID_ATTR: ['onerror', 'onload'] })
const renderSvg = (h: string): string => DOMPurify.sanitize(h, { USE_PROFILES: { svg: true, svgFilters: true } })

