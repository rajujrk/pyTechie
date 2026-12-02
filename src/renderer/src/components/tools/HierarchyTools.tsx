import { Network, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { basename, invoke, relPath } from '../../api'
import { insightParams } from '../../monaco/setup'
import { getActiveEditor, openFile } from '../../services/editor'
import { reasonOf } from '../../services/refactor'
import { notify, showTool, useStore } from '../../store'
import { Empty, PanelHead, Twisty } from '../common'

/** Hierarchy tool window: callers / callees of a function, supertypes / subtypes of a class. */
type HNode = { name: string; path: string | null; line: number; column: number; kind: string; calls?: number[]; children?: HNode[] }
type Req = { kind: 'type' | 'call'; params: Record<string, unknown>; nonce: number }
type CallResult = { root: HNode; items: HNode[] }
type TypeResult = { root: HNode; supers: HNode[]; subs: HNode[] }

const useHierarchy = create<{ req: Req | null }>(() => ({ req: null }))
const insight = <T,>(method: string, params: unknown): Promise<T> => invoke<T>('insight:request', method, params)

/** Type Hierarchy (⌃H) / Call Hierarchy (⌃⌥H) for the class or function at the caret. */
export function showHierarchy(kind: 'type' | 'call'): void {
  const ed = getActiveEditor()
  const model = ed?.getModel()
  if (!ed || !model || model.getLanguageId() !== 'python') return void notify('info', 'Hierarchies work in Python files')
  useHierarchy.setState({ req: { kind, params: insightParams(model, ed.getPosition()!), nonce: Date.now() } })
  showTool('hierarchy')
}

const KIND_LETTER: Record<string, string> = { class: 'C', method: 'm', function: 'f', module: 'M', library: 'L', unresolved: '?' }
const key = (n: HNode): string => `${n.path}:${n.line}:${n.name}`

function Row({ node, depth, open, expandable, onToggle, root }: { node: HNode; depth: number; open?: boolean; expandable?: boolean; onToggle?: () => void; root: string | undefined }): JSX.Element {
  const where = node.path ? `${root && node.path.startsWith(root) ? relPath(root, node.path) : basename(node.path)}:${node.line}` : ''
  const go = (): void => {
    if (node.path) void openFile(node.path, { line: node.calls?.[0] ?? node.line, column: node.calls?.length ? undefined : node.column + 1 })
  }
  return (
    <div className={`tree-row h-row h-${node.kind}`} style={{ paddingLeft: 6 + depth * 14 }} title={node.path ? `${node.path}:${node.line}` : node.name} onClick={() => expandable && onToggle?.()} onDoubleClick={go}>
      {expandable ? <Twisty open={!!open} /> : <span className="twisty" />}
      <span className={`h-kind h-kind-${node.kind}`}>{KIND_LETTER[node.kind] ?? '•'}</span>
      <span className="name">{node.name}</span>
      <span className="meta faint ellipsis">
        {where}
        {node.calls && node.calls.length > 1 ? ` · ${node.calls.length} calls` : ''}
      </span>
    </div>
  )
}

function TypeTree({ nodes, depth, root }: { nodes: HNode[]; depth: number; root: string | undefined }): JSX.Element {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const flip = (k: string): void => setClosed((s) => {
    const x = new Set(s)
    if (x.has(k)) x.delete(k)
    else x.add(k)
    return x
  })
  return (
    <>
      {nodes.map((n) => {
        const open = !closed.has(key(n))
        const kids = n.children ?? []
        return (
          <div key={key(n)}>
            <Row node={n} depth={depth} open={open} expandable={kids.length > 0} root={root} onToggle={() => flip(key(n))} />
            {open && kids.length > 0 && <TypeTree nodes={kids} depth={depth + 1} root={root} />}
          </div>
        )
      })}
    </>
  )
}

export function HierarchyView(): JSX.Element {
  const req = useHierarchy((s) => s.req)
  const root = useStore((s) => s.project?.root)
  const [mode, setMode] = useState<'callers' | 'callees'>('callers')
  const [calls, setCalls] = useState<CallResult | null>(null)
  const [types, setTypes] = useState<TypeResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // call trees load one level at a time, when a node is opened
  const [kids, setKids] = useState<Record<string, HNode[] | string>>({})
  const [open, setOpen] = useState<Set<string>>(new Set())

  const load = async (): Promise<void> => {
    if (!req) return
    setBusy(true)
    setError('')
    setKids({})
    setOpen(new Set())
    try {
      if (req.kind === 'call') {
        setTypes(null)
        setCalls(await insight<CallResult>('call_hierarchy', { ...req.params, mode }))
      } else {
        setCalls(null)
        setTypes(await insight<TypeResult>('type_hierarchy', req.params))
      }
    } catch (e) {
      setCalls(null)
      setTypes(null)
      setError(reasonOf(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req?.nonce, mode])

  const expandable = (n: HNode): boolean => !!n.path && (n.kind === 'function' || n.kind === 'method')
  const toggle = async (n: HNode): Promise<void> => {
    const k = key(n)
    setOpen((s) => {
      const x = new Set(s)
      if (x.has(k)) x.delete(k)
      else x.add(k)
      return x
    })
    if (kids[k] || !req) return
    setKids((s) => ({ ...s, [k]: 'Searching…' }))
    try {
      const r = await insight<CallResult>('call_hierarchy', { ...req.params, mode, target: { path: n.path, line: n.line, name: n.name } })
      setKids((s) => ({ ...s, [k]: r.items }))
    } catch (e) {
      setKids((s) => ({ ...s, [k]: reasonOf(e) }))
    }
  }
  const note = (text: string, depth: number): JSX.Element => <div className="faint h-note" style={{ paddingLeft: 34 + depth * 14 }}>{text}</div>
  const callTree = (nodes: HNode[], depth: number, trail: string[]): JSX.Element[] =>
    nodes.map((n) => {
      const k = key(n)
      const isOpen = open.has(k)
      const c = kids[k]
      const recursive = trail.includes(k) // a function that calls itself: no endless tree
      return (
        <div key={`${trail.join('>')}>${k}`}>
          <Row node={n} depth={depth} open={isOpen} expandable={expandable(n) && !recursive} root={root} onToggle={() => void toggle(n)} />
          {isOpen && typeof c === 'string' && note(c, depth)}
          {isOpen && Array.isArray(c) && (c.length ? callTree(c, depth + 1, [...trail, k]) : note(mode === 'callers' ? 'No callers' : 'No calls', depth))}
        </div>
      )
    })

  return (
    <>
      <PanelHead>
        {req?.kind === 'call' && (
          <div className="subtabs">
            <span className={`subtab${mode === 'callers' ? ' on' : ''}`} onClick={() => setMode('callers')}>Callers</span>
            <span className={`subtab${mode === 'callees' ? ' on' : ''}`} onClick={() => setMode('callees')}>Callees</span>
          </div>
        )}
        {req && <button className="icon-btn sm" title="Refresh" onClick={() => void load()}><RefreshCw size={12} /></button>}
      </PanelHead>
      {!req ? (
        <Empty icon={<Network size={22} />} title="No hierarchy">
          <span className="faint">Put the caret on a class and press ⌃H for its type hierarchy, or on a function and press ⌃⌥H for its callers.</span>
        </Empty>
      ) : (
        <div className="panel-body h-body">
          {busy && note('Searching the project…', -1)}
          {error && <div className="banner">{error}</div>}
          {calls && (
            <>
              <Row node={calls.root} depth={0} root={root} />
              {calls.items.length ? callTree(calls.items, 1, [key(calls.root)]) : note(mode === 'callers' ? 'No callers in the project' : 'No calls', 0)}
            </>
          )}
          {types && (
            <>
              <div className="h-section">Supertypes</div>
              <Row node={types.root} depth={0} root={root} />
              {types.supers.length ? <TypeTree nodes={types.supers} depth={1} root={root} /> : note('Only object', 0)}
              <div className="h-section">Subtypes</div>
              <Row node={types.root} depth={0} root={root} />
              {types.subs.length ? <TypeTree nodes={types.subs} depth={1} root={root} /> : note('No subclasses in the project', 0)}
            </>
          )}
        </div>
      )}
    </>
  )
}
