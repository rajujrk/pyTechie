import { Bot, Braces, Brush, Code2, Plus, RotateCcw, FolderOpen, FolderCog, Info, Keyboard, Package, Puzzle, Search, Terminal, Trash2, Wrench, X, CircleCheck, CircleAlert, Download } from 'lucide-react'
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { FileWatcher, PluginManifest, Settings } from '../../../../shared/types'
import { DEFAULT_LIVE_TEMPLATES, snippetPreview, type LiveTemplate, type TemplateContext } from '../../../../shared/liveTemplates'
import { invoke, uid } from '../../api'
import { allCommands, eventKeys, keysFor, prettyKeys } from '../../commands'
import { isLoaded, loadPlugin, pluginErrors, unloadPlugin } from '../../plugins/host'
import { closeDialog, errorText, getState, notify, openDialog, setState, updateProjectCfg, updateSettings, useStore } from '../../store'
import { allThemes } from '../../themes'
import { fuzzy } from '../common'
import { AboutContent } from './AboutDialog'

type Page = 'appearance' | 'editor' | 'templates' | 'tools' | 'project' | 'python' | 'ai' | 'plugins' | 'keymap' | 'terminal' | 'about'

const PAGES: Array<[Page, string, ComponentType<{ size?: number }>]> = [
  ['appearance', 'Appearance', Brush],
  ['editor', 'Editor', Code2],
  ['templates', 'Live Templates', Braces],
  ['tools', 'Code Quality & Tools', Wrench],
  ['project', 'Project', FolderCog],
  ['python', 'Python Interpreter', Package],
  ['ai', 'AI Assistant', Bot],
  ['plugins', 'Plugins', Puzzle],
  ['keymap', 'Keymap', Keyboard],
  ['terminal', 'Terminal', Terminal],
  ['about', 'About PyTechie', Info]
]

type McpStatus = { running: boolean; port: number; url: string; token: string }

/** The MCP server for AI agents (src/main/mcp.ts): off until turned on, 127.0.0.1 only, with a token. */
function McpField(): JSX.Element {
  const saved = useStore((x) => x.settings?.mcpServer)
  const [st, setSt] = useState<McpStatus | null>(null)
  const [port, setPort] = useState(saved?.port ? String(saved.port) : '')
  useEffect(() => {
    void invoke<McpStatus>('mcp:status').then(setSt)
  }, [])
  const configure = async (enabled: boolean): Promise<void> => {
    try {
      const r = await invoke<McpStatus>('mcp:configure', enabled, Number(port) || 0)
      setSt(r)
      // the main process saved it; this window's copy of the settings follows, so its next save keeps it
      setState((x) => ({ settings: x.settings ? { ...x.settings, mcpServer: { enabled, port: Number(port) || 0 } } : x.settings }))
    } catch (e) {
      notify('error', 'The MCP server did not start', errorText(e))
    }
  }
  const command = st?.running ? `claude mcp add --transport http pytechie ${st.url} --header "Authorization: Bearer ${st.token}"` : ''
  return (
    <Field label="MCP server" help="Lets AI agents (Claude Code and other MCP clients) work with PyTechie: the open project, files as edited, problems, search and run configurations. Only on this machine (127.0.0.1), and only with the token.">
      <div className="col" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 8 }}>
          <Check v={!!st?.running} on={(b) => void configure(b)} label="Run the MCP server" />
          <input className="input mono" title="MCP port" style={{ width: 90 }} placeholder="any port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} />
        </div>
        {st?.running && (
          <>
            <div className="mono faint mcp-url" style={{ fontSize: 12 }}>{st.url}</div>
            <div className="row" style={{ gap: 6 }}>
              <button className="btn small" onClick={() => void navigator.clipboard.writeText(command).then(() => notify('info', 'Command copied', 'Run it in a terminal to add PyTechie to Claude Code.'))}>Copy “claude mcp add” command</button>
              <button className="btn small" onClick={() => void invoke<McpStatus>('mcp:regenerateToken').then((r) => (setSt(r), notify('info', 'New token', 'Clients need the new token.')))}>New Token</button>
            </div>
          </>
        )}
      </div>
    </Field>
  )
}

