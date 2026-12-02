import type { LiveTemplate } from './liveTemplates'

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
  /** save a changed file this many seconds after typing stops (the text as typed: no formatting or trimming) */
  autoSaveOnChange: boolean
  autoSaveDelay: number
  renderWhitespace: boolean
  stickyScroll: boolean
  ruffSelect: string
  /** type checker run on save and by Inspect Code (installed into the tools environment on first use) */
  typeChecker: 'off' | 'mypy' | 'pyright' | 'ty'
  /** stub written by "Insert documentation string stub" */
  docstringFormat: 'rest' | 'google' | 'numpy' | 'plain'
  /** the Spelling inspection (typos in comments, strings, names and text files) */
  spellcheck: boolean
  /** words accepted in every project (lower case) */
  userDictionary: string[]
  /** File Watchers allowed to run: SHA-256 of project root, file pattern and command (a project file alone cannot) */
  trustedWatchers?: string[]
  /** the MCP server for AI agents (127.0.0.1 only, token required); off when absent */
  mcpServer?: { enabled: boolean; port: number }
  /** Python live templates; absent until edited (then the defaults apply) */
  liveTemplates?: LiveTemplate[]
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
  /** `.env` files (project-relative, `;`-separated) loaded under the configuration's own variables */
  envFile?: string
}

/** A Django project as read from its sources (python/pytechie_django.py `info`). */
export interface DjangoInfo {
  django: true
  manage: string
  base: string
  settings: string | null
  settingsModule: string | null
  urlconf: string | null
  apps: Array<{
    name: string
    label: string
    path: string
    models: Array<{ name: string; line: number; fields: string[] }>
    views: Array<{ name: string; line: number; kind: 'class' | 'function' }>
    admin: Array<{ name: string; line: number }>
    files: Partial<Record<'models' | 'views' | 'admin' | 'urls' | 'tests', string>>
    commands: string[]
  }>
  urls: Array<{ route: string; view: string; name: string | null; path: string; line: number }>
  templates: Array<{ name: string; path: string }>
}

/** A context: what was open and marked while working on something (Tasks & Contexts). */
export interface WorkContext {
  name: string
  tabs: string[]
  active?: string
  breakpoints: Record<string, LineBreakpoint[]>
  bookmarks: Bookmark[]
  savedAt: string
}

/** A task: a named piece of work with its own context and, optionally, its own branch. */
export interface WorkTask {
  id: string
  name: string
  branch?: string
  context?: WorkContext
  createdAt: string
}

/** A File Watcher: when a file matching `files` (an EditorConfig-style glob) is saved, `command` runs in the
 *  project folder with $FilePath$ and the like filled in. */
export interface FileWatcher {
  id: string
  name: string
  files: string
  command: string
  enabled: boolean
}

/** A Remote Host (SFTP) the project deploys to; the project root maps to `root` on the server. */
export interface DeployServer {
  id: string
  name: string
  host: string
  port: number
  user: string
  /** password (kept in the Keychain store), private key file, or the ssh-agent */
  auth: 'password' | 'key' | 'agent'
  keyPath?: string
  root: string
  /** pinned host key ("ssh-ed25519 SHA256:…"), accepted by the user on first connect */
  hostKey?: string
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
  /** Remote Host / File Transfer servers (SFTP); `defaultServer` is used by Upload / Download / Compare */
  deployment?: { servers: DeployServer[]; defaultServer?: string }
  /** words the Spelling inspection accepts in this project (lower case) */
  dictionary?: string[]
  /** copyright header for the project's Python files ($year, $project filled in) */
  copyright?: { text: string; onNewFiles: boolean }
  /** File Watchers: a shell command run when a matching file is saved */
  fileWatchers?: FileWatcher[]
  /** interpreters inside a Docker image or Compose service; `interpreter` points at their local launcher */
  remoteInterpreters?: RemoteInterpreter[]
  /** per-user (kept in .pytechie/workspace.json): named groups of changed files (project-relative) */
  changelists?: Array<{ name: string; files: string[] }>
  activeChangelist?: string
  /** per-user (workspace.json): saved contexts, tasks with their contexts, the active task */
  contexts?: WorkContext[]
  tasks?: WorkTask[]
  activeTask?: string
}

export interface Interpreter {
  path: string
  version: string
  kind: 'venv' | 'conda' | 'system' | 'pyenv' | 'uv' | 'homebrew' | 'poetry' | 'pipenv' | 'hatch' | 'docker' | 'compose' | 'ssh'
  prefix: string
  label: string
  /** where its installed libraries can be read here, when not under `prefix` (a container's copied libraries) */
  sitePackages?: string
}

/** A Python inside a Docker image or a Compose service, or on a server over SSH. For containers PyTechie writes a
 *  local `python` launcher that runs `docker run` / `docker compose run` with the project mounted at the same path,
 *  so runs, the console, packages and the debugger work as with a local interpreter. Over SSH the project is
 *  uploaded to the server's mapped folder (Remote Host) and commands run there. */
export interface RemoteInterpreter {
  id: string
  type: 'docker' | 'compose' | 'ssh'
  /** ssh: the Remote Host server (its id in `deployment.servers`) */
  server?: string
  /** docker: the image */
  image?: string
  /** compose: the compose file (project-relative) and the service */
  composeFile?: string
  service?: string
  /** the interpreter inside the container */
  python: string
  /** extra `docker run` options for run configurations only, e.g. `-p 8000:8000` */
  runOptions?: string
  /** found when the interpreter was added */
  version?: string
  prefix?: string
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
