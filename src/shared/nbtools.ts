import type { NbCell, NbOutput } from './notebook'

/** Text of a cell's outputs (streams, text/plain results, errors) for script / Markdown export. */
function outputText(o: NbOutput): string {
  const any = o as Record<string, unknown>
  if (o.output_type === 'stream') return String(any.text ?? '')
  if (o.output_type === 'error') return `${String(any.ename)}: ${String(any.evalue)}`
  const data = (any.data ?? {}) as Record<string, string>
  return data['text/plain'] ?? ''
}

/** Percent-format script (`# %%` cells, Markdown as comments) — compatible with Jupytext and standard percent-format notebook editors. */
export function toPython(cells: NbCell[]): string {
  return (
    cells
      .map((c) =>
        c.type === 'code'
          ? `# %%\n${c.source.replace(/\n+$/, '')}`
          : `# %% [${c.type}]\n${c.source.replace(/\n+$/, '').split('\n').map((l) => (l ? `# ${l}` : '#')).join('\n')}`
      )
      .join('\n\n') + '\n'
  )
}

/** Markdown document: Markdown cells as they are, code in fenced blocks followed by text outputs. */
export function toMarkdown(cells: NbCell[], language = 'python'): string {
  const parts: string[] = []
  for (const c of cells) {
    if (c.type === 'markdown') parts.push(c.source.replace(/\n+$/, ''))
    else if (c.type === 'code') {
      parts.push('```' + language + '\n' + c.source.replace(/\n+$/, '') + '\n```')
      const out = c.outputs.map(outputText).join('').replace(/\n+$/, '')
      if (out) parts.push('```text\n' + out + '\n```')
    } else parts.push(c.source)
  }
  return parts.join('\n\n') + '\n'
}

export type LineOp = { op: ' ' | '+' | '-'; text: string }

/** Line diff (LCS); fine for cell sources and cell lists, which are short. */
export function diffLines(a: string, b: string): LineOp[] {
  const x = a.split('\n')
  const y = b.split('\n')
  const n = x.length
  const m = y.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const out: LineOp[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ op: ' ', text: x[i] })
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ op: '-', text: x[i++] })
    else out.push({ op: '+', text: y[j++] })
  }
  while (i < n) out.push({ op: '-', text: x[i++] })
  while (j < m) out.push({ op: '+', text: y[j++] })
  return out
}

export type CellChange =
  | { kind: 'same' | 'modified'; before: NbCell; after: NbCell; outputsChanged: boolean }
  | { kind: 'added'; after: NbCell }
  | { kind: 'removed'; before: NbCell }

const outputsKey = (c: NbCell): string => JSON.stringify(c.outputs)

/** Aligns the cells of two notebook versions; removed + added cells at the same place pair up as "modified". */
export function diffCells(before: NbCell[], after: NbCell[]): CellChange[] {
  // one "line" per cell; a cell's newlines are escaped so each cell stays one unit
  const key = (c: NbCell): string => `${c.type}:${JSON.stringify(c.source)}`
  const ops = diffLines(before.map(key).join('\n'), after.map(key).join('\n'))
  const out: CellChange[] = []
  let i = 0
  let j = 0
  for (let k = 0; k < ops.length; ) {
    if (ops[k].op === ' ') {
      out.push({ kind: 'same', before: before[i], after: after[j], outputsChanged: outputsKey(before[i]) !== outputsKey(after[j]) })
      i++
      j++
      k++
      continue
    }
    const removed: NbCell[] = []
    const added: NbCell[] = []
    while (k < ops.length && ops[k].op !== ' ') {
      if (ops[k].op === '-') removed.push(before[i++])
      else added.push(after[j++])
      k++
    }
    const pairs = Math.min(removed.length, added.length)
    for (let p = 0; p < pairs; p++) out.push({ kind: 'modified', before: removed[p], after: added[p], outputsChanged: outputsKey(removed[p]) !== outputsKey(added[p]) })
    for (const c of removed.slice(pairs)) out.push({ kind: 'removed', before: c })
    for (const c of added.slice(pairs)) out.push({ kind: 'added', after: c })
  }
  return out
}