/** Project settings kept in the .pml: the copyright header and File Watchers. */
function ProjectPage(): JSX.Element {
  const project = useStore((s) => s.project)
  const cfg = useStore((s) => s.cfg)
  if (!project) return <div className="faint">Open a project to change its settings.</div>
  const watchers = cfg.fileWatchers ?? []
  // a command or pattern the user writes here is theirs: it may run. Only a real edit counts (leaving a field also
  // fires for one that came from the project file); such a watcher otherwise waits for Allow
  const change = (id: string, patch: Partial<FileWatcher>): void => {
    const old = watchers.find((w) => w.id === id)
    if (!old || !(Object.keys(patch) as Array<keyof FileWatcher>).some((k) => patch[k] !== old[k])) return
    const w = { ...old, ...patch }
    void updateProjectCfg({ fileWatchers: watchers.map((x) => (x.id === id ? w : x)) })
    if ((patch.command !== undefined && patch.command !== old.command) || (patch.files !== undefined && patch.files !== old.files))
      void import('../../services/fileTools').then((m) => m.trustWatcher(project.root, w))
  }
  const copyright = cfg.copyright ?? { text: '', onNewFiles: true }
  return (
    <>
      <Field label="Copyright" help="A header for this project's Python files; $year and $project are filled in. Code → Update Copyright adds it to a file (or renews an older one); Update Copyright in Project does every file.">
        <div className="col" style={{ gap: 6 }}>
          <textarea className="input mono" title="Copyright text" rows={3} style={{ width: '100%', resize: 'vertical' }} placeholder="Copyright (c) $year $project. All rights reserved."
            defaultValue={copyright.text} onBlur={(e) => void updateProjectCfg({ copyright: { ...copyright, text: e.target.value } })} />
          <Check v={copyright.onNewFiles} on={(b) => void updateProjectCfg({ copyright: { ...copyright, onNewFiles: b } })} label="Add it to new Python files" />
        </div>
      </Field>
      <Field label="File Watchers" help="A command run in the project folder when a file matching the pattern is saved. $FilePath$, $FileDir$, $FileName$, $FileNameWithoutExtension$, $FileRelativePath$ and $ProjectRoot$ are filled in, quoted.">
        <div className="col" style={{ gap: 6 }}>
          {watchers.map((w) => (
            <div key={w.id} className="row watcher-row" style={{ gap: 6 }}>
              <input type="checkbox" title="Enabled" checked={w.enabled} onChange={(e) => change(w.id, { enabled: e.target.checked })} />
              <input className="input" title="Name" style={{ width: 110 }} defaultValue={w.name} onBlur={(e) => change(w.id, { name: e.target.value })} />
              <input className="input mono" title="Files" style={{ width: 90 }} placeholder="*.py" defaultValue={w.files} onBlur={(e) => change(w.id, { files: e.target.value })} />
              <input className="input mono" title="Command" style={{ flex: 1 }} placeholder="ruff format $FilePath$" defaultValue={w.command} onBlur={(e) => change(w.id, { command: e.target.value })} />
              <button className="icon-btn sm" title="Remove" onClick={() => void updateProjectCfg({ fileWatchers: watchers.filter((x) => x.id !== w.id) })}><Trash2 size={13} /></button>
            </div>
          ))}
          <div><button className="btn small" onClick={() => void updateProjectCfg({ fileWatchers: [...watchers, { id: uid(), name: 'Watcher', files: '*.py', command: '', enabled: true }] })}><Plus size={12} /> Add Watcher</button></div>
        </div>
      </Field>
    </>
  )
}

function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }): JSX.Element {
  return (
    <div className="field">
      <label>{label}</label>
      <div>{children}</div>
      {help && <div className="help">{help}</div>}
    </div>
  )
}

