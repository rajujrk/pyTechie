/** Commit-graph lane layout for the Git Log (pure, so it is unit-tested). */

export interface GraphSeg {
  /** lane index at the start / end of the segment */
  from: number
  to: number
  /** vertical span: 0 = row top, 1 = node centre, 2 = row bottom */
  y1: 0 | 1
  y2: 1 | 2
  color: number
}

export interface GraphRow {
  node: number
  color: number
  segs: GraphSeg[]
  /** number of lanes used by this row (for the column width) */
  width: number
}

/**
 * Lanes hold the hash each line is waiting for. A commit lands on the lane that expects it (or a
 * free one); its first parent continues that lane, further parents open new lanes. Lanes never move,
 * so lines that pass through a row are vertical and only merges/forks are diagonal.
 */
export function layoutGraph(commits: ReadonlyArray<{ hash: string; parents: readonly string[] }>): GraphRow[] {
  let lanes: Array<string | null> = []
  let colors: number[] = []
  let next = 0
  const rows: GraphRow[] = []
  const free = (arr: Array<string | null>, after = -1): number => {
    for (let i = after + 1; i < arr.length; i++) if (arr[i] === null) return i
    for (let i = 0; i <= after && i < arr.length; i++) if (arr[i] === null) return i
    return arr.length
  }
  for (const c of commits) {
    const segs: GraphSeg[] = []
    let idx = lanes.indexOf(c.hash)
    const color = idx >= 0 ? colors[idx] : next++
    if (idx < 0) idx = free(lanes)
    lanes.forEach((h, i) => {
      if (h === c.hash) segs.push({ from: i, to: idx, y1: 0, y2: 1, color: colors[i] })
      else if (h !== null) segs.push({ from: i, to: i, y1: 0, y2: 2, color: colors[i] })
    })
    const after = lanes.map((h) => (h === c.hash ? null : h))
    const afterColors = colors.slice()
    c.parents.forEach((p, n) => {
      // the first parent always continues the commit's own lane (keeps the mainline straight); if
      // another lane already waits for it, both lanes converge where the parent appears
      let e = n === 0 ? idx : after.indexOf(p)
      if (n === 0 || e < 0) {
        if (n > 0) e = free(after, idx)
        after[e] = p
        afterColors[e] = n === 0 ? color : next++
      }
      segs.push({ from: idx, to: e, y1: 1, y2: 2, color: afterColors[e] })
    })
    while (after.length && after[after.length - 1] === null) after.pop()
    rows.push({ node: idx, color, segs, width: Math.max(lanes.length, after.length, idx + 1) })
    lanes = after
    colors = afterColors.slice(0, after.length)
  }
  return rows
}
