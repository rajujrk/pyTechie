import { describe, expect, it } from 'vitest'
import { codeContext, DEFAULT_LIVE_TEMPLATES, fits, postfixAt, snippetPreview, surroundSnippet } from './liveTemplates'

const ctxOf = (src: string, row: number): ReturnType<typeof codeContext> => {
  const lines = src.split('\n')
  return codeContext((i) => lines[i] ?? '', row)
}

describe('codeContext', () => {
  const src = 'import os\n\nclass A:\n    size = 1\n\n    def go(self):\n        x = 1\n\n'
  it('tells module level, class body and function body apart', () => {
    expect(ctxOf(src, 0)).toEqual({ top: true, block: null })
    expect(ctxOf(src, 3)).toEqual({ top: false, block: 'class' })
    expect(ctxOf(src, 6)).toEqual({ top: false, block: 'function' })
  })
  it('places an empty line where the code above continues', () => {
    expect(ctxOf('class A:\n', 1)).toEqual({ top: false, block: 'class' })
    expect(ctxOf('x = 1\n', 1)).toEqual({ top: true, block: null })
  })
  it('filters templates by context', () => {
    const prop = DEFAULT_LIVE_TEMPLATES.find((t) => t.abbr === 'prop')!
    const main = DEFAULT_LIVE_TEMPLATES.find((t) => t.abbr === 'main')!
    expect(fits(prop, ctxOf(src, 3))).toBe(true)
    expect(fits(prop, ctxOf(src, 6))).toBe(false)
    expect(fits(main, ctxOf(src, 0))).toBe(true)
    expect(fits(main, ctxOf(src, 6))).toBe(false)
  })
})

describe('postfixAt', () => {
  it('finds the expression before .key', () => {
    expect(postfixAt('    items.fo')).toEqual({ start: 4, expr: 'items', key: 'fo', statementStart: true })
    expect(postfixAt('self.data["a b"][0].')).toMatchObject({ expr: 'self.data["a b"][0]', key: '' })
    expect(postfixAt('x = load(path, mode="r").not')).toMatchObject({ expr: 'load(path, mode="r")', statementStart: false })
  })
  it('ignores numbers, keywords, strings and comments', () => {
    expect(postfixAt('x = 1.')).toBeNull()
    expect(postfixAt('return.')).toBeNull()
    expect(postfixAt('print("Done. Next.')).toBeNull()
    expect(postfixAt('# see items.')).toBeNull()
  })
})

describe('surroundSnippet', () => {
  it('wraps whole lines keeping their indentation and escaping snippet syntax', () => {
    const s = surroundSnippet('if', ['    total = cost["$"]', '', '        nested()'], '    ')
    expect(s).toBe('    if ${1:condition}:\n        total = cost["\\$"]\n\n            nested()$0')
    expect(snippetPreview(s.replace(/\\\$/g, '$'))).toContain('if condition:')
  })
  it('adds the closing block for try / except', () => {
    expect(surroundSnippet('tryexcept', ['go()'], '\t')).toBe('try:\n\tgo()\nexcept ${1:Exception} as ${2:exc}:\n\t${0:raise}')
  })
})
