import { describe, expect, it } from 'vitest'
import type { NbCell } from './notebook'
import { diffCells, diffLines, toMarkdown, toPython } from './nbtools'

const cell = (type: NbCell['type'], source: string, outputs: NbCell['outputs'] = []): NbCell => ({ id: source, type, source, outputs, count: null })

describe('notebook export', () => {
  const cells = [cell('markdown', '# Title\n\ntext'), cell('code', 'x = 1\nprint(x)', [{ output_type: 'stream', name: 'stdout', text: '1\n' } as NbCell['outputs'][number]])]
  it('writes a percent-format script', () => {
    expect(toPython(cells)).toBe('# %% [markdown]\n# # Title\n#\n# text\n\n# %%\nx = 1\nprint(x)\n')
  })
  it('writes Markdown with fenced code and outputs', () => {
    expect(toMarkdown(cells)).toBe('# Title\n\ntext\n\n```python\nx = 1\nprint(x)\n```\n\n```text\n1\n```\n')
  })
})

describe('notebook diff', () => {
  it('diffs lines', () => {
    expect(diffLines('a\nb\nc', 'a\nc\nd').map((o) => o.op + o.text)).toEqual([' a', '-b', ' c', '+d'])
  })
  it('aligns cells: same, modified, added, removed, output changes', () => {
    const a = [cell('code', 'import x'), cell('code', 'y = 1', [{ output_type: 'stream', name: 'stdout', text: 'old' } as NbCell['outputs'][number]]), cell('code', 'old cell'), cell('markdown', 'gone')]
    const b = [cell('code', 'import x'), cell('code', 'y = 1'), cell('code', 'new cell'), cell('code', 'extra')]
    const kinds = diffCells(a, b).map((c) => c.kind + ('outputsChanged' in c && c.outputsChanged ? '*' : ''))
    expect(kinds).toEqual(['same', 'same*', 'modified', 'modified'])
    expect(diffCells([cell('code', 'a')], [cell('code', 'a'), cell('code', 'b')]).map((c) => c.kind)).toEqual(['same', 'added'])
    expect(diffCells([cell('code', 'a\nmultiline'), cell('code', 'b')], [cell('code', 'b')]).map((c) => c.kind)).toEqual(['removed', 'same'])
  })
})
