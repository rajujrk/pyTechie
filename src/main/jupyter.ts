import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { emit } from './util'

/**
 * A kernel on a Jupyter server (REST + the /channels WebSocket, messaging protocol v5). It speaks the
 * same `kernel:msg` shapes as PyTechie's local kernel, so notebooks use either one unchanged.
 */
type JMsg = {
  header: { msg_id: string; msg_type: string }
  parent_header: { msg_id?: string }
  content: Record<string, unknown>
  channel: string
}

/** Variables for the Variables view, computed inside the remote kernel (base64 JSON keeps the repr simple). */
const VARS_EXPR = `__import__('base64').b64encode(__import__('json').dumps([{'name': n, 'type': type(v).__name__, 'shape': str(getattr(v, 'shape', '') or (len(v) if hasattr(v, '__len__') and not isinstance(v, (str, bytes)) else '')), 'value': repr(v)[:300], 'kind': 'dataframe' if type(v).__name__ == 'DataFrame' else 'ndarray' if type(v).__name__ == 'ndarray' else 'object'} for n, v in list(globals().items()) if not n.startswith('_') and n not in ('In', 'Out', 'exit', 'quit', 'get_ipython') and not callable(v) and type(v).__name__ != 'module']).encode()).decode()`

export function parseServerUrl(url: string, token = ''): { base: string; token: string } {
  const u = new URL(url.trim())
  const t = token || u.searchParams.get('token') || ''
  // http://host:8888/lab?token=… → http://host:8888 (keep a base path such as /user/me/)
  const path = u.pathname.replace(/\/(lab|tree|notebooks|doc)(\/.*)?$/, '').replace(/\/+$/, '')
  return { base: `${u.protocol}//${u.host}${path}`, token: t }
}

export class RemoteKernel {
  private ws: WebSocket | null = null
  private session = randomUUID()
  private kernelId = ''
  private seq = 0
  private lastExec = ''
  /** our execution id per Jupyter msg_id, and whether its reply / idle status arrived */
  private runs = new Map<string, { rid: number; reply?: Record<string, unknown>; idle?: boolean }>()
  private calls = new Map<string, { resolve: (c: Record<string, unknown>) => void; reject: (e: Error) => void }>()

  constructor(
    private wc: WebContents,
    private id: string,
    private base: string,
    private token: string
  ) {}

