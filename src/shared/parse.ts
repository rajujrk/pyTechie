import type { GitStatus, Settings, TestCaseResult } from './types'

/** Parse `git status --porcelain=v1 -b -z` output. */
export function parseGitStatus(out: string): GitStatus {
  const parts = out.split('\0')
  const head = parts.shift() ?? ''
  // branch names may contain dots (release/1.2) but never spaces or "..."
  const m = /^## (?:No commits yet on |Initial commit on )?(\S+?)(?:\.\.\.(\S+))?(?: \[([^\]]*)\])?$/.exec(head)
  const bracket = m?.[3] ?? ''
  const files: GitStatus['files'] = []
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (!e) continue
    files.push({ path: e.slice(3), index: e[0], worktree: e[1] })
    if (e[0] === 'R' || e[0] === 'C') i++ // the rename source follows
  }
  return {
    isRepo: true,
    branch: m?.[1] ?? 'HEAD',
    upstream: m?.[2],
    ahead: Number(/ahead (\d+)/.exec(bracket)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(bracket)?.[1] ?? 0),
    files
  }
}

const unescapeXml = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([\w:-]+)="([^"]*)"/g)) out[m[1]] = unescapeXml(m[2])
  return out
}

/** Parse pytest's JUnit XML (`--junitxml`) into flat test results. */
export function parseJunit(xml: string): TestCaseResult[] {
  const results: TestCaseResult[] = []
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g
  for (const m of xml.matchAll(re)) {
    const a = attrs(m[1])
    const body = m[3] ?? ''
    let status: TestCaseResult['status'] = 'passed'
    let message: string | undefined
    let details: string | undefined
    const child = body.match(/<(failure|error|skipped)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/)
    if (child) {
      status = child[1] === 'failure' ? 'failed' : (child[1] as 'error' | 'skipped')
      message = attrs(child[2]).message
      details = child[3] ? unescapeXml(child[3].replace(/^<!\[CDATA\[|\]\]>$/g, '')) : undefined
    }
    results.push({
      id: `${a.classname ?? ''}::${a.name ?? ''}`,
      classname: a.classname ?? '',
      name: a.name ?? '',
      file: a.file,
      line: a.line ? Number(a.line) + 1 : undefined,
      time: Number(a.time ?? 0),
      status,
      message,
      details
    })
  }
  return results
}

export interface FileLink {
  start: number
  end: number
  path: string
  line: number
  column?: number
}

/** Find clickable file references in run output: Python tracebacks, ruff/pytest `path:line[:col]`. */
export function findFileLinks(text: string): FileLink[] {
  const links: FileLink[] = []
  for (const m of text.matchAll(/File "([^"]+)", line (\d+)/g)) {
    // a Windows traceback (C:\proj\main.py) links with the forward-slash path the UI uses
    const path = /^(?:[A-Za-z]:\\|\\\\)/.test(m[1]) ? m[1].replace(/\\/g, '/') : m[1]
    links.push({ start: m.index!, end: m.index! + m[0].length, path, line: Number(m[2]) })
  }
  if (links.length) return links
  for (const m of text.matchAll(/((?:\/|\.{1,2}\/|[\w-]+\/)[\w./-]*\.pyi?|[\w-]+\.pyi?):(\d+)(?::(\d+))?/g)) {
    links.push({
      start: m.index!,
      end: m.index! + m[0].length,
      path: m[1],
      line: Number(m[2]),
      column: m[3] ? Number(m[3]) : undefined
    })
  }
  return links
}

export type LineChange = { kind: 'added' | 'modified' | 'deleted'; start: number; end: number }

