import type { ComponentType } from 'react'
import { create } from 'zustand'
import type { CoverageFile } from '../../shared/parse'
import type { Diagnostic, DjangoInfo, GitStatus, Interpreter, ProjectConfig, RunConfig, Settings, TestCaseResult } from '../../shared/types'
import { uid } from './api'

export type TabKind = 'code' | 'notebook' | 'diff' | 'table' | 'image' | 'plugin' | 'markdown' | 'dbconsole' | 'dbtable' | 'merge' | 'diagram'
export interface Tab {
  id: string
  path: string
  title: string
  kind: TabKind
  preview?: boolean
  data?: Record<string, unknown>
}

export interface Notice {
  id: string
  kind: 'info' | 'success' | 'warning' | 'error'
  title: string
  body?: string
  time: number
  actions?: Array<{ label: string; run: () => void }>
  read?: boolean
}

export interface OutputChunk {
  stream: 'stdout' | 'stderr' | 'system' | 'input'
  text: string
}

export interface RunSession {
  id: string
  name: string
  config: RunConfig
  output: OutputChunk[]
  status: 'running' | 'exited'
  code?: number | null
  tests?: TestCaseResult[]
  debug?: boolean
  startedAt: number
  duration?: number
  cmd?: string
  /** pinned tabs are never reused by a new run of the same configuration */
  pinned?: boolean
  /** started with Run with Coverage */
  coverage?: boolean
}

/** The latest Run with Coverage result (line coverage per absolute file path). */
export interface CoverageReport {
  runId: string
  name: string
  time: number
  total: number
  files: Record<string, CoverageFile>
}

export interface StackFrame {
  id: number
  name: string
  path?: string
  line: number
  column: number
}

export interface DebugState {
  sessionId: string | null
  status: 'idle' | 'starting' | 'running' | 'stopped'
  threadId?: number
  frames: StackFrame[]
  activeFrame?: number
  stopReason?: string
  exception?: string
  watches: string[]
  /** breakpoints are kept but not sent to the debugger */
  muted?: boolean
  threads?: Array<{ id: number; name: string }>
  showLibFrames?: boolean
  /** bumped when a value changes while paused (Set Value), so derived views refresh */
  rev?: number
  /** Mark Object: label per object id (`id(obj)` in the debuggee) */
  marks?: Record<string, string>
}

export interface OutlineItem {
  name: string
  kind: string
  line: number
  column: number
  endLine: number
  detail?: string
  children: OutlineItem[]
}

export interface Outline {
  items: OutlineItem[]
  mainLine: number | null
  tests: Array<{ name: string; line: number }>
  error: { line: number; column: number; message: string } | null
}

export interface Plot {
  id: string
  src: string
  source: string
  time: number
}

export interface Variable {
  name: string
  type: string
  shape: string
  value: string
  kind: string
}

export interface SearchHit {
  path: string
  line: number
  column: number
  length: number
  text: string
}

export interface SearchResults {
  query: string
  opts: { regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; include?: string }
  hits: SearchHit[]
  replace?: string
  busy?: boolean
  /** a structural search (services/ssr.ts): Replace All fills a template instead of replacing text */
  structural?: { pattern: string; filters: Record<string, string>; paths: string[] }
}

export type ToolSide = 'left' | 'right' | 'bottom'
export interface ToolWindowDef {
  id: string
  title: string
  icon: ComponentType<{ size?: number }>
  side: ToolSide
  component: ComponentType
  plugin?: string
}

export type DialogType =
  | 'search'
  | 'findInFiles'
  | 'settings'
  | 'interpreter'
  | 'createEnv'
  | 'dockerInterpreter'
  | 'runConfigs'
  | 'newProject'
  | 'clone'
  | 'prompt'
  | 'gotoLine'
  | 'branches'
  | 'shortcuts'

