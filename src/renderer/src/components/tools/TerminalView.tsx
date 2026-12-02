import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import { Columns2, Plus, Rows2, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { invoke, on, uid } from '../../api'
import { getState, notify, errorText, showTool } from '../../store'
import { PanelHead, showMenu } from '../common'

interface Term {
  id: string
  title: string
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  alive: boolean
  tab: string
}

/** A terminal tab: one or more panes split in one direction; `name` is set by Rename Session. */
interface TermTab {
  id: string
  name?: string
  panes: string[]
  dir: 'row' | 'column'
  focus: string
}

// Terminals live outside React so hiding the tool window keeps their buffers and processes.
const terms = new Map<string, Term>()
const tabs: TermTab[] = []
const listeners = new Set<() => void>()
let activeTab: string | null = null
let opened = 0
const changed = (): void => listeners.forEach((l) => l())
const MAX_PANES = 4

on<{ id: string; data: string }>('pty:data', ({ id, data }) => terms.get(id)?.term.write(data))
on<{ id: string; exitCode: number }>('pty:exit', ({ id, exitCode }) => {
  const t = terms.get(id)
  if (!t) return
  t.alive = false
  t.term.write(`\r\n\x1b[90m[process exited with code ${exitCode}]\x1b[0m\r\n`)
})

const css = (v: string): string => getComputedStyle(document.documentElement).getPropertyValue(v).trim()
const tabOf = (id: string | null): TermTab | undefined => tabs.find((t) => t.id === id)
const focused = (): Term | undefined => {
  const tab = tabOf(activeTab)
  return tab ? terms.get(tab.focus) : undefined
}

/** Opens a shell in a new tab, or as another pane of `split.tab`. */
async function createTerminal(split?: { tab: string; dir: 'row' | 'column' }): Promise<Term> {
  const s = getState()
  const id = uid()
  const el = document.createElement('div')
  el.className = 'term-host'
  const term = new Terminal({
    // Nerd Fonts and classic IDE/terminal monospace fonts first so powerline/p10k prompt glyphs render when installed; falls back to the editor font
    fontFamily: `'MesloLGS NF', 'MesloLGS Nerd Font', 'CaskaydiaMono Nerd Font', 'Hack Nerd Font', 'FiraCode Nerd Font', 'Cascadia Mono', 'SF Mono', Menlo, Consolas, ${s.settings?.editorFontFamily ?? 'monospace'}`,
    fontSize: s.settings?.terminalFontSize ?? 13,
    cursorBlink: true,
    scrollback: 10000,
    allowProposedApi: true,
    macOptionIsMeta: true,
    theme: { background: css('--panel'), foreground: css('--text'), cursor: css('--accent'), selectionBackground: css('--selected-strong') }
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, url) => void invoke('shell:openExternal', url)))
  opened++
  let tab = split ? tabOf(split.tab) : undefined
  if (tab) {
    tab.panes.push(id)
    tab.dir = split!.dir
    tab.focus = id
  } else {
    tab = { id: uid(), panes: [id], dir: 'row', focus: id }
    tabs.push(tab)
  }
  const t: Term = { id, title: `Local${opened > 1 ? ` (${opened})` : ''}`, term, fit, el, alive: true, tab: tab.id }
  terms.set(id, t)
  activeTab = tab.id
  el.addEventListener('focusin', () => {
    const tb = tabOf(t.tab)
    if (tb && tb.focus !== id) {
      tb.focus = id
      changed()
    }
  })
  term.onData((d) => void invoke('pty:write', id, d))
  term.onResize(({ cols, rows }) => void invoke('pty:resize', id, cols, rows))
  term.onTitleChange((title) => {
    t.title = title.split(/[/:]/).pop()?.trim() || t.title
    changed()
  })
  changed()
  try {
    await invoke('pty:create', id, { cwd: s.project?.root ?? '/', python: s.interpreter?.path, shell: s.settings?.terminalShell || undefined, cols: 100, rows: 30 })
  } catch (e) {
    term.write(`\x1b[31mFailed to start shell: ${errorText(e)}\x1b[0m\r\n`)
    notify('error', 'Terminal failed to start', errorText(e))
  }
  return t
}

function closeTerminal(id: string): void {
  const t = terms.get(id)
  if (!t) return
  void invoke('pty:kill', id)
  t.term.dispose()
  t.el.remove()
  terms.delete(id)
  const tab = tabOf(t.tab)
  if (tab) {
    tab.panes = tab.panes.filter((p) => p !== id)
    if (!tab.panes.length) tabs.splice(tabs.indexOf(tab), 1)
    else if (tab.focus === id) tab.focus = tab.panes[tab.panes.length - 1]
  }
  if (!tabOf(activeTab)) activeTab = tabs[tabs.length - 1]?.id ?? null
  changed()
}

