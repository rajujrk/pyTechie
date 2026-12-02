import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, safeStorage } from 'electron'
import type { ProjectConfig, RecentProject, Settings } from '../shared/types'
import { readPml, writePml } from './projectFile'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'pytechie-dark',
  uiFontSize: 13,
  editorFontFamily: "'SF Mono', Menlo, Monaco, 'Cascadia Code', monospace",
  editorFontSize: 13,
  editorLineHeight: 1.6,
  tabSize: 4,
  wordWrap: false,
  minimap: true,
  formatOnSave: false,
  optimizeImportsOnSave: false,
  autoSave: true,
  autoSaveOnChange: true,
  autoSaveDelay: 1,
  renderWhitespace: false,
  stickyScroll: true,
  ruffSelect: '',
  typeChecker: 'off',
  docstringFormat: 'rest',
  spellcheck: true,
  userDictionary: [],
  terminalShell: '',
  terminalFontSize: 13,
  ai: { provider: 'anthropic', model: 'claude-opus-5-5', completionModel: '', baseUrl: '', inlineCompletion: false, effort: 'medium' },
  disabledPlugins: [],
  keymapOverrides: {}
}

export const userDir = (): string => {
  const d = app.getPath('userData')
  mkdirSync(d, { recursive: true })
  return d
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

function writeJson(file: string, data: unknown): void {
  writeFileSync(file, JSON.stringify(data, null, 2))
}

export function loadSettings(): Settings {
  const s = readJson<Partial<Settings>>(join(userDir(), 'settings.json'), {})
  return { ...DEFAULT_SETTINGS, ...s, ai: { ...DEFAULT_SETTINGS.ai, ...(s.ai ?? {}) } }
}

export function saveSettings(s: Settings): Settings {
  writeJson(join(userDir(), 'settings.json'), s)
  return s
}

export function recentProjects(): RecentProject[] {
  return readJson<RecentProject[]>(join(userDir(), 'recent.json'), []).filter((p) => existsSync(p.path))
}

export function addRecent(path: string): void {
  const list = recentProjects().filter((p) => p.path !== path)
  list.unshift({ path, name: basename(path), openedAt: new Date().toISOString() })
  writeJson(join(userDir(), 'recent.json'), list.slice(0, 30))
}

export function removeRecent(path: string): void {
  writeJson(join(userDir(), 'recent.json'), recentProjects().filter((p) => p.path !== path))
}

// --- secrets (API keys) encrypted with the OS keychain via safeStorage -----------------
const secretsFile = (): string => join(userDir(), 'secrets.json')

export function setSecret(key: string, value: string): void {
  const all = readJson<Record<string, string>>(secretsFile(), {})
  if (!value) delete all[key]
  // Linux without GNOME Keyring or KWallet falls back to 'basic_text', a hard-coded key: no better than plain text
  else if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    throw new Error('No system keyring (GNOME Keyring or KWallet) is running; refusing to store the key without real encryption')
  else if (safeStorage.isEncryptionAvailable()) all[key] = 'enc:' + safeStorage.encryptString(value).toString('base64')
  else throw new Error('OS encryption (Keychain) is unavailable; refusing to store the key in plain text')
  writeJson(secretsFile(), all)
}

export function getSecret(key: string): string {
  const v = readJson<Record<string, string>>(secretsFile(), {})[key]
  if (!v) return ''
  try {
    return safeStorage.decryptString(Buffer.from(v.replace(/^enc:/, ''), 'base64'))
  } catch {
    return ''
  }
}

export const hasSecret = (key: string): boolean => !!getSecret(key)

// --- per-project config: <name>.pml (YAML, shared) + .pytechie/workspace.json (open tabs, per user) ----
const workspaceFile = (root: string): string => join(root, '.pytechie', 'workspace.json')

type Workspace = Pick<ProjectConfig, 'openTabs' | 'changelists' | 'activeChangelist' | 'contexts' | 'tasks' | 'activeTask'>
function saveWorkspace(root: string, ws: Workspace): void {
  const dir = join(root, '.pytechie')
  mkdirSync(dir, { recursive: true })
  const gi = join(dir, '.gitignore')
  if (!existsSync(gi)) writeFileSync(gi, '# PyTechie workspace state\nworkspace.json\n')
  writeJson(workspaceFile(root), ws)
}

export function loadProject(root: string): ProjectConfig {
  let { doc, exists, error } = readPml(root)
  const legacy = join(root, '.pytechie', 'project.json')
  if (!exists) {
    // first open: create the project file, moving settings from the older .pytechie/*.json files
    const { openTabs, ...old } = readJson<Partial<ProjectConfig>>(legacy, {})
    const legacyDs = join(root, '.pytechie', 'dataSources.json')
    const dataSources = readJson<{ sources?: unknown[] }>(legacyDs, {}).sources
    doc = { ...old, ...(dataSources?.length ? { dataSources } : {}) }
    try {
      writePml(root, doc)
      if (openTabs) saveWorkspace(root, { openTabs })
      rmSync(legacy, { force: true })
      rmSync(legacyDs, { force: true })
    } catch {
      /* read-only folder: run with the settings in memory */
    }
  }
  const { pytechie: _v, name: _n, dataSources: _d, ...cfg } = doc
  const ws = readJson<Workspace>(workspaceFile(root), {})
  return { runConfigs: [], breakpoints: {}, bookmarks: [], ...(cfg as Partial<ProjectConfig>), ...ws, ...(error ? { fileError: error } : {}) }
}

export function saveProject(root: string, cfg: ProjectConfig): ProjectConfig {
  // per-user state stays out of the shared project file
  const { openTabs, changelists, activeChangelist, contexts, tasks, activeTask, fileError: _e, ...rest } = cfg
  saveWorkspace(root, { openTabs, changelists, activeChangelist, contexts, tasks, activeTask })
  // the config replaces every setting key (a cleared setting must disappear); data sources stay
  const { dataSources } = readPml(root).doc
  writePml(root, { ...rest, ...(dataSources ? { dataSources } : {}) })
  return cfg
}