  private async api(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await fetch(`${this.base}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `token ${this.token}` } : {}) } })
    if (!res.ok) throw new Error(`Jupyter server: ${res.status} ${res.statusText} for ${path}`)
    return res.status === 204 ? null : res.json()
  }

  /** Starts a kernel of the server's default kernelspec and connects its channels. */
  async start(): Promise<{ python: string; executable: string }> {
    const specs = (await this.api('/api/kernelspecs')) as { default: string }
    const k = (await this.api('/api/kernels', { method: 'POST', body: JSON.stringify({ name: specs.default }) })) as { id: string }
    this.kernelId = k.id
    const wsUrl = `${this.base.replace(/^http/, 'ws')}/api/kernels/${k.id}/channels?session_id=${this.session}${this.token ? `&token=${encodeURIComponent(this.token)}` : ''}`
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      this.ws = ws
      ws.onopen = () => resolve()
      ws.onerror = () => reject(new Error(`Could not open the kernel channels at ${this.base}`))
      ws.onmessage = (ev) => this.onMessage(JSON.parse(String(ev.data)) as JMsg)
      ws.onclose = () => {
        for (const [, c] of this.calls) c.reject(new Error('Jupyter kernel connection closed'))
        this.calls.clear()
        emit(this.wc, 'kernel:msg', { session: this.id, msg: { id: null, type: 'exit', code: null, signal: null } })
      }
    })
    const info = await this.call('kernel_info_request', {})
    const lang = (info.language_info ?? {}) as { version?: string }
    return { python: lang.version ?? '', executable: `${specs.default} on ${this.base}` }
  }

  private send(msgType: string, content: Record<string, unknown>, channel: 'shell' | 'stdin' = 'shell', parent: { msg_id?: string } = {}): string {
    const msgId = randomUUID()
    this.ws?.send(JSON.stringify({
      header: { msg_id: msgId, msg_type: msgType, username: 'pytechie', session: this.session, date: new Date().toISOString(), version: '5.3' },
      parent_header: parent,
      metadata: {},
      content,
      channel,
      buffers: []
    }))
    return msgId
  }

  /** A request whose shell reply is all that is needed. */
  private call(msgType: string, content: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const msgId = this.send(msgType, content)
      this.calls.set(msgId, { resolve, reject })
      setTimeout(() => {
        if (this.calls.delete(msgId)) reject(new Error(`${msgType}: no reply from the Jupyter kernel`))
      }, 60000)
    })
  }

  execute(code: string): number {
    const rid = ++this.seq
    const msgId = this.send('execute_request', { code, silent: false, store_history: true, user_expressions: {}, allow_stdin: true, stop_on_error: true })
    this.runs.set(msgId, { rid })
    this.lastExec = msgId
    return rid
  }

  input(value: string): void {
    this.send('input_reply', { value }, 'stdin', { msg_id: this.lastExec })
  }

  async interrupt(): Promise<void> {
    await this.api(`/api/kernels/${this.kernelId}/interrupt`, { method: 'POST' })
  }

  async stop(): Promise<void> {
    // shut the kernel down first: closing the socket alone leaves it running on the server
    if (this.kernelId) await this.api(`/api/kernels/${this.kernelId}`, { method: 'DELETE' }).catch(() => undefined)
    this.ws?.close()
  }

  async variables(): Promise<{ vars: unknown[] }> {
    const r = await this.call('execute_request', { code: '', silent: true, store_history: false, user_expressions: { vars: VARS_EXPR }, allow_stdin: false })
    const v = (r.user_expressions as Record<string, { status: string; data?: Record<string, string> }> | undefined)?.vars
    const text = v?.status === 'ok' ? (v.data?.['text/plain'] ?? '') : ''
    return { vars: text ? (JSON.parse(Buffer.from(text.replace(/^'|'$/g, ''), 'base64').toString('utf8')) as unknown[]) : [] }
  }

  async complete(code: string, cursor: number): Promise<{ items: Array<{ label: string; kind: string }> }> {
    const r = await this.call('complete_request', { code, cursor_pos: cursor })
    return { items: ((r.matches as string[]) ?? []).map((m) => ({ label: m, kind: '' })) }
  }

  private emitMsg(msg: Record<string, unknown>): void {
    emit(this.wc, 'kernel:msg', { session: this.id, msg })
  }

  private onMessage(m: JMsg): void {
    const parent = m.parent_header?.msg_id ?? ''
    const call = this.calls.get(parent)
    if (call && m.channel === 'shell') {
      this.calls.delete(parent)
      return call.resolve(m.content)
    }
    const run = this.runs.get(parent)
    if (!run) return
    const c = m.content
    switch (m.header.msg_type) {
      case 'stream':
        return this.emitMsg({ id: run.rid, type: 'stream', name: c.name, text: c.text })
      case 'display_data':
      case 'update_display_data':
        return this.emitMsg({ id: run.rid, type: 'display', data: c.data, plot: false })
      case 'execute_result':
        return this.emitMsg({ id: run.rid, type: 'result', data: c.data, execution_count: c.execution_count })
      case 'error':
        return this.emitMsg({ id: run.rid, type: 'error', ename: c.ename, evalue: c.evalue, traceback: c.traceback })
      case 'input_request':
        return this.emitMsg({ id: run.rid, type: 'input_request', prompt: c.prompt })
      case 'execute_reply':
        run.reply = c
        break
      case 'status':
        if (c.execution_state === 'idle') run.idle = true
        break
      default:
        return
    }
    // a cell is done once its reply and the kernel's idle status (after all its output) arrived
    if (run.reply && run.idle) {
      this.runs.delete(parent)
      this.emitMsg({ id: run.rid, type: 'done', status: run.reply.status === 'ok' ? 'ok' : 'error', execution_count: run.reply.execution_count })
    }
  }
}
