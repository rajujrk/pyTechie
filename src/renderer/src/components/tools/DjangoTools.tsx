import { DatabaseZap, FilePlus2, Globe, Plus, RefreshCw, SquareTerminal } from 'lucide-react'
import { useState } from 'react'
import type { DjangoInfo } from '../../../../shared/types'
import { basename, relPath } from '../../api'
import { newDjangoApp, newModel, newView, refreshDjango, registerInAdmin, runManageTask } from '../../services/django'
import { openFile } from '../../services/editor'
import { useStore } from '../../store'
import { Empty, PanelHead, showMenu, Twisty, type MenuItem } from '../common'

/** Django tool window: apps with their models, views, admin registrations and files; URL patterns; templates. */
type N = { key: string; label: string; meta?: string; letter: string; kind: string; path?: string; line?: number; children?: N[]; menu?: MenuItem[] }

function tree(d: DjangoInfo, root: string): N[] {
  const rel = (p: string): string => (p.startsWith(root) ? relPath(root, p) : basename(p))
  const apps: N[] = d.apps.map((a) => {
    const f = a.files
    const group = (name: string, kids: N[]): N[] => (kids.length ? [{ key: `${a.name}/${name}`, label: name, letter: '', kind: 'group', children: kids }] : [])
    return {
      key: a.name, label: a.label, meta: rel(a.path), letter: 'A', kind: 'class', path: f.models ?? f.views, line: 1,
      menu: [{ label: 'New Model…', run: () => void newModel(a.label) }, { label: 'New View…', run: () => void newView(a.label) }],
      children: [
        ...group('Models', a.models.map((m) => ({
          key: `${a.name}.${m.name}`, label: m.name, letter: 'M', kind: 'class', path: f.models, line: m.line,
          meta: a.admin.some((r) => r.name === m.name) ? 'in admin' : undefined,
          menu: [{ label: 'Register in Admin', disabled: a.admin.some((r) => r.name === m.name), run: () => void registerInAdmin(a.label, m.name) }],
          children: m.fields.map((x) => ({ key: `${a.name}.${m.name}.${x}`, label: x, letter: 'f', kind: 'field', path: f.models, line: m.line }))
        }))),
        ...group('Views', a.views.map((v) => ({ key: `${a.name}:v:${v.name}`, label: v.name, meta: v.kind === 'class' ? 'class-based' : undefined, letter: v.kind === 'class' ? 'C' : 'f', kind: v.kind === 'class' ? 'class' : 'function', path: f.views, line: v.line }))),
        ...group('Admin', a.admin.map((r) => ({ key: `${a.name}:a:${r.name}`, label: r.name, meta: 'registered', letter: 'R', kind: 'field', path: f.admin, line: r.line }))),
        ...group('Commands', a.commands.map((c) => ({ key: `${a.name}:c:${c}`, label: c, letter: '›', kind: 'function', path: `${a.path}/management/commands/${c}.py`, line: 1 }))),
        ...group('Files', Object.entries(f).map(([k, p]) => ({ key: `${a.name}:file:${k}`, label: `${k}.py`, letter: 'py', kind: 'file', path: p, line: 1 })))
      ]
    }
  })
  return [
    { key: '#apps', label: 'Apps', letter: '', kind: 'section', children: apps },
    { key: '#urls', label: 'URLs', letter: '', kind: 'section', children: d.urls.map((u, i) => ({ key: `#u${i}`, label: `/${u.route}`, meta: `${u.view}${u.name ? ` · ${u.name}` : ''}`, letter: 'U', kind: 'function', path: u.path, line: u.line })) },
    { key: '#templates', label: 'Templates', letter: '', kind: 'section', children: d.templates.map((t) => ({ key: `#t:${t.path}`, label: t.name, meta: rel(t.path), letter: 'T', kind: 'file', path: t.path, line: 1 })) }
  ]
}

export function DjangoView(): JSX.Element {
  const d = useStore((s) => s.django)
  const root = useStore((s) => s.project?.root ?? '')
  // sections and apps start open; models and groups start closed
  const [flipped, setFlipped] = useState<Set<string>>(new Set())
  const isOpen = (n: N, depth: number): boolean => (depth <= 1) !== flipped.has(n.key)
  const flip = (k: string): void => setFlipped((s) => {
    const x = new Set(s)
    if (x.has(k)) x.delete(k)
    else x.add(k)
    return x
  })
  const go = (n: N): void => {
    if (n.path) void openFile(n.path, { line: n.line ?? 1 })
  }
  const rows = (nodes: N[], depth: number): JSX.Element[] =>
    nodes.map((n) => {
      const open = isOpen(n, depth)
      const kids = n.children ?? []
      if (n.kind === 'section') {
        return (
          <div key={n.key}>
            <div className="h-section dj-section" onClick={() => flip(n.key)}>{n.label} <span className="faint">{kids.length}</span></div>
            {open && (kids.length ? rows(kids, depth + 1) : <div className="faint h-note">None</div>)}
          </div>
        )
      }
      return (
        <div key={n.key}>
          <div className={`tree-row dj-row dj-${n.kind}`} style={{ paddingLeft: 6 + (depth - 1) * 14 }} title={n.path ? `${n.path}:${n.line}` : n.label}
            onClick={() => (kids.length ? flip(n.key) : go(n))} onDoubleClick={() => go(n)}
            onContextMenu={(e) => n.menu && showMenu(e, [...n.menu, 'sep', { label: 'Jump to Source', disabled: !n.path, run: () => go(n) }])}>
            {kids.length ? <Twisty open={open} /> : <span className="twisty" />}
            {n.letter && <span className={`h-kind h-kind-${n.kind}`}>{n.letter}</span>}
            <span className="name">{n.label}</span>
            {n.meta && <span className="meta faint ellipsis">{n.meta}</span>}
          </div>
          {open && kids.length > 0 && rows(kids, depth + 1)}
        </div>
      )
    })
  return (
    <>
      <PanelHead>
        <button className="icon-btn sm" title="Run manage.py Task… (⌥R)" onClick={() => void runManageTask()}><SquareTerminal size={12} /></button>
        <button className="icon-btn sm" title="New Django App…" onClick={() => void newDjangoApp()}><Plus size={12} /></button>
        <button className="icon-btn sm" title="makemigrations" onClick={() => void runManageTask('makemigrations')}><FilePlus2 size={12} /></button>
        <button className="icon-btn sm" title="migrate" onClick={() => void runManageTask('migrate')}><DatabaseZap size={12} /></button>
        <button className="icon-btn sm" title="Refresh" onClick={() => void refreshDjango()}><RefreshCw size={12} /></button>
      </PanelHead>
      {!d ? (
        <Empty icon={<Globe size={22} />} title="Not a Django project"><span className="faint">No manage.py was found in the project.</span></Empty>
      ) : (
        <div className="panel-body h-body dj-body">
          <div className="faint h-note ellipsis" title={d.settings ?? ''}>Settings: {d.settingsModule ?? 'not found'}</div>
          {rows(tree(d, root), 0)}
        </div>
      )}
    </>
  )
}
