import { describe, expect, it } from 'vitest'
import { completeStatement, expansions, inFormatSpec, requirementAt } from './completion'

describe('completeStatement', () => {
  it('adds the block colon and indents the next line', () => {
    expect(completeStatement('    if x > 1', '    ')).toEqual({ line: '    if x > 1:', nextIndent: '        ' })
    expect(completeStatement('def area', '    ')).toEqual({ line: 'def area():', nextIndent: '    ' })
    expect(completeStatement('else', '    ').line).toBe('else:')
    expect(completeStatement('for x in items:', '    ').nextIndent).toBe('    ')
  })
  it('closes brackets and strings, and keeps the comment', () => {
    expect(completeStatement('print(len(items  # count', '    ')).toEqual({ line: 'print(len(items))  # count', nextIndent: '' })
    expect(completeStatement('    if check(d["a"', '    ').line).toBe('    if check(d["a"]):')
    expect(completeStatement('name = "abc', '  ').line).toBe('name = "abc"')
  })
})

describe('expansions', () => {
  it('lists words starting with the prefix, nearest first, then other buffers', () => {
    const text = 'total_count = 1\ntotal_sum = 2\nprint(tot'
    expect(expansions(text, text.length, 'tot', ['totality = 3', 'total_sum'])).toEqual(['total_sum', 'total_count', 'totality'])
  })
})

describe('inFormatSpec', () => {
  it('is true only in the spec of an f-string field', () => {
    expect(inFormatSpec('x = f"{price:')).toBe(true)
    expect(inFormatSpec('x = f"{price:.2')).toBe(true)
    expect(inFormatSpec('x = f"{price}')).toBe(false)
    expect(inFormatSpec('x = "{price:')).toBe(false)
    expect(inFormatSpec('x = f"{{price:')).toBe(false)
    expect(inFormatSpec('x = f"{a != b')).toBe(false)
  })
})

describe('requirementAt', () => {
  it('tells names from versions', () => {
    expect(requirementAt('requ')).toEqual({ kind: 'name', prefix: 'requ' })
    expect(requirementAt('requests[socks]>=2.3')).toEqual({ kind: 'version', name: 'requests', prefix: '2.3' })
    expect(requirementAt('-r base.txt')).toBeNull()
    expect(requirementAt('# comment')).toBeNull()
  })
})
