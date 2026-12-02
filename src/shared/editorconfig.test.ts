import { describe, expect, it } from 'vitest'
import { editorConfigSave, globToRegExp, parseEditorConfig, resolveEditorConfig } from './editorconfig'

describe('globToRegExp', () => {
  const m = (glob: string, path: string): boolean => globToRegExp(glob).test(path)
  it('matches names at any depth, paths from the folder', () => {
    expect(m('*.py', 'a.py')).toBe(true)
    expect(m('*.py', 'pkg/sub/a.py')).toBe(true)
    expect(m('*.py', 'a.pyc')).toBe(false)
    expect(m('src/*.py', 'src/a.py')).toBe(true)
    expect(m('src/*.py', 'src/x/a.py')).toBe(false)
    expect(m('src/**/*.py', 'src/x/y/a.py')).toBe(true)
    expect(m('src/**/*.py', 'src/a.py')).toBe(true)
  })
  it('knows sets, ranges and classes', () => {
    expect(m('*.{js,ts}', 'web/app.ts')).toBe(true)
    expect(m('*.{js,ts}', 'web/app.py')).toBe(false)
    expect(m('file{1..3}.txt', 'file2.txt')).toBe(true)
    expect(m('file{1..3}.txt', 'file4.txt')).toBe(false)
    expect(m('[Mm]akefile', 'Makefile')).toBe(true)
    expect(m('[!a]?.md', 'bx.md')).toBe(true)
    expect(m('[!a]?.md', 'ax.md')).toBe(false)
  })
})

describe('resolveEditorConfig', () => {
  const root = { dir: '/p', text: 'root = true\n\n[*]\nindent_style = space\nindent_size = 4\ntrim_trailing_whitespace = true\n\n[*.md]\ntrim_trailing_whitespace = false\n\n[Makefile]\nindent_style = tab\n' }
  const sub = { dir: '/p/web', text: '[*.js]\nindent_size = 2\n[*]\ninsert_final_newline = true ; a comment\n' }
  it('applies sections top down, nearer files last, and stops at root = true', () => {
    expect(resolveEditorConfig([sub, root, { dir: '/', text: '[*]\nindent_size = 8\n' }], '/p/web/app.js')).toEqual({
      indent_style: 'space', indent_size: '2', tab_width: '2', trim_trailing_whitespace: 'true', insert_final_newline: 'true'
    })
    expect(resolveEditorConfig([root], '/p/README.md').trim_trailing_whitespace).toBe('false')
    expect(resolveEditorConfig([root], '/p/Makefile').indent_style).toBe('tab')
  })
  it('reads root and drops unset', () => {
    expect(parseEditorConfig('root=TRUE\n[*]\nx=1').root).toBe(true)
    expect(resolveEditorConfig([{ dir: '/q', text: '[*]\nindent_size = 4\n[*.py]\nindent_size = unset\n' }], '/q/a.py')).toEqual({})
  })
})

describe('editorConfigSave', () => {
  it('trims trailing whitespace and handles the final newline', () => {
    expect(editorConfigSave('a  \nb\t\nc', { trim_trailing_whitespace: 'true', insert_final_newline: 'true' })).toBe('a\nb\nc\n')
    expect(editorConfigSave('a\r\nb  \r\n', { trim_trailing_whitespace: 'true' })).toBe('a\r\nb\r\n')
    expect(editorConfigSave('a\n\n', { insert_final_newline: 'false' })).toBe('a')
    expect(editorConfigSave('a  ', {})).toBe('a  ')
  })
})
