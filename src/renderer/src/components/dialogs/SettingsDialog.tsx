import { Bot, Brush, Code2, FolderOpen, Info, Keyboard, Package, Puzzle, Search, Terminal, Trash2, Wrench, X, CircleCheck, CircleAlert, Download } from 'lucide-react'
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { PluginManifest, Settings } from '../../../../shared/types'
import { invoke } from '../../api'
import { allCommands, eventKeys, keysFor, prettyKeys } from '../../commands'
import { isLoaded, loadPlugin, pluginErrors, unloadPlugin } from '../../plugins/host'
import { closeDialog, errorText, getState, notify, openDialog, setState, updateSettings, useStore } from '../../store'
import { allThemes } from '../../themes'
import { fuzzy } from '../common'

type Page = 'appearance' | 'editor' | 'tools' | 'python' | 'ai' | 'plugins' | 'keymap' | 'terminal' | 'about'

const PAGES: Array<[Page, string, ComponentType<{ size?: number }>]> = [
  ['appearance', 'Appearance', Brush],
  ['editor', 'Editor', Code2],
  ['tools', 'Code Quality & Tools', Wrench],
  ['python', 'Python Interpreter', Package],
  ['ai', 'AI Assistant', Bot],
  ['plugins', 'Plugins', Puzzle],
  ['keymap', 'Keymap', Keyboard],
  ['terminal', 'Terminal', Terminal],
  ['about', 'About PyTechie', Info]
]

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
                <Field label="Saving"><Check v={s.autoSave} on={(b) => set({ autoSave: b })} label="Save files automatically when the window loses focus" /></Field>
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
            {page === 'ai' && <AiPage s={s} set={set} />}
            {page === 'plugins' && <PluginsPage />}
            {page === 'keymap' && <KeymapPage s={s} />}
            {page === 'terminal' && (
              <>
                <Field label="Shell path" help="Empty uses your login shell ($SHELL).">
                  <input className="input" style={{ width: '100%' }} value={s.terminalShell} placeholder={info.shell ?? '/bin/zsh'} onChange={(e) => set({ terminalShell: e.target.value })} />
                </Field>
                <Field label="Font size"><input className="input" type="number" min={9} max={28} value={s.terminalFontSize} onChange={(e) => set({ terminalFontSize: Number(e.target.value) })} style={{ width: 90 }} /></Field>
                <div className="faint" style={{ fontSize: 12, marginLeft: 222 }}>The project interpreter's virtual environment is activated automatically in new terminal tabs.</div>
              </>
            )}
            {page === 'about' && (
              <div className="col" style={{ alignItems: 'flex-start', gap: 14, paddingTop: 10 }}>
                <div className="row" style={{ gap: 14 }}>
                  <div className="logo-mark">Pt</div>
                  <div>
                    <div style={{ fontSize: 20, fontWeight: 700 }}>PyTechie {info.version}</div>
                    <div className="dim">A modern Python & AI/ML IDE</div>
                  </div>
                </div>
                <div className="kbd-list selectable" style={{ fontSize: 12.5 }}>
                  <span className="faint">Electron</span><span>{info.electron}</span>
                  <span className="faint">Chromium</span><span>{info.chrome}</span>
                  <span className="faint">Node.js</span><span>{info.node}</span>
                  <span className="faint">Platform</span><span>{info.platform}</span>
                  <span className="faint">Settings</span><span>{info.userData}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
