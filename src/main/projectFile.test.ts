import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { pmlPath, projectRootOf, readPml, updatePml, writePml } from './projectFile'

const project = (): string => {
  const root = join(mkdtempSync(join(tmpdir(), 'pml-')), 'shop')
  mkdirSync(root)
  return root
}

describe('project file (.pml)', () => {
  it('is named after the folder and round-trips YAML', () => {
    const root = project()
    expect(pmlPath(root)).toBe(join(root, 'shop.pml'))
    writePml(root, { packageIndex: { url: 'https://example.invalid/simple' }, sourceRoots: ['src'] })
    const text = readFileSync(join(root, 'shop.pml'), 'utf8')
    expect(text).toContain('pytechie: 1')
    expect(text).toContain('url: https://example.invalid/simple')
    expect(readPml(root).doc).toMatchObject({ name: 'shop', packageIndex: { url: 'https://example.invalid/simple' }, sourceRoots: ['src'] })
  })
  it('updates keys without dropping others, and drops undefined ones', () => {
    const root = project()
    writePml(root, { dataSources: [{ id: 'a' }], interpreter: '/py' })
    updatePml(root, { interpreter: undefined, runConfigs: [] })
    expect(readPml(root).doc).toEqual({ pytechie: 1, name: 'shop', dataSources: [{ id: 'a' }], runConfigs: [] })
  })
  it('uses an existing .pml with another name, and opens its folder', () => {
    const root = project()
    writeFileSync(join(root, 'renamed.pml'), 'pytechie: 1\n')
    expect(pmlPath(root)).toBe(join(root, 'renamed.pml'))
    expect(projectRootOf(join(root, 'renamed.pml'))).toBe(root)
    expect(projectRootOf(root)).toBe(root)
  })
  it('reports invalid YAML and keeps a backup before overwriting it', () => {
    const root = project()
    writeFileSync(join(root, 'shop.pml'), 'runConfigs: [unclosed\n')
    expect(readPml(root).error).toMatch(/not valid YAML/)
    updatePml(root, { bookmarks: [] })
    expect(readFileSync(join(root, 'shop.pml.bak'), 'utf8')).toBe('runConfigs: [unclosed\n')
    expect(readPml(root).doc).toMatchObject({ bookmarks: [] })
    expect(existsSync(join(root, 'shop.pml.tmp'))).toBe(false)
  })
})
