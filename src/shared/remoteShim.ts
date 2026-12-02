import { splitArgs } from './parse'
import type { RemoteInterpreter } from './types'

/** Where the launcher finds what it mounts: the docker CLI, folders mounted at the same path (the project, the temp
 *  folder, PyTechie's helper scripts) and read-only mounts at a container path (debugpy). */
export interface ShimContext {
  docker: string
  root: string
  mounts: string[]
  readOnly: Array<[host: string, container: string]>
}

/** Where debugpy is mounted in a container; added to PYTHONPATH when debugging. */
export const CONTAINER_DEBUGPY = '/opt/pytechie/debugpy'

const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

const size = (v: string): boolean => /^\d+(\.\d+)?[bkmgBKMG]?$/.test(v)
const network = (v: string): boolean => /^[\w.-]+$/.test(v) && v !== 'host'
// NAME=value only: `-e NAME` alone would copy this machine's value (a secret, say) into the container
const envVar = (v: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=[^\n]*$/.test(v)
/** Run options a project may set: they must not undo the container's isolation (no mounts, no privileges, no host
 *  namespaces or devices): published ports, variables, a named network and resource limits only. */
const RUN_FLAGS: Record<string, (v: string) => boolean> = {
  '-p': (v) => /^[\w.:[\]/-]+$/.test(v),
  '--publish': (v) => /^[\w.:[\]/-]+$/.test(v),
  '-e': envVar,
  '--env': envVar,
  '--network': network,
  '--net': network,
  '-m': size,
  '--memory': size,
  '--shm-size': size,
  '--cpus': (v) => /^\d+(\.\d+)?$/.test(v),
  '--add-host': (v) => /^[\w.-]+:[\w.:[\]-]+$/.test(v),
  '--platform': (v) => /^[\w/.-]+$/.test(v)
}

/** Why run options are refused, or null when they are allowed. */
export function checkRunOptions(text: string): string | null {
  const args = splitArgs(text)
  for (let i = 0; i < args.length; i++) {
    let flag = args[i]
    let value: string | undefined
    const eq = flag.indexOf('=')
    if (flag.startsWith('--') && eq > 0) {
      value = flag.slice(eq + 1)
      flag = flag.slice(0, eq)
    }
    const ok = RUN_FLAGS[flag]
    if (!ok) return `${flag} is not allowed in run options (allowed: ${Object.keys(RUN_FLAGS).join(', ')})`
    value ??= args[++i]
    if (value === undefined || !ok(value)) return `${flag} ${value ?? ''} is not allowed in run options`
  }
  return null
}

/**
 * A `python` launcher (POSIX sh) for a Docker image or Compose service. Arguments pass through unchanged; the
 * project is mounted at the same path, so file paths in arguments, tracebacks and breakpoints need no mapping.
 * Environment: PYTHON* and the plot backend's variables, plus the names in $PYTECHIE_ENV, go into the container;
 * PYTECHIE_RUN=1 adds the run options; PYTECHIE_PUBLISH publishes a port (the debugger's); PYTECHIE_MIRROR mounts a
 * folder at /pytechie-mirror (the image's libraries are copied there for code insight).
 */
export function dockerShim(spec: RemoteInterpreter, ctx: ShimContext): string {
  const compose = spec.type === 'compose'
  const file = compose ? (spec.composeFile?.startsWith('/') ? spec.composeFile : `${ctx.root}/${spec.composeFile ?? 'compose.yaml'}`) : ''
  const head = compose
    ? `${q(ctx.docker)} compose -f ${q(file)} --project-directory ${q(file.replace(/\/[^/]*$/, '') || '/')} run --rm -T`
    : `${q(ctx.docker)} run --rm -i --init`
  const mounts = [...ctx.mounts.map((p) => `${p}:${p}`), ...ctx.readOnly.map(([h, c]) => `${h}:${c}:ro`)].map((m) => `-v ${q(m)}`).join(' ')
  const extra = '${PYTECHIE_PUBLISH:+-p "$PYTECHIE_PUBLISH"} ${PYTECHIE_MIRROR:+-v "$PYTECHIE_MIRROR:/pytechie-mirror"}'
  const target = `${mounts} -w "$PWD" ${q(compose ? spec.service ?? '' : spec.image ?? '')} ${q(spec.python || 'python')} "$@"`
  const runOptions = [...(compose ? ['--service-ports'] : []), ...splitArgs(spec.runOptions ?? '').map(q)].join(' ')
  const where = compose ? `Compose service ${spec.service} (${file})` : `Docker image ${spec.image}`
  return [
    '#!/bin/sh',
    `# PyTechie interpreter: ${spec.python || 'python'} in the ${where.replace(/\n/g, ' ')}`,
    '# Written by PyTechie from the project settings; edits here are replaced.',
    'set -f',
    'fwd=""',
    'for k in PYTHONUNBUFFERED PYTHONIOENCODING PYTHONPATH PYTHONDONTWRITEBYTECODE MPLBACKEND PYTECHIE_PLOT_DIR $PYTECHIE_ENV; do',
    '  case "$k" in ""|*[!A-Za-z0-9_]*) continue ;; esac',
    '  if printenv "$k" >/dev/null 2>&1; then fwd="$fwd -e $k"; fi',
    'done',
    'if [ "$PYTECHIE_RUN" = 1 ]; then',
    `  exec ${head} $fwd ${extra} ${runOptions} ${target}`,
    'fi',
    `exec ${head} $fwd ${extra} ${target}`,
    ''
  ].join('\n')
}