/** Line-level diff (LCS) used for the editor's VCS gutter. Lines are 1-based in the result. */
export function lineChanges(base: string, current: string, maxLines = 6000): LineChange[] {
  const a = base.split('\n')
  const b = current.split('\n')
  if (a.length > maxLines || b.length > maxLines) return []
  // trim common prefix/suffix to keep the DP table small
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const A = a.slice(pre, a.length - suf)
  const B = b.slice(pre, b.length - suf)
  const n = A.length
  const m = B.length
  if (n === 0 && m === 0) return []
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const changes: LineChange[] = []
  let i = 0
  let j = 0
  const flush = (dels: number, adds: number, at: number): void => {
    if (!dels && !adds) return
    const line = pre + at + 1
    if (adds && dels) changes.push({ kind: 'modified', start: line, end: line + adds - 1 })
    else if (adds) changes.push({ kind: 'added', start: line, end: line + adds - 1 })
    else changes.push({ kind: 'deleted', start: Math.max(1, line - 1), end: Math.max(1, line - 1) })
  }
  let dels = 0
  let adds = 0
  let blockStart = 0
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) {
      flush(dels, adds, blockStart)
      dels = adds = 0
      i++
      j++
      blockStart = j
    } else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) {
      adds++
      j++
    } else {
      dels++
      i++
    }
  }
  flush(dels, adds, blockStart)
  return changes
}

/** Map an import name to its PyPI distribution name for "install missing package" quick fixes. */
const PIP_NAMES: Record<string, string> = {
  sklearn: 'scikit-learn',
  cv2: 'opencv-python',
  PIL: 'pillow',
  yaml: 'pyyaml',
  bs4: 'beautifulsoup4',
  skimage: 'scikit-image',
  dotenv: 'python-dotenv',
  attr: 'attrs',
  Crypto: 'pycryptodome',
  dateutil: 'python-dateutil',
  google: 'google-api-python-client',
  serial: 'pyserial',
  jwt: 'pyjwt',
  magic: 'python-magic',
  docx: 'python-docx',
  pptx: 'python-pptx',
  fitz: 'pymupdf',
  tensorflow_datasets: 'tensorflow-datasets',
  lightning: 'lightning',
  hf_xet: 'hf-xet'
}
export const pipName = (module: string): string => PIP_NAMES[module] ?? module.replace(/_/g, '-')

/** Shell-like argument splitting with quote support (for run configuration args). */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  for (const m of s.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

export interface DockerContainer {
  id: string
  name: string
  image: string
  state: string
  status: string
  ports: string
  /** docker compose project, from the com.docker.compose.project label */
  project?: string
  /** healthcheck state: healthy, unhealthy or starting (absent without a healthcheck) */
  health?: string
  /** host ports published on this machine, e.g. [8080] for 0.0.0.0:8080->80/tcp */
  hostPorts: number[]
}

/** Parse `docker ps -a --format '{{json .}}'` (one JSON object per line; older engines omit State). */
export function parseContainers(out: string): DockerContainer[] {
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, string>)
    .map((c) => ({
      id: c.ID,
      name: (c.Names ?? '').split(',')[0],
      image: c.Image,
      state: (c.State ?? '').toLowerCase() || (/^up/i.test(c.Status ?? '') ? 'running' : 'exited'),
      status: c.Status ?? '',
      ports: c.Ports ?? '',
      project: /(?:^|,)com\.docker\.compose\.project=([^,]+)/.exec(c.Labels ?? '')?.[1],
      health: c.HealthStatus && c.HealthStatus !== 'none' ? c.HealthStatus : /\((healthy|unhealthy|health: starting)\)/.exec(c.Status ?? '')?.[1]?.replace('health: ', ''),
      hostPorts: [...new Set([...(c.Ports ?? '').matchAll(/:(\d+)->/g)].map((m) => Number(m[1])))]
    }))
}

/** Wraps a Python command line (from commandFor) in `coverage run`, measuring the files under `root`. */
export function coverageArgs(args: string[], dataFile: string, root: string): string[] {
  const rest = args[0] === '-u' ? args.slice(1) : args // PYTHONUNBUFFERED is set in the run environment
  return ['-m', 'coverage', 'run', '--data-file', dataFile, '--source', root, '--omit', '*/.venv/*,*/venv/*,*/site-packages/*', ...rest]
}

export interface CoverageFile {
  executed: number[]
  missing: number[]
  percent: number
  statements: number
  covered: number
}

