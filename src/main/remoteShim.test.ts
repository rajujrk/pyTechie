import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkRunOptions, dockerShim } from '../shared/remoteShim'

// a stand-in docker CLI that prints its arguments, one per line
const dir = mkdtempSync(join(tmpdir(), 'pytechie-shim-'))
const fake = join(dir, 'fake docker')
writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n')
chmodSync(fake, 0o755)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function run(script: string, args: string[], env: Record<string, string> = {}): string[] {
  const shim = join(dir, 'python')
  writeFileSync(shim, script)
  chmodSync(shim, 0o755)
  return execFileSync(shim, args, { cwd: dir, env: { PATH: process.env.PATH ?? '', ...env } }).toString().trimEnd().split('\n')
}

const ctx = { docker: fake, root: "/work/it's here", mounts: ["/work/it's here", '/tmp/x'], readOnly: [['/opt/dbg pkg', '/opt/pytechie/debugpy'] as [string, string]] }

// the launcher is a POSIX shell script; Docker / SSH interpreters are not offered on Windows
describe.skipIf(process.platform === 'win32')('dockerShim', () => {
  it('passes arguments through and mounts the project at the same path', () => {
    const out = run(dockerShim({ id: 'a', type: 'docker', image: 'python:3.12-slim', python: 'python3', runOptions: '-p 8000:8000' }, ctx), ['-c', 'print("a b")', "it's"], { PYTHONPATH: '/x' })
    expect(out).toEqual([
      'run', '--rm', '-i', '--init', '-e', 'PYTHONPATH',
      '-v', "/work/it's here:/work/it's here", '-v', '/tmp/x:/tmp/x', '-v', '/opt/dbg pkg:/opt/pytechie/debugpy:ro',
      '-w', expect.stringContaining('pytechie-shim-'), 'python:3.12-slim', 'python3', '-c', 'print("a b")', "it's"
    ])
  })

  it('forwards the named variables, adds run options, the debugger port and the library mirror on request', () => {
    const spec = { id: 'a', type: 'docker' as const, image: 'img', python: 'python', runOptions: '-p 8000:8000 --network "my net"' }
    const out = run(dockerShim(spec, ctx), ['x.py'], { PYTECHIE_ENV: 'DEBUG bad;name *', DEBUG: '1', PYTECHIE_RUN: '1', PYTECHIE_PUBLISH: '127.0.0.1:5000:5678', PYTECHIE_MIRROR: '/cache/my libs' })
    expect(out.slice(4, 15)).toEqual(['-e', 'DEBUG', '-p', '127.0.0.1:5000:5678', '-v', '/cache/my libs:/pytechie-mirror', '-p', '8000:8000', '--network', 'my net', '-v'])
    // without PYTECHIE_RUN (package listing, the console) the run options stay out
    expect(run(dockerShim(spec, ctx), ['x.py'])).not.toContain('8000:8000')
  })

  it('runs a Compose service with its ports for run configurations', () => {
    const out = run(dockerShim({ id: 'c', type: 'compose', composeFile: 'deploy/compose.yaml', service: 'web', python: 'python' }, ctx), ['m.py'], { PYTECHIE_RUN: '1' })
    expect(out.slice(0, 8)).toEqual(['compose', '-f', "/work/it's here/deploy/compose.yaml", '--project-directory', "/work/it's here/deploy", 'run', '--rm', '-T'])
    expect(out).toContain('--service-ports')
    expect(out.slice(-3)).toEqual(['web', 'python', 'm.py'])
  })
})

describe('keepSourcesOnly', () => {
  it('keeps Python sources and drops compiled modules, other files and links', async () => {
    const { keepSourcesOnly } = await import('./remoteInterp')
    const { existsSync, mkdirSync, symlinkSync } = await import('node:fs')
    const libs = join(dir, 'libs')
    mkdirSync(join(libs, 'pkg', 'sub'), { recursive: true })
    for (const f of ['pkg/__init__.py', 'pkg/types.pyi', 'pkg/py.typed', 'pkg/_speedups.so', 'pkg/sub/evil.dylib', 'pkg/data.json']) writeFileSync(join(libs, f), '')
    symlinkSync('/etc', join(libs, 'pkg', 'escape'))
    keepSourcesOnly(libs)
    const left = ['pkg/__init__.py', 'pkg/types.pyi', 'pkg/py.typed', 'pkg/_speedups.so', 'pkg/sub/evil.dylib', 'pkg/data.json', 'pkg/escape'].filter((f) => existsSync(join(libs, f)))
    expect(left).toEqual(['pkg/__init__.py', 'pkg/types.pyi', 'pkg/py.typed'])
  })
})

describe('checkRunOptions', () => {
  it('allows ports, variables, a named network and limits', () => {
    expect(checkRunOptions('-p 8000:8000 -p 127.0.0.1:5432:5432/tcp -e DEBUG=1 --env=MODE=dev --network backend -m 512m --cpus 1.5')).toBeNull()
    expect(checkRunOptions('')).toBeNull()
  })
  it('refuses what would undo the isolation', () => {
    for (const bad of ['-v /:/host', '--privileged', '--mount type=bind,src=/,dst=/h', '--network host', '--net=host', '--network container:db', '--cap-add SYS_ADMIN', '--device /dev/sda', '--pid host', '--env-file /Users/x/.ssh/id_rsa', '-p', '-e HOME', '--env=AWS_SECRET_ACCESS_KEY', '-e A=1\nB'])
      expect(checkRunOptions(bad), bad).not.toBeNull()
  })
})