const Check = ({ v, on, label }: { v: boolean; on: (b: boolean) => void; label: string }): JSX.Element => (
  <label className="check"><input type="checkbox" checked={v} onChange={(e) => on(e.target.checked)} /> {label}</label>
)

function AiPage({ s, set }: { s: Settings; set: (p: Partial<Settings>) => void }): JSX.Element {
  const ai = s.ai
  const [key, setKey] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [test, setTest] = useState<{ ok: boolean; msg: string } | null>(null)
  const secretName = ai.provider === 'anthropic' ? 'anthropic' : 'openai'
  useEffect(() => {
    void invoke<boolean>('secret:has', secretName).then(setHasKey)
    setModels([])
    setTest(null)
  }, [secretName, ai.provider])
  const setAi = (p: Partial<Settings['ai']>): void => set({ ai: { ...ai, ...p } })
  const fetchModels = async (): Promise<void> => {
    try {
      const list = await invoke<string[]>('ai:models')
      setModels(list)
      setTest({ ok: true, msg: `Connected — ${list.length} models available` })
    } catch (e) {
      setTest({ ok: false, msg: errorText(e) })
    }
  }
  const defaults: Record<string, string> = { anthropic: 'claude-opus-5-5', openai: 'gpt-5', ollama: 'qwen3-coder', lmstudio: 'local-model' }
  return (
    <>
      <Field label="Provider" help="Claude via the Anthropic API, any OpenAI-compatible service, or a local model through Ollama / LM Studio.">
        <select className="input" value={ai.provider} onChange={(e) => setAi({ provider: e.target.value as Settings['ai']['provider'], model: defaults[e.target.value], baseUrl: '' })}>
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="openai">OpenAI-compatible</option>
          <option value="ollama">Ollama (local)</option>
          <option value="lmstudio">LM Studio (local)</option>
        </select>
      </Field>
      {(ai.provider === 'anthropic' || ai.provider === 'openai') && (
        <Field label="API key" help="Stored encrypted with the macOS Keychain (Electron safeStorage). Environment variables ANTHROPIC_API_KEY / OPENAI_API_KEY are used as a fallback.">
          <div className="row">
            <input className="input grow" type="password" placeholder={hasKey ? '•••••••• (saved)' : 'Paste your key'} value={key} onChange={(e) => setKey(e.target.value)} />
            <button className="btn" disabled={!key} onClick={async () => { await invoke('secret:set', secretName, key); setKey(''); setHasKey(true); notify('success', 'API key saved') }}>Save</button>
            {hasKey && <button className="btn danger" onClick={async () => { await invoke('secret:set', secretName, ''); setHasKey(false) }}>Remove</button>}
          </div>
        </Field>
      )}
      {ai.provider !== 'anthropic' && (
        <Field label="Base URL" help={ai.provider === 'ollama' ? 'Default http://localhost:11434/v1' : ai.provider === 'lmstudio' ? 'Default http://localhost:1234/v1' : 'Default https://api.openai.com/v1'}>
          <input className="input" style={{ width: '100%' }} value={ai.baseUrl} placeholder="(default)" onChange={(e) => setAi({ baseUrl: e.target.value })} />
        </Field>
      )}
      <Field label="Chat model">
        <div className="row">
          <input className="input grow" list="ai-models" value={ai.model} onChange={(e) => setAi({ model: e.target.value })} />
          <datalist id="ai-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
          <button className="btn" onClick={() => void fetchModels()}>Test & list models</button>
        </div>
      </Field>
      {test && <div className={`row ${test.ok ? 'ok' : 'err'}`} style={{ fontSize: 12.5, margin: '-2px 0 8px 222px' }}>{test.ok ? <CircleCheck size={13} /> : <CircleAlert size={13} />}{test.msg}</div>}
      {ai.provider === 'anthropic' && (
        <Field label="Effort" help="How much the model reasons before answering in chat. Higher is more thorough and slower; inline completion always uses low effort.">
          <div className="seg">
            {(['low', 'medium', 'high'] as const).map((e) => <button key={e} className={ai.effort === e ? 'on' : ''} onClick={() => setAi({ effort: e })}>{e}</button>)}
          </div>
        </Field>
      )}
      <Field label="Inline completion" help="Ghost-text suggestions while you type (Tab to accept). Sends the code around the caret to the provider.">
        <Check v={ai.inlineCompletion} on={(b) => setAi({ inlineCompletion: b })} label="Enable AI inline code completion" />
      </Field>
      <Field label="Completion model" help="Optional faster model for inline completion and commit messages; empty uses the chat model.">
        <input className="input" style={{ width: '100%' }} value={ai.completionModel} placeholder={`(same as chat: ${ai.model})`} onChange={(e) => setAi({ completionModel: e.target.value })} />
      </Field>
    </>
  )
}

