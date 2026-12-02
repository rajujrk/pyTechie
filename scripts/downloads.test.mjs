import { describe, expect, it } from 'vitest'
import { TARGETS, pickLatest } from './downloads.mjs'

const t = (name) => TARGETS.find((x) => x.name === name)
const f = (path, mtime = 0) => ({ path, mtime })

describe('npm run downloads', () => {
  it('publishes the latest version of the architecture the page offers', () => {
    const files = [f('dist/PyTechie-1.0.0-arm64.dmg'), f('dist/PyTechie-1.2.0-arm64.dmg'), f('dist/PyTechie-1.3.0-x64.dmg'), f('dist/PyTechie-1.10.0-arm64.dmg')]
    expect(pickLatest(files, t('PyTechie.dmg')).path).toBe('dist/PyTechie-1.10.0-arm64.dmg')
    const linux = [f('a/PyTechie-1.0.0-linux-arm64.AppImage'), f('b/PyTechie-1.0.0-linux-x86_64.AppImage'), f('b/PyTechie-1.0.0-linux-amd64.deb')]
    expect(pickLatest(linux, t('PyTechie.AppImage')).path).toBe('b/PyTechie-1.0.0-linux-x86_64.AppImage')
    expect(pickLatest(linux, t('PyTechie.deb')).path).toBe('b/PyTechie-1.0.0-linux-amd64.deb')
  })
  it('takes the Setup program, not the portable zip or other executables, and falls back to another architecture', () => {
    const win = [f('dist/PyTechie-1.0.0-win-x64.zip'), f('dist/win-unpacked/PyTechie.exe'), f('dist/PyTechie-Setup-1.0.0-arm64.exe')]
    expect(pickLatest(win, t('PyTechie-Setup.exe')).path).toBe('dist/PyTechie-Setup-1.0.0-arm64.exe')
    expect(pickLatest([f('dist/PyTechie-1.0.0-arm64-mac.zip')], t('PyTechie.dmg'))).toBeUndefined()
  })
  it('breaks a version tie with the newest file', () => {
    expect(pickLatest([f('x/PyTechie-Setup-1.0.0-x64.exe', 1), f('y/PyTechie-Setup-1.0.0-x64.exe', 2)], t('PyTechie-Setup.exe')).path).toBe('y/PyTechie-Setup-1.0.0-x64.exe')
  })
})
