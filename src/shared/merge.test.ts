import { describe, expect, it } from 'vitest'
import { parseConflicts, resolveAll, resolveConflict, minimalEdit } from './merge'

const TEXT = ['a', '<<<<<<< HEAD', 'ours 1', 'ours 2', '=======', 'theirs', '>>>>>>> feature', 'b', '<<<<<<< HEAD', '||||||| base', 'old', '=======', '>>>>>>> feature', 'c'].join('\n')

describe('merge conflicts', () => {
  it('finds blocks with labels, sides and an optional base', () => {
    const [one, two] = parseConflicts(TEXT)
    expect(one).toMatchObject({ startLine: 2, endLine: 7, ours: 'ours 1\nours 2', theirs: 'theirs', base: null, oursLabel: 'HEAD', theirsLabel: 'feature' })
    expect(two).toMatchObject({ startLine: 9, endLine: 13, ours: '', base: 'old', theirs: '' })
  })
  it('resolves one block, keeping the other', () => {
    const t = resolveConflict(TEXT, 0, 'both')
    expect(t.split('\n').slice(0, 5)).toEqual(['a', 'ours 1', 'ours 2', 'theirs', 'b'])
    expect(parseConflicts(t)).toHaveLength(1)
  })
  it('removes the lines of an empty side and resolves everything', () => {
    expect(resolveAll(TEXT, 'theirs')).toBe(['a', 'theirs', 'b', 'c'].join('\n'))
    expect(resolveAll(TEXT, 'ours')).toBe(['a', 'ours 1', 'ours 2', 'b', 'c'].join('\n'))
  })
  it('ignores an unterminated block', () => {
    expect(parseConflicts('<<<<<<< HEAD\nx\n=======\ny\n')).toEqual([])
  })
})

describe('minimalEdit', () => {
  const apply = (a: string, e: { start: number; end: number; text: string }): string => a.slice(0, e.start) + e.text + a.slice(e.end)
  it('replaces only the changed middle', () => {
    const a = 'def f(x):\n    return x * 2\n'
    const b = 'def f(x):\n    y = x * 2\n    return y\n'
    const e = minimalEdit(a, b)
    expect(apply(a, e)).toBe(b)
    expect(e.start).toBe(14)
  })
  it('handles identical, inserted and deleted text', () => {
    expect(minimalEdit('abc', 'abc')).toEqual({ start: 3, end: 3, text: '' })
    expect(apply('ac', minimalEdit('ac', 'abc'))).toBe('abc')
    expect(apply('aaa', minimalEdit('aaa', 'aa'))).toBe('aa')
    expect(apply('', minimalEdit('', 'x'))).toBe('x')
  })
  it('never splits a surrogate pair', () => {
    const a = 'x = "😀"', b = 'x = "😃"'
    const e = minimalEdit(a, b)
    expect(apply(a, e)).toBe(b)
    expect(e.text).toBe('😃')
  })
})
