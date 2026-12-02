import { describe, expect, it } from 'vitest'
import { envBinDir, envExe, envPython, prefixOf, shellArgv, slash, slashDeep, terminalShell } from './platform'

describe('platform helpers', () => {
  it('finds venv executables where each platform puts them', () => {
    expect(envBinDir('/p/.venv', false)).toBe('/p/.venv/bin')
    expect(envExe('/p/.venv', 'ruff', false)).toBe('/p/.venv/bin/ruff')
    expect(envPython('/p/.venv', false)).toBe('/p/.venv/bin/python')
    expect(envExe('C:/p/.venv', 'ruff', true)).toMatch(/Scripts[\\/]ruff\.exe$/)
    expect(envPython('C:/no/such/env', true)).toMatch(/Scripts[\\/]python\.exe$/)
  })
  it('finds the prefix of an interpreter', () => {
    expect(prefixOf('/p/.venv/bin/python', false)).toBe('/p/.venv')
    expect(prefixOf('/usr/bin/python3', false)).toBe('/usr')
    expect(prefixOf('C:\\p\\.venv\\Scripts\\python.exe', true)).toBe('C:\\p\\.venv')
    expect(prefixOf('C:\\Miniconda3\\python.exe', true)).toBe('C:\\Miniconda3')
  })
  it('runs a command line in the platform shell', () => {
    expect(shellArgv('ruff check .', { SHELL: '/bin/zsh' }, false)).toEqual({ cmd: '/bin/zsh', args: ['-lc', 'ruff check .'] })
    expect(shellArgv('ruff check .', {}, false)).toEqual({ cmd: '/bin/sh', args: ['-lc', 'ruff check .'] })
    expect(shellArgv('ruff check .', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, true)).toEqual({ cmd: 'C:\\Windows\\system32\\cmd.exe', args: ['/d', '/s', '/c', 'ruff check .'] })
    expect(terminalShell({}, true).cmd).toBe('powershell.exe')
  })
  it('gives the renderer forward-slash paths, leaving everything else alone', () => {
    expect(slash('C:\\Users\\me\\proj\\main.py')).toBe('C:/Users/me/proj/main.py')
    expect(slash('\\\\server\\share\\x')).toBe('//server/share/x')
    expect(slash('/Users/me/proj')).toBe('/Users/me/proj')
    expect(slash('a\\b is not a path')).toBe('a\\b is not a path')
    const r = slashDeep({ root: 'C:\\p', hits: [{ path: 'C:\\p\\a.py', text: 'x = "C:\\\\temp"' }], content: 'C:\\p\nsecond line', n: 3 })
    expect(r).toEqual({ root: 'C:/p', hits: [{ path: 'C:/p/a.py', text: 'x = "C:\\\\temp"' }], content: 'C:\\p\nsecond line', n: 3 })
  })
})
