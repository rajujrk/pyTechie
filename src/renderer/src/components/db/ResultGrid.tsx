import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatRows, type RowFormat } from '../../../../shared/db'
import { Modal, showMenu, type MenuItem } from '../common'
import { closeModal, openModal } from '../dialogs/Ask'

const ROW = 24
const GUTTER = 46

export interface GridProps {
  columns: Array<{ name: string; type?: string }>
  rows: unknown[][]
  tableName?: string
  editable?: boolean
  rowState?: (r: number) => 'new' | 'deleted' | undefined
  cellEdited?: (r: number, c: number) => boolean
  onEdit?: (r: number, c: number, value: unknown) => void
  onDeleteRows?: (rows: number[]) => void
  /** server-side sorting (table editor); without it the grid sorts what it shows */
  sort?: { col: number; dir: 'asc' | 'desc' } | null
  onSort?: (s: { col: number; dir: 'asc' | 'desc' } | null) => void
}

type Sel = { r1: number; c1: number; r2: number; c2: number }

// undefined = a new row's cell left to the column default; null = SQL NULL
const display = (v: unknown): string => (v === undefined ? '' : v === null ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v))

export function ResultGrid(p: GridProps): JSX.Element {
  const [clientSort, setClientSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null)
  const [sel, setSel] = useState<Sel | null>(null)
  const [editing, setEditing] = useState<{ r: number; c: number; value: string } | null>(null)
  const [widths, setWidths] = useState<number[]>([])
  const [view, setView] = useState({ top: 0, height: 400 })
  const box = useRef<HTMLDivElement>(null)
  const sort = p.onSort ? (p.sort ?? null) : clientSort
  const colKey = p.columns.map((c) => c.name).join('\u0000')

  useEffect(() => {
    // initial widths from the header and the first rows' text
    setWidths(p.columns.map((c, i) => Math.max(70, Math.min(360, 16 + 7.2 * Math.max(c.name.length + 2, ...p.rows.slice(0, 60).map((r) => display(r[i]).length))))))
    setSel(null)
    setEditing(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colKey])

  const order = useMemo(() => {
    const idx = p.rows.map((_, i) => i)
    if (!clientSort || p.onSort) return idx
    const { col, dir } = clientSort
    const cmp = (a: unknown, b: unknown): number =>
      a === b ? 0 : a === null || a === undefined ? -1 : b === null || b === undefined ? 1 : typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })
    return idx.sort((a, b) => cmp(p.rows[a][col], p.rows[b][col]) * (dir === 'asc' ? 1 : -1))
  }, [p.rows, clientSort, p.onSort])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const upd = (): void => setView({ top: el.scrollTop, height: el.clientHeight })
    upd()
    el.addEventListener('scroll', upd)
    const ro = new ResizeObserver(upd)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', upd)
      ro.disconnect()
    }
  }, [])

  const norm = (s: Sel): Sel => ({ r1: Math.min(s.r1, s.r2), r2: Math.max(s.r1, s.r2), c1: Math.min(s.c1, s.c2), c2: Math.max(s.c1, s.c2) })
  const selected = (): { rows: number[]; cols: number[] } => {
    if (!sel) return { rows: [], cols: [] }
    const s = norm(sel)
    return { rows: order.slice(s.r1, s.r2 + 1), cols: p.columns.map((_, i) => i).filter((i) => i >= s.c1 && i <= s.c2) }
  }
  const copy = (fmt: RowFormat, wholeRows = false): void => {
    const { rows, cols } = selected()
    if (!rows.length) return
    const useCols = wholeRows ? p.columns.map((_, i) => i) : cols
    const data = rows.map((r) => useCols.map((c) => p.rows[r][c]))
    if (fmt === 'tsv') {
      // plain copy: a single cell is copied raw, a range as tab-separated rows without a header
      const text = rows.length === 1 && useCols.length === 1 ? display(data[0][0]) : formatRows('tsv', [], data).split('\n').slice(1).join('\n')
      return void navigator.clipboard.writeText(text)
    }
    void navigator.clipboard.writeText(formatRows(fmt, useCols.map((c) => p.columns[c].name), data, p.tableName))
  }
  const startEdit = (vi: number, c: number): void => {
    if (!p.editable) return
    const r = order[vi]
    if (p.rowState?.(r) === 'deleted') return
    const v = p.rows[r][c]
    setEditing({ r: vi, c, value: v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v) })
  }
  const commitEdit = (): void => {
    if (!editing) return
    p.onEdit?.(order[editing.r], editing.c, editing.value)
    setEditing(null)
    box.current?.focus()
  }
  const setNull = (): void => {
    const { rows, cols } = selected()
    for (const row of rows) for (const col of cols) p.onEdit?.(row, col, null)
  }
  const viewValue = (r: number, c: number): void => {
    const v = display(p.rows[r][c])
    let text = v
    try {
      text = JSON.stringify(JSON.parse(v), null, 2)
    } catch {
      /* not JSON */
    }
    openModal(
      <Modal title={p.columns[c].name} onClose={closeModal} width={680} footer={<><span className="spacer" /><button className="btn" onClick={() => void navigator.clipboard.writeText(v)}>Copy</button><button className="btn primary" onClick={closeModal}>Close</button></>}>
        <pre className="selectable mono" style={{ maxHeight: '60vh', overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0, fontSize: 12.5 }}>{text}</pre>
      </Modal>
    )
  }

  const menu = (e: React.MouseEvent, vi: number, c: number): void => {
    const s = sel ? norm(sel) : null
    if (!s || vi < s.r1 || vi > s.r2 || c < s.c1 || c > s.c2) setSel({ r1: vi, c1: c, r2: vi, c2: c })
    const r = order[vi]
    const items: MenuItem[] = [
      { label: 'Copy', keys: '⌘C', run: () => copy('tsv') },
      { label: 'Copy Rows as CSV', run: () => copy('csv', true) },
      { label: 'Copy Rows as JSON', run: () => copy('json', true) },
      { label: 'Copy Rows as Markdown', run: () => copy('markdown', true) },
      { label: 'Copy Rows as SQL INSERT', run: () => copy('sql', true) },
      'sep',
      { label: 'View Value…', run: () => viewValue(r, c) }
    ]
    if (p.editable)
      items.push(
        { label: 'Edit', keys: '↩', run: () => startEdit(vi, c) },
        { label: 'Set NULL', keys: '⇧⌘N', run: setNull },
        { label: 'Delete Row(s)', keys: '⌘⌫', run: () => p.onDeleteRows?.(selected().rows) }
      )
    showMenu(e, items)
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (editing || !sel || !p.rows.length) return
    const n = p.rows.length
    const move = (dr: number, dc: number): void => {
      e.preventDefault()
      const r = Math.max(0, Math.min(n - 1, sel.r2 + dr))
      const c = Math.max(0, Math.min(p.columns.length - 1, sel.c2 + dc))
      setSel(e.shiftKey && e.key !== 'Tab' ? { ...sel, r2: r, c2: c } : { r1: r, c1: c, r2: r, c2: c })
      const el = box.current
      if (el) {
        if ((r + 2) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (r + 2) * ROW - el.clientHeight
        if ((r + 1) * ROW < el.scrollTop + ROW) el.scrollTop = r * ROW
      }
    }
    const k = e.key.toLowerCase()
    if (e.key === 'ArrowDown') move(1, 0)
    else if (e.key === 'ArrowUp') move(-1, 0)
    else if (e.key === 'ArrowLeft') move(0, -1)
    else if (e.key === 'ArrowRight') move(0, 1)
    else if (e.key === 'Tab') move(0, e.shiftKey ? -1 : 1)
    else if ((e.key === 'Enter' || e.key === 'F2') && p.editable) {
      e.preventDefault()
      startEdit(sel.r2, sel.c2)
    } else if (k === 'c' && e.metaKey) {
      e.preventDefault()
      copy('tsv')
    } else if (k === 'a' && e.metaKey) {
      e.preventDefault()
      setSel({ r1: 0, c1: 0, r2: n - 1, c2: p.columns.length - 1 })
    } else if (e.key === 'Backspace' && e.metaKey && p.editable) {
      e.preventDefault()
      p.onDeleteRows?.(selected().rows)
    } else if (k === 'n' && e.metaKey && e.shiftKey && p.editable) {
      e.preventDefault()
      setNull()
    }
  }

  const resize = (i: number, startX: number): void => {
    const start = widths[i]
    const mv = (ev: MouseEvent): void => setWidths((w) => w.map((x, j) => (j === i ? Math.max(48, start + ev.clientX - startX) : x)))
    const up = (): void => {
      window.removeEventListener('mousemove', mv)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', mv)
    window.addEventListener('mouseup', up)
  }
  const clickHeader = (i: number): void => {
    const next = !sort || sort.col !== i ? { col: i, dir: 'asc' as const } : sort.dir === 'asc' ? { col: i, dir: 'desc' as const } : null
    if (p.onSort) p.onSort(next)
    else setClientSort(next)
  }

  const total = GUTTER + widths.reduce((a, b) => a + b, 0)
  const first = Math.max(0, Math.floor(view.top / ROW) - 8)
  const last = Math.min(order.length, Math.ceil((view.top + view.height) / ROW) + 8)
  const s = sel ? norm(sel) : null
  const body = []
  for (let vi = first; vi < last; vi++) {
    const r = order[vi]
    const state = p.rowState?.(r)
    body.push(
      <div key={r} className={`dbgrid-row${state ? ` ${state}` : ''}`} style={{ top: (vi + 1) * ROW, width: total }}>
        <div className="dbgrid-num" style={{ width: GUTTER }} onMouseDown={(e) => { e.preventDefault(); box.current?.focus(); setSel(e.shiftKey && sel ? { ...sel, r2: vi, c2: p.columns.length - 1 } : { r1: vi, c1: 0, r2: vi, c2: p.columns.length - 1 }) }}>
          {state === 'new' ? '+' : r + 1}
        </div>
        {p.columns.map((_, c) => {
          const v = p.rows[r][c]
          if (editing && editing.r === vi && editing.c === c)
            return (
              <div key={c} className="dbgrid-cell editing" style={{ width: widths[c] }}>
                <input
                  autoFocus
                  value={editing.value}
                  onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                  onBlur={commitEdit}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') { e.preventDefault(); commitEdit() }
                    else if (e.key === 'Escape') { e.preventDefault(); setEditing(null); box.current?.focus() }
                  }}
                />
              </div>
            )
          const isSel = s && vi >= s.r1 && vi <= s.r2 && c >= s.c1 && c <= s.c2
          return (
            <div
              key={c}
              className={`dbgrid-cell${isSel ? ' sel' : ''}${v === null ? ' null' : v === undefined ? ' default' : typeof v === 'number' ? ' num' : ''}${p.cellEdited?.(r, c) ? ' edited' : ''}`}
              style={{ width: widths[c] }}
              title={typeof v === 'string' && v.length > 40 ? v.slice(0, 500) : undefined}
              onMouseDown={(e) => { if (e.button !== 0) return; box.current?.focus(); setSel(e.shiftKey && sel ? { ...sel, r2: vi, c2: c } : { r1: vi, c1: c, r2: vi, c2: c }) }}
              onDoubleClick={() => (p.editable ? startEdit(vi, c) : viewValue(r, c))}
              onContextMenu={(e) => menu(e, vi, c)}
            >
              {display(v)}
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <div className="dbgrid" ref={box} tabIndex={0} onKeyDown={onKey}>
      <div style={{ height: (order.length + 1) * ROW, width: total, position: 'relative' }}>
        <div className="dbgrid-head" style={{ width: total }}>
          <div className="dbgrid-num" style={{ width: GUTTER }} onClick={() => setSel(p.rows.length ? { r1: 0, c1: 0, r2: p.rows.length - 1, c2: p.columns.length - 1 } : null)} />
          {p.columns.map((c, i) => (
            <div key={i} className="dbgrid-hcell" style={{ width: widths[i] }} onClick={() => clickHeader(i)} title={c.type ? `${c.name} · ${c.type}` : c.name}>
              <span className="ellipsis">{c.name}</span>
              {sort?.col === i && <span className="faint">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
              {c.type && <span className="type ellipsis">{c.type}</span>}
              <span className="grip" onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); resize(i, e.clientX) }} onClick={(e) => e.stopPropagation()} />
            </div>
          ))}
        </div>
        {body}
      </div>
    </div>
  )
}
