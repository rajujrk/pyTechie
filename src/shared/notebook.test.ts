import { describe, expect, it } from 'vitest'
import { parseNotebook, serializeNotebook } from './notebook'

const NB = {
  cells: [
    { cell_type: 'markdown', id: 'm1', metadata: {}, source: ['# Title\n', 'text'] },
    {
      cell_type: 'code',
      id: 'c1',
      metadata: { tags: ['x'] },
      execution_count: 3,
      source: ['import pandas as pd\n', 'df.head()\n'],
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['a\n', 'b\n'] },
        { output_type: 'execute_result', execution_count: 3, metadata: {}, data: { 'text/plain': ['   x\n', '0  1'], 'text/html': ['<table>\n', '</table>'], 'image/png': 'iVBORw0KGgo=' } },
        { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['Traceback (most recent call last)', 'ValueError: bad'] }
      ]
    }
  ],
  metadata: { kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' }, custom: 1 },
  nbformat: 4,
  nbformat_minor: 5
}

describe('notebook format', () => {
  it('round-trips cells, outputs and metadata', () => {
    const a = parseNotebook(JSON.stringify(NB))
    const b = parseNotebook(serializeNotebook(a.cells, a.meta))
    expect(b.cells).toEqual(a.cells)
    expect(a.cells[1].source).toBe('import pandas as pd\ndf.head()\n')
    expect(a.cells[1].metadata).toEqual({ tags: ['x'] })
    expect(b.meta.custom).toBe(1)
  })

  it('writes nbformat 4: line-split sources, whole base64 images, no outputs on markdown', () => {
    const out = JSON.parse(serializeNotebook(parseNotebook(JSON.stringify(NB)).cells, {}))
    expect(out.nbformat).toBe(4)
    expect(out.cells[1].source).toEqual(['import pandas as pd\n', 'df.head()\n'])
    expect(out.cells[1].outputs[1].data['image/png']).toBe('iVBORw0KGgo=')
    expect(out.cells[1].outputs[1].data['text/html']).toEqual(['<table>\n', '</table>'])
    expect(out.cells[0].outputs).toBeUndefined()
  })

  it('gives an empty file one empty code cell and refuses invalid JSON', () => {
    expect(parseNotebook('').cells).toHaveLength(1)
    expect(() => parseNotebook('{"cells": [\n<<<<<<< HEAD')).toThrow()
  })
})