const closeTab = (tab: TermTab): void => [...tab.panes].forEach(closeTerminal)

async function renameTab(tab: TermTab): Promise<void> {
  const { askText } = await import('../dialogs/Ask')
  const v = await askText('Rename Session', 'Name', tab.name ?? terms.get(tab.focus)?.title ?? '')
  if (v === null) return
  tab.name = v || undefined
  changed()
}

function split(dir: 'row' | 'column'): void {
  const tab = tabOf(activeTab)
  if (!tab) return void createTerminal()
  if (tab.panes.length >= MAX_PANES) return void notify('info', `A terminal tab holds at most ${MAX_PANES} panes`)
  void createTerminal({ tab: tab.id, dir })
}

window.addEventListener('pytechie:terminalRun', (e) => {
  const cmd = (e as CustomEvent).detail as string
  showTool('terminal')
  void (async () => {
    const f = focused()
    const t = (f?.alive ? f : undefined) ?? (await createTerminal())
    setTimeout(() => void invoke('pty:write', t.id, cmd + '\r'), 300)
  })()
})

function TermPane({ t, multi, isFocused }: { t: Term; multi: boolean; isFocused: boolean }): JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = host.current!
    if (t.el.parentElement !== h) h.replaceChildren(t.el)
    if (!t.el.querySelector('.xterm')) t.term.open(t.el)
    const fit = (): void => {
      try {
        t.fit.fit()
      } catch {
        /* not visible yet */
      }
    }
    const ro = new ResizeObserver(fit)
    ro.observe(h)
    setTimeout(fit, 30)
    return () => ro.disconnect()
  }, [t])
  return (
    <div className={`term-pane${multi && isFocused ? ' focused' : ''}`}>
      {multi && (
        <div className="term-pane-head">
          <SquareTerminal size={11} />
          <span className="ellipsis grow">{t.title}</span>
          <button className="icon-btn sm" title="Close pane" onClick={() => closeTerminal(t.id)}><X size={11} /></button>
        </div>
      )}
      <div ref={host} className="term-pane-body" />
    </div>
  )
}

export function TerminalView(): JSX.Element {
  const [, force] = useState(0)
  useEffect(() => {
    const l = (): void => force((n) => n + 1)
    listeners.add(l)
    if (terms.size === 0) void createTerminal()
    return () => {
      listeners.delete(l)
    }
  }, [])
  const tab = tabOf(activeTab)
  useEffect(() => {
    const t = setTimeout(() => focused()?.term.focus(), 40)
    return () => clearTimeout(t)
  }, [activeTab, tab?.panes.length])

  const tabMenu = (e: React.MouseEvent, tb: TermTab): void =>
    showMenu(e, [
      { label: 'Rename Session…', run: () => void renameTab(tb) },
      { label: 'Split Right', icon: <Columns2 size={14} />, run: () => ((activeTab = tb.id), split('row')) },
      { label: 'Split Down', icon: <Rows2 size={14} />, run: () => ((activeTab = tb.id), split('column')) },
      'sep',
      { label: 'Close Other Tabs', disabled: tabs.length < 2, run: () => tabs.filter((x) => x !== tb).forEach(closeTab) },
      { label: 'Close Tab', run: () => closeTab(tb) }
    ])

  return (
    <>
      <PanelHead>
        <div className="subtabs">
          {tabs.map((tb) => (
            <span
              key={tb.id}
              className={`subtab term-tab${tb.id === activeTab ? ' on' : ''}`}
              onClick={() => ((activeTab = tb.id), force((n) => n + 1))}
              onDoubleClick={() => void renameTab(tb)}
              onContextMenu={(e) => tabMenu(e, tb)}
            >
              <SquareTerminal size={12} />
              {tb.name ?? terms.get(tb.focus)?.title}
              {tb.panes.length > 1 && <span className="badge">{tb.panes.length}</span>}
              <X size={12} className="x" onClick={(e) => (e.stopPropagation(), closeTab(tb))} />
            </span>
          ))}
        </div>
        <button className="icon-btn sm" title="New terminal tab" onClick={() => void createTerminal()}><Plus size={14} /></button>
        <button className="icon-btn sm" title="Split Right" onClick={() => split('row')}><Columns2 size={13} /></button>
        <button className="icon-btn sm" title="Split Down" onClick={() => split('column')}><Rows2 size={13} /></button>
      </PanelHead>
      <div className="term-split grow" style={{ flexDirection: tab?.dir ?? 'row' }}>
        {tab?.panes.map((id) => {
          const t = terms.get(id)
          return t ? <TermPane key={id} t={t} multi={tab.panes.length > 1} isFocused={tab.focus === id} /> : null
        })}
      </div>
    </>
  )
}
