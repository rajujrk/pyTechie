// Packages PyTechie with electron-builder.
//   npm run dist                 the current OS (macOS → mac, Windows → win, Linux → linux)
//   npm run dist:mac | dist:win | dist:linux
// Extra arguments go to electron-builder, e.g. `npm run dist:linux -- --arm64` or `node scripts/dist.mjs mac zip --x64`.
// Native modules (node-pty) are built for the OS the build runs on, so build each OS on that OS (or in CI).
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'

const host = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const known = new Set(['mac', 'win', 'linux'])
const target = known.has(process.argv[2]) ? process.argv[2] : host
const extra = process.argv.slice(known.has(process.argv[2]) ? 3 : 2)
if (!target) {
  console.error(`Unsupported platform ${process.platform}; pass mac, win or linux.`)
  process.exit(1)
}
if (target !== host) console.warn(`Building for ${target} on ${host}: native modules come from prebuilds only; build on ${target} (or in CI) for a release.\n`)

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) process.exit(r.status ?? 1)
}

// macOS: a copy still running from dist/ (its kernels and workers run scripts inside the bundle) would block the
// overwrite, so stop it first. Only one package is kept: earlier build folders are cleared.
if (process.platform === 'darwin') {
  const pattern = 'dist/mac-.*/PyTechie.app/Contents/'
  const running = () => spawnSync('pgrep', ['-f', pattern]).status === 0
  if (running()) {
    console.log('Stopping the running packaged PyTechie…')
    spawnSync('pkill', ['-TERM', '-f', pattern])
    for (let i = 0; i < 20 && running(); i++) spawnSync('sleep', ['0.5'])
    spawnSync('pkill', ['-KILL', '-f', pattern])
  }
}
rmSync('dist', { recursive: true, force: true })
rmSync('dist-phase2', { recursive: true, force: true })

run('npx', ['electron-vite', 'build'])
// macOS keeps its one local build at dist/mac-arm64 unless an architecture is given
const defaults = target === 'mac' && !extra.some((a) => a === '--x64' || a === '--universal' || a === '--arm64') ? ['--arm64'] : []
// Windows packages node-pty's N-API prebuilds as they are (see scripts/postinstall.mjs), so no compiler is needed
if (target === 'win') defaults.push('-c.npmRebuild=false')
run('npx', ['electron-builder', `--${target}`, ...extra, ...defaults, ...(extra.includes('--publish') ? [] : ['--publish', 'never'])])
