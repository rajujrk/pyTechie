/** nbformat 4 read/write for the notebook editor. Pure, so the format can be unit-tested. */

export type MimeBundle = Record<string, string>

export type NbOutput =
  | { output_type: 'stream'; name: string; text: string }
  | { output_type: 'display_data' | 'execute_result'; data: MimeBundle; execution_count?: number | null; metadata?: Record<string, unknown> }
  | { output_type: 'error'; ename: string; evalue: string; traceback: string[] }

export interface NbCell {
  id: string
  type: 'code' | 'markdown' | 'raw'
  source: string
  outputs: NbOutput[]
  count: number | null
  metadata?: Record<string, unknown>
}

const newId = (): string => Math.random().toString(36).slice(2, 10)

/** nbformat stores multi-line strings as a list of lines (each keeping its "\n"). */
const joinSrc = (s: unknown): string => (Array.isArray(s) ? s.join('') : String(s ?? ''))
const splitSrc = (s: string): string[] =>
  s
    .split('\n')
    .map((l, i, a) => (i < a.length - 1 ? l + '\n' : l))
    .filter((l, i, a) => !(i === a.length - 1 && l === ''))

/** Throws on invalid JSON, so callers can refuse to edit (and later overwrite) a broken file. */
export function parseNotebook(text: string): { cells: NbCell[]; meta: Record<string, unknown> } {
  const nb = text.trim() ? JSON.parse(text) : { cells: [], metadata: {} }
  const cells: NbCell[] = (nb.cells ?? []).map((c: Record<string, unknown>) => ({
    id: String(c.id ?? newId()),
    type: (c.cell_type as NbCell['type']) ?? 'code',
    source: joinSrc(c.source),
    count: (c.execution_count as number | null) ?? null,
    metadata: (c.metadata as Record<string, unknown>) ?? {},
    outputs: ((c.outputs as Array<Record<string, unknown>>) ?? []).map((o): NbOutput => {
      if (o.output_type === 'stream') return { output_type: 'stream', name: String(o.name), text: joinSrc(o.text) }
      if (o.output_type === 'error') return { output_type: 'error', ename: String(o.ename), evalue: String(o.evalue), traceback: (o.traceback as string[]) ?? [] }
      const data: MimeBundle = {}
      for (const [k, v] of Object.entries((o.data as Record<string, unknown>) ?? {})) data[k] = joinSrc(v)
      return { output_type: o.output_type as 'display_data', data, execution_count: o.execution_count as number | null, metadata: (o.metadata as Record<string, unknown>) ?? {} }
    })
  }))
  if (!cells.length) cells.push({ id: newId(), type: 'code', source: '', outputs: [], count: null })
  return { cells, meta: nb.metadata ?? {} }
}

export function serializeNotebook(cells: NbCell[], meta: Record<string, unknown>): string {
  const output = (o: NbOutput): unknown =>
    o.output_type === 'stream'
      ? { output_type: 'stream', name: o.name, text: splitSrc(o.text) }
      : o.output_type === 'error'
        ? o
        : {
            output_type: o.output_type,
            // base64 images stay one string; text formats (incl. SVG) are split into lines
            data: Object.fromEntries(Object.entries(o.data).map(([k, v]) => [k, k.startsWith('image/') && k !== 'image/svg+xml' ? v : splitSrc(v)])),
            metadata: o.metadata ?? {},
            ...(o.output_type === 'execute_result' ? { execution_count: o.execution_count ?? null } : {})
          }
  const nb = {
    cells: cells.map((c) => ({
      cell_type: c.type,
      id: c.id,
      metadata: c.metadata ?? {},
      source: splitSrc(c.source),
      ...(c.type === 'code' ? { execution_count: c.count, outputs: c.outputs.map(output) } : {})
    })),
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' }, ...meta },
    nbformat: 4,
    nbformat_minor: 5
  }
  return JSON.stringify(nb, null, 1) + '\n'
}
