export type ThemeId = 'pytechie-dark' | 'pytechie-light' | 'midnight' | string

export interface AiSettings {
  provider: 'anthropic' | 'openai' | 'ollama' | 'lmstudio'
  model: string
  completionModel: string // '' = same as model
  baseUrl: string
  inlineCompletion: boolean
  effort: 'low' | 'medium' | 'high'
}

export interface Settings {
  theme: ThemeId
  uiFontSize: number
  editorFontFamily: string
  editorFontSize: number
  editorLineHeight: number
  tabSize: number
  wordWrap: boolean
  minimap: boolean
  formatOnSave: boolean
  optimizeImportsOnSave: boolean
  autoSave: boolean
  renderWhitespace: boolean
  stickyScroll: boolean
  ruffSelect: string
  terminalShell: string
  terminalFontSize: number
  ai: AiSettings
  disabledPlugins: string[]
  keymapOverrides: Record<string, string>
}

export interface RecentProject {
  path: string
  name: string
  openedAt: string
}

export type RunConfigType = 'script' | 'module' | 'pytest' | 'shell'

/** A line breakpoint: condition, logpoint message (does not suspend), hit count, enabled flag. */
export interface LineBreakpoint {
  line: number
  condition?: string
  logMessage?: string
  hitCondition?: string
  enabled?: boolean
  /** dependent breakpoint: stays inactive until this breakpoint is hit in the debug session */
  dependsOn?: { path: string; line: number }
}

/** Runs before a configuration starts; a failing task cancels the launch. */
export type BeforeLaunchTask = { kind: 'shell'; command: string } | { kind: 'config'; id: string }

export interface RunConfig {
  id: string
  name: string
  type: RunConfigType
  target: string // script path, module name, test target or shell command
  args: string
  env: Record<string, string>
  cwd: string
  interpreter?: string
  beforeLaunch?: BeforeLaunchTask[]
}

export interface Bookmark {
  path: string
  line: number
  /** 0-9 or A-Z; ⌃digit jumps to digit mnemonics */
  mnemonic?: string
  description?: string
  /** bookmark list name (default list when absent) */
  group?: string
}

/** Where pip looks for packages (pip --index-url / --extra-index-url); empty means PyPI. */
export interface PackageIndex {
  url?: string
  extraUrls?: string[]
}

export interface ProjectConfig {
  interpreter?: string
  /** package index used by Python Packages for this project */
  packageIndex?: PackageIndex
  runConfigs: RunConfig[]
  activeRunConfig?: string
  breakpoints: Record<string, LineBreakpoint[]>
  bookmarks: Bookmark[]
  openTabs?: string[]
  /** project-relative folders: added to PYTHONPATH (sources), marked as tests, or skipped by search (excluded) */
  sourceRoots?: string[]
  testRoots?: string[]
  excluded?: string[]
  /** set on load when the .pml file is not valid YAML (never saved) */
  fileError?: string
  /** per-user (kept in .pytechie/workspace.json): named groups of changed files (project-relative) */
  changelists?: Array<{ name: string; files: string[] }>
  activeChangelist?: string
}

export interface Interpreter {
  path: string
  version: string
  kind: 'venv' | 'conda' | 'system' | 'pyenv' | 'uv' | 'homebrew'
  prefix: string
  label: string
}

export interface FileEntry {
  name: string
  path: string
  isDir: boolean
}

export interface GitFile {
  path: string
  index: string
  worktree: string
}

export interface GitStatus {
  isRepo: boolean
  branch: string
  upstream?: string
  ahead: number
  behind: number
  files: GitFile[]
}

export interface TestCaseResult {
  id: string
  classname: string
  name: string
  file?: string
  line?: number
  time: number
  status: 'passed' | 'failed' | 'error' | 'skipped'
  message?: string
  details?: string
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  main: string
  bundled: boolean
  enabled: boolean
  dir: string
  source?: string
}

export interface Diagnostic {
  line: number
  column: number
  endLine: number
  endColumn: number
  message: string
  code?: string
  severity: 'error' | 'warning' | 'info'
  source: string
  fixable?: boolean
  url?: string
}
