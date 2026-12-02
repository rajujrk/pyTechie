import { describe, expect, it } from 'vitest'
import { layoutGraph } from './graph'

describe('layoutGraph', () => {
  it('keeps linear history on one lane', () => {
    const rows = layoutGraph([
      { hash: 'c', parents: ['b'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] }
    ])
    expect(rows.map((r) => r.node)).toEqual([0, 0, 0])
    expect(new Set(rows.map((r) => r.color)).size).toBe(1)
  })

  it('opens a lane for the second parent of a merge and closes it at the fork', () => {
    // m merges f (feature) into b; both come from a
    const rows = layoutGraph([
      { hash: 'm', parents: ['b', 'f'] },
      { hash: 'f', parents: ['a'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] }
    ])
    expect(rows[0].node).toBe(0)
    expect(rows[0].segs.filter((s) => s.y1 === 1).map((s) => s.to)).toEqual([0, 1]) // two parent lines
    expect(rows[1].node).toBe(1) // feature commit on its own lane
    expect(rows[2].node).toBe(0)
    // at a, both lanes converge into the node
    expect(rows[3].segs.filter((s) => s.y2 === 1).map((s) => s.from).sort()).toEqual([0, 1])
    expect(rows[3].width).toBe(2)
    expect(rows[1].color).not.toBe(rows[0].color)
  })

  it('reuses freed lanes for unrelated branch tips', () => {
    const rows = layoutGraph([
      { hash: 'x', parents: ['a'] },
      { hash: 'y', parents: ['a'] },
      { hash: 'a', parents: [] },
      { hash: 'z', parents: [] }
    ])
    expect(rows[1].node).toBe(1)
    expect(rows[3].node).toBe(0)
  })
})
