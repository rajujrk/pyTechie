import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { IpcMainInvokeEvent } from 'electron'
import { bestSystemPython, toolsPython, toolsStatus } from './python'
import { appResource, shellEnv } from './util'

/** Client for python/pytechie_helper.py (jedi-powered code insight). */
class HelperClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private python = ''
  private seq = 0
  private buf = ''
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  private async ensure(): Promise<ChildProcessWithoutNullStreams> {
    const want = toolsStatus().ready ? toolsPython() : ((await bestSystemPython()) ?? 'python3')
    if (this.proc && this.python === want) return this.proc
    this.proc?.kill()
    this.python = want
    const script = appResource('python', 'pytechie_helper.py')
    if (!existsSync(script)) throw new Error(`helper script missing: ${script}`)
    const p = spawn(want, ['-u', script], { env: { ...shellEnv(), PYTHONIOENCODING: 'utf-8' } })
    p.stdout.on('data', (d: Buffer) => this.onData(d.toString()))
    p.stderr.on('data', () => {
      /* jedi warnings are not fatal */
    })
    p.on('exit', () => {
      if (this.proc === p) this.proc = null
      for (const [, w] of this.pending) w.reject(new Error('code insight helper exited'))
      this.pending.clear()
    })
    this.proc = p
    return p
  }

  private onData(chunk: string): void {
    this.buf += chunk
    let i
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i)
      this.buf = this.buf.slice(i + 1)
      try {
        const msg = JSON.parse(line) as { id: number; result?: unknown; error?: string }
        const w = this.pending.get(msg.id)
        if (!w) continue
        this.pending.delete(msg.id)
        clearTimeout(w.timer)
        if (msg.error) w.reject(new Error(msg.error))
        else w.resolve(msg.result)
      } catch {
        /* ignore non-protocol output */
      }
    }
  }

  async request(method: string, params: unknown, timeout = 20000): Promise<unknown> {
    const p = await this.ensure()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      p.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  restart(): void {
    this.proc?.kill()
    this.proc = null
  }
}

export const helper = new HelperClient()

export const handlers = {
  'insight:request': (_e: IpcMainInvokeEvent, method: string, params: unknown) => helper.request(method, params),
  'insight:restart': () => helper.restart()
}
