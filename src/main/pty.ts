import type { IpcMainInvokeEvent } from 'electron'
import type { IPty } from 'node-pty'
import { terminalShell } from './platform'
import { emit, pythonEnv, shellEnv } from './util'

const terms = new Map<string, IPty>()

async function create(e: IpcMainInvokeEvent, id: string, opts: { cwd: string; python?: string; shell?: string; cols: number; rows: number }): Promise<void> {
  const pty = await import('node-pty')
  const def = terminalShell(shellEnv())
  const shell = opts.shell || def.cmd
  const env = { ...pythonEnv(opts.python), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'PyTechie' } as Record<string, string>
  delete env.PYTHONPATH
  // a custom shell path gets the login flag only where shells understand it
  const args = opts.shell ? (/powershell|pwsh|cmd\.exe$/i.test(opts.shell) ? [] : ['-l']) : def.args
  const term = pty.spawn(shell, args, { name: 'xterm-256color', cols: opts.cols || 100, rows: opts.rows || 30, cwd: opts.cwd, env })
  terms.set(id, term)
  term.onData((data) => emit(e.sender, 'pty:data', { id, data }))
  term.onExit(({ exitCode }) => {
    terms.delete(id)
    emit(e.sender, 'pty:exit', { id, exitCode })
  })
}

export function killAll(): void {
  for (const t of terms.values()) t.kill()
  terms.clear()
}

export const handlers = {
  'pty:create': create,
  'pty:write': (_e: IpcMainInvokeEvent, id: string, data: string) => terms.get(id)?.write(data),
  'pty:resize': (_e: IpcMainInvokeEvent, id: string, cols: number, rows: number) => {
    try {
      terms.get(id)?.resize(Math.max(cols, 2), Math.max(rows, 1))
    } catch {
      /* resize after exit */
    }
  },
  'pty:kill': (_e: IpcMainInvokeEvent, id: string) => {
    terms.get(id)?.kill()
    terms.delete(id)
  }
}