function PluginsPage(): JSX.Element {
  const [list, setList] = useState<PluginManifest[]>([])
  const [, force] = useState(0)
  const reload = (): void => void invoke<PluginManifest[]>('plugins:list').then(setList)
  useEffect(reload, [])
  const toggle = async (p: PluginManifest, enabled: boolean): Promise<void> => {
    // through the shared settings copy: writing only in the main process left this copy stale,
    // and the next settings change (e.g. theme) saved the old plugin list back
    const disabled = getState().settings!.disabledPlugins
    await updateSettings({ disabledPlugins: enabled ? disabled.filter((id) => id !== p.id) : [...new Set([...disabled, p.id])] })
    if (enabled) loadPlugin({ ...p, enabled })
    else unloadPlugin(p.id)
    reload()
    force((n) => n + 1)
  }
  return (
    <>
      <div className="row" style={{ margin: '6px 0 14px' }}>
        <button className="btn" onClick={async () => {
          const dir = await invoke<string | null>('dialog:openFolder', 'Choose a plugin folder (contains plugin.json)')
          if (!dir) return
          try {
            const id = await invoke<string>('plugins:install', dir)
            notify('success', `Installed plugin ${id}`)
            const fresh = await invoke<PluginManifest[]>('plugins:list')
            const m = fresh.find((x) => x.id === id)
            if (m?.enabled) loadPlugin(m)
            setList(fresh)
          } catch (e) {
            notify('error', 'Plugin install failed', errorText(e))
          }
        }}><Download size={13} /> Install from Disk…</button>
        <button className="btn" onClick={() => void invoke('plugins:openFolder')}><FolderOpen size={13} /> Open Plugins Folder</button>
        <span className="faint" style={{ fontSize: 12 }}>See docs/PLUGINS.md for the plugin API.</span>
      </div>
      {list.map((p) => (
        <div key={p.id} className="card row" style={{ marginBottom: 8, alignItems: 'flex-start' }}>
          <Puzzle size={18} style={{ color: 'var(--accent-2)', marginTop: 2 }} />
          <div className="grow">
            <div className="row">
              <b>{p.name}</b>
              <span className="faint" style={{ fontSize: 12 }}>v{p.version}</span>
              {p.bundled && <span className="badge">bundled</span>}
              {p.enabled && isLoaded(p.id) && !pluginErrors.has(p.id) && <span className="badge ok">active</span>}
              {pluginErrors.has(p.id) && <span className="badge danger" title={pluginErrors.get(p.id)}>error</span>}
            </div>
            <div className="dim" style={{ fontSize: 12.5 }}>{p.description}</div>
            {p.author && <div className="faint" style={{ fontSize: 11.5 }}>by {p.author}</div>}
          </div>
          <label className="check"><input type="checkbox" checked={p.enabled} onChange={(e) => void toggle(p, e.target.checked)} /> Enabled</label>
          {!p.bundled && <button className="icon-btn sm" title="Uninstall" onClick={async () => { unloadPlugin(p.id); await invoke('plugins:uninstall', p.id).catch((e) => notify('error', 'Uninstall failed', errorText(e))); reload() }}><Trash2 size={13} /></button>}
        </div>
      ))}
    </>
  )
}