export interface State {
  settings: Settings | null
  project: { root: string; name: string } | null
  cfg: ProjectConfig
  interpreter: Interpreter | null
  interpreters: Interpreter[]
  /** the open project's Django layout, when it is a Django project */
  django: DjangoInfo | null
  toolsReady: boolean
  tabs: Tab[]
  activeTab: string | null
  dirty: Record<string, boolean>
  cursor: { line: number; column: number; selected: number }
  tool: Record<ToolSide, string | null>
  sizes: Record<ToolSide, number>
  toolDefs: ToolWindowDef[]
  git: GitStatus
  diagnostics: Record<string, Diagnostic[]>
  /** type checker results per file (kept apart: Ruff analysis replaces `diagnostics` on every edit) */
  typeDiagnostics: Record<string, Diagnostic[]>
  outlines: Record<string, Outline>
  projectProblems: Array<Diagnostic & { path: string }> | null
  runs: RunSession[]
  activeRun: string | null
  debug: DebugState
  plots: Plot[]
  coverage: CoverageReport | null
  /** coverage gutter markers in the editor */
  showCoverage: boolean
  variables: Variable[]
  variablesSource: string
  notices: Notice[]
  toasts: string[]
  search: SearchResults | null
  dialog: { type: DialogType; props?: Record<string, unknown> } | null
  zen: boolean
  zoom: number
  statusMessage: string
  recentFiles: string[]
  set: (p: Partial<State>) => void
}

const savedSizes = (): Record<ToolSide, number> => {
  try {
    return { left: 300, right: 380, bottom: 280, ...JSON.parse(localStorage.getItem('pytechie.sizes') || '{}') }
  } catch {
    return { left: 300, right: 380, bottom: 280 }
  }
}

export const useStore = create<State>((set) => ({
  settings: null,
  project: null,
  cfg: { runConfigs: [], breakpoints: {}, bookmarks: [] },
  interpreter: null,
  interpreters: [],
  django: null,
  toolsReady: false,
  tabs: [],
  activeTab: null,
  dirty: {},
  cursor: { line: 1, column: 1, selected: 0 },
  tool: { left: 'project', right: null, bottom: null },
  sizes: savedSizes(),
  toolDefs: [],
  git: { isRepo: false, branch: '', ahead: 0, behind: 0, files: [] },
  diagnostics: {},
  typeDiagnostics: {},
  outlines: {},
  projectProblems: null,
  runs: [],
  activeRun: null,
  debug: { sessionId: null, status: 'idle', frames: [], watches: [] },
  plots: [],
  coverage: null,
  showCoverage: true,
  variables: [],
  variablesSource: '',
  notices: [],
  toasts: [],
  search: null,
  dialog: null,
  zen: false,
  zoom: 0,
  statusMessage: '',
  recentFiles: [],
  set: (p) => set(p)
}))

export const getState = useStore.getState
export const setState = useStore.setState

export function notify(kind: Notice['kind'], title: string, body?: string, actions?: Notice['actions']): string {
  const n: Notice = { id: uid(), kind, title, body, time: Date.now(), actions }
  setState((s) => ({ notices: [n, ...s.notices].slice(0, 200), toasts: [...s.toasts, n.id] }))
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t !== n.id) })), kind === 'error' ? 9000 : 5000)
  return n.id
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function openDialog(type: DialogType, props?: Record<string, unknown>): void {
  setState({ dialog: { type, props } })
}

export const closeDialog = (): void => setState({ dialog: null })

export function showTool(id: string, toggle = false): void {
  const def = getState().toolDefs.find((t) => t.id === id)
  if (!def) return
  setState((s) => {
    const cur = s.tool[def.side]
    return { tool: { ...s.tool, [def.side]: toggle && cur === id ? null : id }, zen: false }
  })
}

export function setSize(side: ToolSide, px: number): void {
  setState((s) => {
    const sizes = { ...s.sizes, [side]: Math.round(px) }
    localStorage.setItem('pytechie.sizes', JSON.stringify(sizes))
    return { sizes }
  })
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const cur = getState().settings
  if (!cur) return
  const next = { ...cur, ...patch, ai: { ...cur.ai, ...(patch.ai ?? {}) } }
  setState({ settings: next })
  const { invoke } = await import('./api')
  await invoke('settings:save', next)
}

export async function updateProjectCfg(patch: Partial<ProjectConfig>): Promise<void> {
  const s = getState()
  if (!s.project) return
  const cfg = { ...s.cfg, ...patch }
  setState({ cfg })
  const { invoke } = await import('./api')
  await invoke('project:save', s.project.root, cfg)
  // SSH interpreters keep a copy of their server's settings (host key, folder): renew it when servers change
  if (patch.deployment !== undefined && cfg.remoteInterpreters?.some((r) => r.type === 'ssh'))
    await invoke('remote:ensure', cfg.remoteInterpreters, s.project.root, cfg.deployment?.servers ?? []).catch(() => undefined)
}
