// Runs after `npm install`: rebuilds the native modules (node-pty) for Electron.
// Windows skips it: node-pty ships N-API prebuilds for win32-x64/arm64 that load in Electron as they are, and
// compiling it there needs Visual Studio with the Spectre-mitigated libraries. scripts/dist.mjs skips the same
// rebuild when packaging for Windows.
import { spawnSync } from 'node:child_process'

if (process.platform !== 'win32') {
  const r = spawnSync('electron-builder', ['install-app-deps'], { stdio: 'inherit' })
  process.exit(r.status ?? 1)
}
