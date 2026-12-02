import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { app, BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { getSecret, loadSettings, saveSettings, setSecret } from './settings'
import { emit } from './util'

/**
 * MCP server: AI agents (Claude Code and other MCP clients) work with the IDE through tools such as the open files,
 * problems, search and run configurations. Streamable HTTP transport, JSON responses, on 127.0.0.1 only; off until
 * the user turns it on; every request needs the bearer token, and browser requests (an Origin header) or another
 * Host are refused (DNS rebinding). The tools run in a project window's renderer.
 */
const TOKEN_KEY = 'mcp-token'
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const str = (description: string): Record<string, string> => ({ type: 'string', description })
const TOOLS = [
  { name: 'list_projects', description: 'The projects open in PyTechie windows (their folders).', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_project_info', description: 'The project: folder, Python interpreter, open files, current file, git branch, run configurations.', inputSchema: { type: 'object', properties: { project: str('Project folder (default: the focused window)') } } },
  { name: 'get_open_files', description: 'Files open in the editor, with unsaved changes marked.', inputSchema: { type: 'object', properties: { project: str('Project folder') } } },
  { name: 'get_file_text', description: 'The text of a project file as the editor has it (unsaved changes included).', inputSchema: { type: 'object', properties: { path: str('Absolute or project-relative path'), project: str('Project folder') }, required: ['path'] } },
  { name: 'get_selection', description: 'The selected text in the editor, its file and lines.', inputSchema: { type: 'object', properties: { project: str('Project folder') } } },
  { name: 'get_problems', description: 'Problems (Ruff, type checker) in the open files, or in one file.', inputSchema: { type: 'object', properties: { path: str('A file (default: all open files)'), project: str('Project folder') } } },
  {
    name: 'find_in_files',
    description: 'Searches the project files for text or a regular expression.',
    inputSchema: { type: 'object', properties: { query: str('Text or pattern'), regex: { type: 'boolean' }, caseSensitive: { type: 'boolean' }, include: str('File glob, e.g. *.py'), project: str('Project folder') }, required: ['query'] }
  },
  { name: 'list_run_configurations', description: 'The run configurations of the project.', inputSchema: { type: 'object', properties: { project: str('Project folder') } } },
  {
    name: 'run_configuration',
    description: 'Runs a run configuration in PyTechie and returns its exit code and output.',
    inputSchema: { type: 'object', properties: { name: str('Run configuration name'), timeoutSeconds: { type: 'number', description: 'Wait at most this long (default 120)' }, project: str('Project folder') }, required: ['name'] }
  },
  { name: 'open_file', description: 'Opens a file in the editor, at a line.', inputSchema: { type: 'object', properties: { path: str('Absolute or project-relative path'), line: { type: 'number' }, project: str('Project folder') }, required: ['path'] } }
]

let server: Server | null = null
let lastFocused: BrowserWindow | null = null
const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

export function mcpToken(): string {
  let t = getSecret(TOKEN_KEY)
  if (!t) {
    t = randomBytes(24).toString('base64url')
    setSecret(TOKEN_KEY, t)
  }
  return t
}

const port = (): number => (server?.address() as AddressInfo | null)?.port ?? 0

function callRenderer(win: BrowserWindow, name: string, args: unknown, timeoutMs = 20000): Promise<unknown> {
  const id = randomBytes(8).toString('hex')
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${name} did not answer in time`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    emit(win.webContents, 'mcp:call', { id, name, args })
  })
}

async function windowFor(project?: string): Promise<BrowserWindow> {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
  if (project) {
    for (const w of wins) if ((await callRenderer(w, 'project_root', {}, 5000).catch(() => null)) === project.replace(/\/+$/, '')) return w
    throw new Error(`No PyTechie window has ${project} open`)
  }
  const w = BrowserWindow.getFocusedWindow() ?? (lastFocused && !lastFocused.isDestroyed() ? lastFocused : null) ?? wins[0]
  if (!w) throw new Error('No PyTechie window is open')
  return w
}

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (!TOOLS.some((t) => t.name === name)) throw new Error(`Unknown tool: ${name}`)
  if (name === 'list_projects') {
    const roots = await Promise.all(BrowserWindow.getAllWindows().map((w) => callRenderer(w, 'project_root', {}, 5000).catch(() => null)))
    return roots.filter(Boolean)
  }
  const timeout = name === 'run_configuration' ? (Math.min(Number(args.timeoutSeconds) || 120, 1800) + 15) * 1000 : 30000
  return callRenderer(await windowFor(typeof args.project === 'string' ? args.project : undefined), name, args, timeout)
}

const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

async function rpc(msg: { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> }): Promise<unknown> {
  const ok = (result: unknown): unknown => ({ jsonrpc: '2.0', id: msg.id, result })
  const fail = (code: number, message: string): unknown => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } })
  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '')
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'PyTechie', version: app.getVersion() },
        instructions: 'Tools of the PyTechie IDE: the open project, its files as edited, problems, search and run configurations. Paths may be absolute or relative to the project folder.'
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({ tools: TOOLS })
    case 'tools/call': {
      const name = String(msg.params?.name ?? '')
      try {
        const value = await callTool(name, (msg.params?.arguments as Record<string, unknown>) ?? {})
        return ok({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] })
      } catch (e) {
        return ok({ content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true })
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`)
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host ?? ''
  if (host !== `127.0.0.1:${port()}` && host !== `localhost:${port()}`) return reply(res, 403, { error: 'Host not allowed' })
  if (req.headers.origin) return reply(res, 403, { error: 'Browser requests are not allowed' })
  const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
  if (!same(auth, mcpToken())) return reply(res, 401, { error: 'A valid token is needed (Authorization: Bearer …)' })
  if (req.url?.split('?')[0] !== '/mcp') return reply(res, 404, { error: 'The MCP endpoint is /mcp' })
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return reply(res, 405, { error: 'POST JSON-RPC messages to /mcp' })
  }
  let size = 0
  const chunks: Buffer[] = []
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 2_000_000) return reply(res, 413, { error: 'Request too large' })
    chunks.push(c as Buffer)
  }
  let msg: Parameters<typeof rpc>[0]
  try {
    msg = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  if (Array.isArray(msg) || typeof msg !== 'object' || msg === null) return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'One JSON-RPC message per request' } })
  if (msg.id === undefined) return reply(res, 202) // a notification (or a response) needs no answer
  reply(res, 200, await rpc(msg))
}

