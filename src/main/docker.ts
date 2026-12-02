import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { IpcMainInvokeEvent } from 'electron'
import { parseContainers, type DockerContainer } from '../shared/parse'
import { runProc, which } from './util'

export interface DockerImage {
  id: string
  repository: string
  tag: string
  size: string
  created: string
}

/** GUI apps do not inherit the login PATH, so also look where Docker Desktop / OrbStack / Homebrew install the CLI. */
export function dockerBin(): string | null {
  return (
    which('docker') ??
    [
      '/usr/local/bin/docker',
      '/usr/bin/docker',
      '/opt/homebrew/bin/docker',
      '/Applications/Docker.app/Contents/Resources/bin/docker',
      `${homedir()}/.orbstack/bin/docker`,
      `${process.env.ProgramFiles ?? 'C:\\Program Files'}\\Docker\\Docker\\resources\\bin\\docker.exe`
    ].find((p) => existsSync(p)) ??
    null
  )
}

async function docker(args: string[], timeout = 20000): Promise<string> {
  const bin = dockerBin()
  if (!bin) throw new Error('The Docker CLI was not found. Install Docker Desktop, OrbStack or Colima.')
  const r = await runProc(bin, args, { timeout })
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').slice(-3).join('\n') || `docker ${args[0]} failed (exit ${r.code})`)
  return r.stdout
}

const jsonLines = (out: string): Array<Record<string, string>> =>
  out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, string>)

const REF = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/
const ACTIONS = new Set(['start', 'stop', 'restart', 'pause', 'unpause', 'rm'])
const COMPOSE_ACTIONS = new Set(['start', 'stop', 'restart'])
const checkRef = (ref: string): void => {
  if (!REF.test(ref)) throw new Error(`Not a container or image reference: ${ref}`)
}

export const handlers = {
  'docker:status': async (): Promise<{ cli: boolean; server?: string; error?: string }> => {
    if (!dockerBin()) return { cli: false }
    try {
      return { cli: true, server: (await docker(['version', '--format', '{{.Server.Version}}'], 8000)).trim() }
    } catch (e) {
      return { cli: true, error: e instanceof Error ? e.message : String(e) }
    }
  },
  'docker:containers': async (): Promise<DockerContainer[]> => parseContainers(await docker(['ps', '-a', '--no-trunc', '--format', '{{json .}}'])),
  'docker:images': async (): Promise<DockerImage[]> =>
    jsonLines(await docker(['images', '--format', '{{json .}}'])).map((i) => ({ id: i.ID, repository: i.Repository, tag: i.Tag, size: i.Size, created: i.CreatedSince ?? i.CreatedAt ?? '' })),
  'docker:action': async (_e: IpcMainInvokeEvent, id: string, action: string): Promise<void> => {
    checkRef(id)
    if (!ACTIONS.has(action)) throw new Error(`Unsupported docker action: ${action}`)
    // rm also removes the container's anonymous volumes, as the confirmation says
    await docker(action === 'rm' ? ['rm', '-v', id] : [action, id], 60000)
  },
  /**
   * start/stop/restart a compose project. Compose-created containers record their compose files, env
   * file and working directory in labels: use those so compose keeps the dependency order. Without
   * them (`docker compose -p` alone finds nothing), act on the project's containers directly.
   */
  /** The services a Compose file defines (for a Compose interpreter). */
  'docker:composeServices': async (_e: IpcMainInvokeEvent, file: string): Promise<string[]> => {
    if (!existsSync(file)) throw new Error(`The Compose file was not found: ${file}`)
    return (await docker(['compose', '-f', file, 'config', '--services'], 30000)).split('\n').map((l) => l.trim()).filter(Boolean)
  },
  'docker:compose': async (_e: IpcMainInvokeEvent, project: string, action: string, ids: string[]): Promise<void> => {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new Error(`Not a compose project name: ${project}`)
    if (!COMPOSE_ACTIONS.has(action)) throw new Error(`Unsupported compose action: ${action}`)
    if (!ids.length) return
    ids.forEach(checkRef)
    const labels = (JSON.parse(await docker(['inspect', '--format', '{{json .Config.Labels}}', ids[0]])) ?? {}) as Record<string, string>
    const files = (labels['com.docker.compose.project.config_files'] ?? '').split(',').filter((f) => f && existsSync(f))
    if (!files.length) return void (await docker([action, ...ids], 180000))
    const env = labels['com.docker.compose.project.environment_file']
    const dir = labels['com.docker.compose.project.working_dir']
    await docker(
      ['compose', '-p', project, ...files.flatMap((f) => ['-f', f]), ...(env && existsSync(env) ? ['--env-file', env] : []), ...(dir && existsSync(dir) ? ['--project-directory', dir] : []), action],
      180000
    )
  },
  'docker:inspect': async (_e: IpcMainInvokeEvent, id: string): Promise<string> => {
    checkRef(id)
    return docker(['inspect', id])
  },
  'docker:volumes': async (): Promise<Array<{ name: string; driver: string; anonymous: boolean; project?: string }>> =>
    jsonLines(await docker(['volume', 'ls', '--format', '{{json .}}'])).map((v) => ({
      name: v.Name,
      driver: v.Driver,
      anonymous: /(?:^|,)com\.docker\.volume\.anonymous=/.test(v.Labels ?? ''),
      project: /(?:^|,)com\.docker\.compose\.project=([^,]+)/.exec(v.Labels ?? '')?.[1]
    })),
  'docker:networks': async (): Promise<Array<{ id: string; name: string; driver: string; scope: string }>> =>
    jsonLines(await docker(['network', 'ls', '--format', '{{json .}}'])).map((n) => ({ id: n.ID, name: n.Name, driver: n.Driver, scope: n.Scope })),
  'docker:removeVolume': async (_e: IpcMainInvokeEvent, name: string): Promise<void> => {
    checkRef(name)
    await docker(['volume', 'rm', name], 60000)
  },
  'docker:removeNetwork': async (_e: IpcMainInvokeEvent, id: string): Promise<void> => {
    checkRef(id)
    await docker(['network', 'rm', id], 60000)
  },
  'docker:logs': async (_e: IpcMainInvokeEvent, id: string, tail = 500): Promise<string> => {
    checkRef(id)
    const bin = dockerBin()
    if (!bin) throw new Error('The Docker CLI was not found.')
    // containers write to both streams; `docker logs` replays each on its own stream
    const r = await runProc(bin, ['logs', '--tail', String(Math.max(1, Math.min(10000, tail))), '--timestamps', id], { timeout: 20000 })
    if (r.code !== 0) throw new Error(r.stderr.trim() || `docker logs failed (exit ${r.code})`)
    return [r.stdout, r.stderr].filter(Boolean).join('')
  },
  'docker:removeImage': async (_e: IpcMainInvokeEvent, id: string): Promise<void> => {
    checkRef(id)
    await docker(['rmi', id], 60000)
  }
}