/** `coverage json` output → per-file line coverage keyed by absolute path (relative keys are under `cwd`). */
export function coverageSummary(
  report: { files: Record<string, { executed_lines: number[]; missing_lines: number[]; summary: { percent_covered: number; num_statements: number; covered_lines: number } }>; totals: { percent_covered: number } },
  cwd: string
): { total: number; files: Record<string, CoverageFile> } {
  const files: Record<string, CoverageFile> = {}
  for (const [p, f] of Object.entries(report.files)) {
    const abs = p.startsWith('/') ? p : `${cwd.replace(/\/$/, '')}/${p.replace(/^\.\//, '')}`
    files[abs] = { executed: f.executed_lines, missing: f.missing_lines, percent: f.summary.percent_covered, statements: f.summary.num_statements, covered: f.summary.covered_lines }
  }
  return { total: report.totals.percent_covered, files }
}

/**
 * `.env` files: KEY=value lines; `export`, comments, single quotes (literal), double quotes (\n escapes)
 * and ${VAR} / $VAR expansion from earlier lines or `base`.
 */
export function parseDotenv(text: string, base: Record<string, string | undefined> = {}): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    const rawValue = m[2]
    let v: string
    if (rawValue.startsWith("'")) {
      out[m[1]] = /^'([^']*)'/.exec(rawValue)?.[1] ?? rawValue.slice(1)
      continue
    }
    if (rawValue.startsWith('"')) v = (/^"((?:[^"\\]|\\.)*)"/.exec(rawValue)?.[1] ?? rawValue.slice(1)).replace(/\\n/g, '\n').replace(/\\(["\\$])/g, '$1')
    else v = rawValue.replace(/\s+#.*$/, '').trim()
    out[m[1]] = v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_s, a?: string, b?: string) => out[a ?? b ?? ''] ?? base[a ?? b ?? ''] ?? '')
  }
  return out
}

const NAME_HINTS: Record<string, string> = { len: 'length', str: 'text', repr: 'text', int: 'number', float: 'number', sum: 'total', max: 'largest', min: 'smallest', sorted: 'ordered', list: 'items', tuple: 'items', dict: 'mapping', set: 'unique', open: 'file', range: 'numbers', type: 'kind' }
const PY_KEYWORDS = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'.split(' '))

/** A variable name for an extracted Python expression: the called / last name in it, snake_cased. */
export function suggestVariableName(expr: string): string {
  let s = expr.trim()
  if (/^([rbfu]{0,2})(['"])/i.test(s)) return 'text'
  if (/^[-+]?[\d._]+([eEjJ][-+]?\d+)?$/.test(s)) return 'value'
  let suffix = ''
  // drop trailing (...) / [...] groups: `obj.items()[0]` -> `obj.items`
  for (let guard = 0; /[)\]]$/.test(s) && guard < 20; guard++) {
    const close = s[s.length - 1]
    const open = close === ')' ? '(' : '['
    let depth = 0
    let i = s.length - 1
    for (; i >= 0; i--) {
      if (s[i] === close) depth++
      else if (s[i] === open && --depth === 0) break
    }
    if (i <= 0) break
    if (close === ']' && !suffix) suffix = '_item'
    s = s.slice(0, i).trimEnd()
  }
  const id = /([A-Za-z_]\w*)$/.exec(s)?.[1]
  if (!id) return 'value'
  const snake = (id.replace(/^get_?(?=[A-Za-z])/i, '') || id).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  const name = NAME_HINTS[snake] ?? snake
  return PY_KEYWORDS.has(name) || !/^[a-z_]\w*$/.test(name) ? 'value' : suffix && !NAME_HINTS[snake] ? name + suffix : name
}

/** Settings that describe this machine or what the user allowed, not preferences: never exported or imported. */
export const PRIVATE_SETTINGS: Array<keyof Settings> = ['trustedWatchers']

/** The settings of an exported settings file that PyTechie knows, each of the same type as here. */
export function importableSettings(cur: Settings, doc: unknown): Partial<Settings> {
  const d = doc as { pytechieSettings?: number; settings?: Record<string, unknown> } | null
  if (d?.pytechieSettings !== 1 || !d.settings || typeof d.settings !== 'object') throw new Error('This is not a PyTechie settings file')
  const patch: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(d.settings)) {
    const mine = (cur as unknown as Record<string, unknown>)[k]
    if (k in cur && !PRIVATE_SETTINGS.includes(k as keyof Settings) && typeof v === typeof mine && Array.isArray(v) === Array.isArray(mine) && v !== null) patch[k] = v
  }
  return patch as Partial<Settings>
}