function stop(): void {
  server?.close()
  server = null
}

function start(wanted: number): Promise<void> {
  stop()
  return new Promise((resolve, reject) => {
    const s = createServer((req, res) => void handle(req, res).catch((e) => reply(res, 500, { error: String(e) })))
    s.on('error', reject)
    s.listen(wanted, '127.0.0.1', () => {
      server = s
      resolve()
    })
  })
}

export function status(): { running: boolean; port: number; url: string; token: string } {
  return { running: !!server, port: port(), url: server ? `http://127.0.0.1:${port()}/mcp` : '', token: mcpToken() }
}

/** Starts the server at launch when the user turned it on. */
export async function startMcpFromSettings(): Promise<void> {
  app.on('browser-window-focus', (_e, w) => (lastFocused = w))
  const m = loadSettings().mcpServer
  if (m?.enabled) await start(m.port || 0).catch(() => undefined)
}

export function stopMcp(): void {
  stop()
}

export const handlers = {
  'mcp:status': () => status(),
  'mcp:configure': async (_e: IpcMainInvokeEvent, enabled: boolean, wantedPort: number) => {
    const p = Math.max(0, Math.min(65535, Math.floor(Number(wantedPort) || 0)))
    if (enabled) await start(p)
    else stop()
    saveSettings({ ...loadSettings(), mcpServer: { enabled, port: p } })
    return status()
  },
  'mcp:regenerateToken': () => {
    setSecret(TOKEN_KEY, randomBytes(24).toString('base64url'))
    return status()
  },
  'mcp:result': (_e: IpcMainInvokeEvent, id: string, ok: boolean, value: unknown) => {
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    clearTimeout(p.timer)
    if (ok) p.resolve(value)
    else p.reject(new Error(String(value)))
  }
}