const CONTEXTS: Array<[TemplateContext, string]> = [['any', 'Anywhere in Python'], ['top', 'Module level'], ['class', 'Class body'], ['function', 'Function body']]
// the template text is edited with 4-space indents and stored with tabs (one tab = one indent level)
const toEditor = (body: string): string => body.replace(/^\t+/gm, (tabs) => '    '.repeat(tabs.length))
const fromEditor = (text: string): string => text.replace(/^( {4})+/gm, (sp) => '\t'.repeat(sp.length / 4))

function LiveTemplatesPage({ s }: { s: Settings }): JSX.Element {
  const list = s.liveTemplates ?? DEFAULT_LIVE_TEMPLATES
  const [sel, setSel] = useState(0)
  const cur: LiveTemplate | undefined = list[Math.min(sel, list.length - 1)]
  const save = (next: LiveTemplate[]): void => void updateSettings({ liveTemplates: next })
  const patch = (p: Partial<LiveTemplate>): void => save(list.map((t) => (t === cur ? { ...t, ...p } : t)))
  const add = (): void => {
    save([...list, { abbr: 'new', description: 'New template', body: '$0', context: 'any' }])
    setSel(list.length)
  }
  const clash = cur && list.some((t) => t !== cur && t.abbr === cur.abbr && t.context === cur.context)
  return (
    <div className="lt-page">
      <div className="lt-list">
        <div className="row" style={{ gap: 2, padding: '2px 0 6px' }}>
          <button className="icon-btn sm" title="Add Template" onClick={add}><Plus size={13} /></button>
          <button className="icon-btn sm" title="Remove Template" disabled={!cur} onClick={() => save(list.filter((t) => t !== cur))}><Trash2 size={12} /></button>
          <span className="spacer" />
          <button className="icon-btn sm" title="Restore Default Templates" onClick={() => void updateSettings({ liveTemplates: undefined })}><RotateCcw size={12} /></button>
        </div>
        {list.map((t, i) => (
          <div key={i} className={`list-row lt-row${t === cur ? ' sel' : ''}`} onClick={() => setSel(i)}>
            <input type="checkbox" title={`Enable ${t.abbr}`} checked={t.enabled !== false} onClick={(e) => e.stopPropagation()} onChange={(e) => save(list.map((x) => (x === t ? { ...x, enabled: e.target.checked } : x)))} />
            <span className="lt-abbr">{t.abbr}</span>
            <span className="faint ellipsis grow">{t.description}</span>
          </div>
        ))}
      </div>
      {cur && (
        <div className="col lt-edit">
          <Field label="Abbreviation" help={clash ? 'Another template in the same context uses this abbreviation.' : 'Type it and press Tab in a Python file, or pick it with Insert Live Template (⌘J).'}>
            <input className="input" title="Abbreviation" value={cur.abbr} onChange={(e) => patch({ abbr: e.target.value.replace(/\W/g, '') })} />
          </Field>
          <Field label="Description">
            <input className="input" title="Description" value={cur.description} onChange={(e) => patch({ description: e.target.value })} />
          </Field>
          <Field label="Applicable in">
            <select className="input" title="Template context" value={cur.context} onChange={(e) => patch({ context: e.target.value as TemplateContext })}>
              {CONTEXTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Template text" help="${1:name} is a field (the same number repeats the same text), $0 is where the caret ends, and each 4-space indent is one indent level of the file.">
            <textarea className="input lt-body" title="Template text" rows={8} spellCheck={false} value={toEditor(cur.body)} onChange={(e) => patch({ body: fromEditor(e.target.value) })} />
          </Field>
          <Field label="Preview">
            <pre className="lt-preview">{snippetPreview(cur.body)}</pre>
          </Field>
        </div>
      )}
    </div>
  )
}

function KeymapPage({ s }: { s: Settings }): JSX.Element {
  const [q, setQ] = useState('')
  const [recording, setRecording] = useState<string | null>(null)
  const cmds = useMemo(() => allCommands().filter((c) => !q || fuzzy(q, `${c.category} ${c.title} ${prettyKeys(keysFor(c))}`)).sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.title.localeCompare(b.title)), [q, s.keymapOverrides])
  useEffect(() => {
    if (!recording) return
    const h = (e: KeyboardEvent): void => {
      if (['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      const combo = e.key === 'Escape' ? null : e.key === 'Backspace' ? '' : eventKeys(e)
      if (combo !== null) void updateSettings({ keymapOverrides: { ...s.keymapOverrides, [recording]: combo } })
      setRecording(null)
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [recording, s.keymapOverrides])
  return (
    <>
      <div className="row input" style={{ margin: '6px 0 10px', gap: 6 }}>
        <Search size={13} className="faint" />
        <input style={{ flex: 1, border: 'none', background: 'transparent', outline: 'none' }} placeholder="Search actions or shortcuts" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>Click a shortcut to record a new one (Backspace clears, Esc cancels).</div>
      {cmds.map((c) => (
        <div key={c.id} className="list-row" style={{ padding: '4px 6px' }}>
          <span className="faint" style={{ width: 90, fontSize: 12 }}>{c.category}</span>
          <span className="grow">{c.title}</span>
          {s.keymapOverrides[c.id] !== undefined && <button className="icon-btn sm" title="Reset to default" onClick={() => { const o = { ...s.keymapOverrides }; delete o[c.id]; void updateSettings({ keymapOverrides: o }) }}><X size={12} /></button>}
          <span className="kbd" style={{ cursor: 'pointer', minWidth: 60, textAlign: 'center', borderColor: recording === c.id ? 'var(--accent)' : undefined }} onClick={() => setRecording(c.id)}>
            {recording === c.id ? 'Press keys…' : prettyKeys(keysFor(c)) || '—'}
          </span>
        </div>
      ))}
    </>
  )
}

export function SettingsDialog({ page: initial }: { page?: Page }): JSX.Element {
  const [page, setPage] = useState<Page>(initial ?? 'appearance')
  const s = useStore((st) => st.settings)!
  const toolsReady = useStore((st) => st.toolsReady)
  const interpreter = useStore((st) => st.interpreter)
  const project = useStore((st) => st.project)
  const [info, setInfo] = useState<Record<string, string>>({})
  useEffect(() => void invoke<Record<string, string>>('app:info').then(setInfo), [])
  const set = (p: Partial<Settings>): void => void updateSettings(p)
  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeDialog()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])
  return (
    <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && closeDialog()}>
      <div className="dialog settings">
        <div className="settings-nav">
          <div style={{ fontWeight: 700, padding: '4px 10px 12px' }}>Settings</div>
          {PAGES.map(([id, label, Icon]) => (
            <div key={id} className={`list-row${page === id ? ' sel' : ''}`} style={{ borderRadius: 7 }} onClick={() => setPage(id)}>
              <Icon size={15} /> {label}
            </div>
          ))}
        </div>
        <div className="settings-main">
          <div className="dialog-head">
            {PAGES.find((p) => p[0] === page)![1]}
            <span className="spacer" />
            <button className="icon-btn sm" onClick={closeDialog}><X size={14} /></button>
          </div>
          <div className="settings-page">
            {page === 'appearance' && (
              <>
                <Field label="Theme">
                  <select className="input" value={s.theme} onChange={(e) => set({ theme: e.target.value })}>
                    {allThemes().map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </Field>
                <Field label="UI font size"><input className="input" type="number" min={11} max={18} value={s.uiFontSize} onChange={(e) => set({ uiFontSize: Number(e.target.value) })} style={{ width: 90 }} /></Field>
                <Field label="Zoom" help="⌘= / ⌘- / ⌘⌥0">
                  <div className="row">
                    <button className="btn small" onClick={() => setState((st) => ({ zoom: st.zoom - 1 }))}>−</button>
                    <button className="btn small" onClick={() => setState({ zoom: 0 })}>Reset</button>
                    <button className="btn small" onClick={() => setState((st) => ({ zoom: st.zoom + 1 }))}>+</button>
                  </div>
                </Field>
              </>
            )}
            {page === 'editor' && (
              <>
                <Field label="Font family"><input className="input" style={{ width: '100%' }} value={s.editorFontFamily} onChange={(e) => set({ editorFontFamily: e.target.value })} /></Field>
                <Field label="Font size"><input className="input" type="number" min={8} max={32} value={s.editorFontSize} onChange={(e) => set({ editorFontSize: Number(e.target.value) })} style={{ width: 90 }} /></Field>
                <Field label="Line height"><input className="input" type="number" step={0.1} min={1} max={2.4} value={s.editorLineHeight} onChange={(e) => set({ editorLineHeight: Number(e.target.value) })} style={{ width: 90 }} /></Field>
                <Field label="Tab size"><input className="input" type="number" min={1} max={8} value={s.tabSize} onChange={(e) => set({ tabSize: Number(e.target.value) })} style={{ width: 90 }} /></Field>
                <Field label="Display">
                  <div className="col">
                    <Check v={s.minimap} on={(b) => set({ minimap: b })} label="Show minimap" />
                    <Check v={s.wordWrap} on={(b) => set({ wordWrap: b })} label="Soft-wrap lines" />
                    <Check v={s.renderWhitespace} on={(b) => set({ renderWhitespace: b })} label="Show whitespace" />
                    <Check v={s.stickyScroll} on={(b) => set({ stickyScroll: b })} label="Sticky scroll (pin enclosing scopes)" />
                  </div>
                </Field>
                <Field label="Saving" help="Auto saves after changes keep the text as typed; formatting on save, EditorConfig fixes and File Watchers run on ⌘S and when the window loses focus.">
                  <div className="col" style={{ gap: 6 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <Check v={s.autoSaveOnChange} on={(b) => set({ autoSaveOnChange: b })} label="Save files automatically after changes, once typing stops for" />
                      <input className="input" type="number" min={0.3} max={60} step={0.5} title="Seconds" style={{ width: 64 }} value={s.autoSaveDelay} disabled={!s.autoSaveOnChange} onChange={(e) => set({ autoSaveDelay: Math.min(60, Math.max(0.3, Number(e.target.value) || 1)) })} />
                      <span className="faint">seconds</span>
                    </div>
                    <Check v={s.autoSave} on={(b) => set({ autoSave: b })} label="Save files automatically when the window loses focus" />
                  </div>
                </Field>
              </>
            )}
            {page === 'tools' && (
              <>
                <Field label="On save">
                  <div className="col">
                    <Check v={s.formatOnSave} on={(b) => set({ formatOnSave: b })} label="Reformat Python with Ruff" />
                    <Check v={s.optimizeImportsOnSave} on={(b) => set({ optimizeImportsOnSave: b })} label="Optimize imports (Ruff isort rules)" />
                  </div>
                </Field>
                <Field label="Type checker" help="Checks types when a Python file is saved and with Inspect Code. Installed into PyTechie's tools environment on first use; it analyses your code against the project interpreter.">
                  <select className="input" title="Type checker" value={s.typeChecker ?? 'off'} onChange={(e) => set({ typeChecker: e.target.value as typeof s.typeChecker })}>
                    <option value="off">Off</option>
                    <option value="mypy">mypy</option>
                    <option value="pyright">basedpyright (Pyright)</option>
                    <option value="ty">ty</option>
                  </select>
                </Field>
                <Field label="Docstring format" help="The stub that the Alt+Enter action “Insert documentation string stub” writes for a function.">
                  <select className="input" title="Docstring format" value={s.docstringFormat ?? 'rest'} onChange={(e) => set({ docstringFormat: e.target.value as typeof s.docstringFormat })}>
                    <option value="rest">reStructuredText</option>
                    <option value="google">Google</option>
                    <option value="numpy">NumPy</option>
                    <option value="plain">Plain (summary only)</option>
                  </select>
                </Field>
                <Field label="Spelling" help="Typos in comments, strings, names where they are defined, and Markdown / text files, checked with the macOS spell checker. Alt+Enter on a typo: a correction, Rename, or save the word to the project or user dictionary.">
                  <div className="col" style={{ gap: 6 }}>
                    <Check v={s.spellcheck !== false} on={(b) => set({ spellcheck: b })} label="Check spelling" />
                    <textarea className="input mono" title="User dictionary" rows={3} style={{ width: '100%', resize: 'vertical' }} placeholder="User dictionary: one word per line"
                      defaultValue={(s.userDictionary ?? []).join('\n')} onBlur={(e) => set({ userDictionary: e.target.value.split('\n').map((w) => w.trim().toLowerCase()).filter(Boolean) })} />
                  </div>
                </Field>
                <Field label="Ruff rules" help="Rule selection passed to Ruff (e.g. E,F,W,I,B,UP). Leave empty to use your pyproject.toml / ruff.toml or Ruff's defaults.">
                  <input className="input" style={{ width: '100%' }} value={s.ruffSelect} placeholder="(project configuration)" onChange={(e) => set({ ruffSelect: e.target.value })} />
                </Field>
                <Field label="PyTechie tools" help={`Private environment: ${info.toolsDir ?? ''}`}>
                  <div className="row">
                    {toolsReady ? <span className="badge ok">jedi · ruff · debugpy ready</span> : <span className="badge warn">installing…</span>}
                    <button className="btn small" onClick={() => void import('../../commands').then((m) => m.executeCommand('tools.reinstall'))}>Reinstall</button>
                  </div>
                </Field>
              </>
            )}
            {page === 'python' && (
              <>
                {project ? (
                  <>
                    <Field label="Project interpreter">
                      <div className="row">
                        <span className={interpreter ? '' : 'warn'}>{interpreter ? `${interpreter.label} — ${interpreter.path}` : 'Not configured'}</span>
                      </div>
                    </Field>
                    <div className="row" style={{ marginLeft: 222 }}>
                      <button className="btn" onClick={() => openDialog('interpreter')}>Change…</button>
                      <button className="btn" onClick={() => openDialog('createEnv')}>Create environment…</button>
                    </div>
                  </>
                ) : (
                  <div className="faint">Open a project to configure its interpreter.</div>
                )}
              </>
            )}
            {page === 'ai' && (
              <>
                <AiPage s={s} set={set} />
                <McpField />
              </>
            )}
            {page === 'plugins' && <PluginsPage />}
            {page === 'keymap' && <KeymapPage s={s} />}
            {page === 'templates' && <LiveTemplatesPage s={s} />}
            {page === 'project' && <ProjectPage />}
            {page === 'terminal' && (
              <>
                <Field label="Shell path" help="Empty uses your login shell ($SHELL).">
                  <input className="input" style={{ width: '100%' }} value={s.terminalShell} placeholder={info.shell ?? '/bin/zsh'} onChange={(e) => set({ terminalShell: e.target.value })} />
                </Field>
                <Field label="Font size"><input className="input" type="number" min={9} max={28} value={s.terminalFontSize} onChange={(e) => set({ terminalFontSize: Number(e.target.value) })} style={{ width: 90 }} /></Field>
                <div className="faint" style={{ fontSize: 12, marginLeft: 222 }}>The project interpreter's virtual environment is activated automatically in new terminal tabs.</div>
              </>
            )}
            {page === 'about' && <AboutContent />}
          </div>
        </div>
      </div>
    </div>
  )
}
