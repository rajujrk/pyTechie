import { ChevronLeft, ChevronRight, RefreshCw, Sigma, Table2, ArrowUpDown, ChartLine } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { getKernel } from '../services/kernel'
import { debugTable } from '../services/run'
import { errorText, useStore, type Tab } from '../store'

type TableData = { columns: string[]; dtypes: string[]; rows: string[][]; total: number; stats: Record<string, Record<string, string>> | null }

const PAGE = 200
const isNum = (s: string): boolean => s !== '' && !isNaN(Number(s))

export function TableView({ tab }: { tab: Tab }): JSX.Element {
  // a console / notebook variable (kernel), or an expression in the paused debugger (debug)
  const { kernel: kernelId, name, debug } = tab.data as { kernel?: string; name: string; debug?: { expr: string } }
  const frame = useStore((s) => (debug ? s.debug.activeFrame : undefined))
  const [data, setData] = useState<TableData | null>(null)
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  const [stats, setStats] = useState(false)
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [filter, setFilter] = useState('')
  const [chart, setChart] = useState(false)

  const load = async (off = offset): Promise<void> => {
    const k = kernelId ? getKernel(kernelId) : undefined
    if (!debug && !k) return setError('The kernel for this variable is no longer running.')
    try {
      setData(debug ? await debugTable(debug.expr, off, PAGE) : await k!.table(name, off, PAGE))
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }
  useEffect(() => {
    void load(offset)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset, kernelId, name, frame])

  const rows = useMemo(() => {
    if (!data) return []
    let r = data.rows
    if (filter) {
      const f = filter.toLowerCase()
      r = r.filter((row) => row.some((c) => c.toLowerCase().includes(f)))
    }
    if (sort) {
      const i = sort.col + 1
      r = [...r].sort((a, b) => {
        const x = a[i], y = b[i]
        const c = isNum(x) && isNum(y) ? Number(x) - Number(y) : x.localeCompare(y)
        return c * sort.dir
      })
    }
    return r
  }, [data, sort, filter])

  return (
    <div className="col grow" style={{ gap: 0, height: '100%' }}>
      <div className="diff-head">
        <Table2 size={14} className="info" />
        <span className="mono" style={{ fontWeight: 600 }}>{name}</span>
        {data && <span className="faint">{data.total.toLocaleString()} rows × {data.columns.length} columns</span>}
        <span className="spacer" />
        <input className="input" placeholder="Filter page…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 180, height: 24 }} />
        <button className={`icon-btn sm${chart ? ' active' : ''}`} title="Chart view" onClick={() => setChart(!chart)}><ChartLine size={14} /></button>
        {data?.stats && (
          <button className={`icon-btn sm${stats ? ' active' : ''}`} title="Column statistics" onClick={() => setStats(!stats)}>
            <Sigma size={14} />
          </button>
        )}
        <button className="icon-btn sm" title="Refresh" onClick={() => void load()}><RefreshCw size={13} /></button>
        <button className="icon-btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}><ChevronLeft size={14} /></button>
        <span className="faint" style={{ fontSize: 12 }}>{data ? `${offset + 1}–${Math.min(offset + PAGE, data.total)}` : ''}</span>
        <button className="icon-btn sm" disabled={!data || offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}><ChevronRight size={14} /></button>
      </div>
      {error && <div className="banner">{error}</div>}
      {data && chart && <TableChart columns={data.columns} rows={rows} />}
      <div className="grow" style={{ overflow: 'auto', display: chart ? 'none' : undefined }}>
        {data && stats && data.stats ? (
          <table className="datagrid">
            <thead>
              <tr>
                <th className="idx">stat</th>
                {Object.keys(data.stats).map((c) => <th key={c}>{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {Object.keys(Object.values(data.stats)[0] ?? {}).map((stat) => (
                <tr key={stat}>
                  <td className="idx">{stat}</td>
                  {Object.keys(data.stats!).map((c) => {
                    const v = data.stats![c][stat] ?? ''
                    return <td key={c} className={isNum(v) ? 'num' : ''}>{v}</td>
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        ) : data ? (
          <table className="datagrid">
            <thead>
              <tr>
                <th className="idx">#</th>
                {data.columns.map((c, i) => (
                  <th key={i} style={{ cursor: 'pointer' }} onClick={() => setSort(sort?.col === i ? (sort.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 })}>
                    <span className="row" style={{ gap: 4 }}>
                      {c}
                      {sort?.col === i ? (sort.dir === 1 ? '▲' : '▼') : <ArrowUpDown size={10} className="faint" />}
                    </span>
                    <span className="dtype">{data.dtypes[i]}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  <td className="idx">{r[0]}</td>
                  {r.slice(1).map((v, ci) => (
                    <td key={ci} className={isNum(v) ? 'num' : ''} title={v}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          !error && <div className="empty">Loading…</div>
        )}
      </div>
    </div>
  )
}

const PALETTE = ['#3dd6b5', '#8b7cf6', '#e9b44c', '#5aa7ff', '#f0616d', '#4fc38a', '#f28cd1']

/** Line / bar / scatter chart of the rows on screen (rows[r][0] is the index, column i is rows[r][i + 1]). */
function TableChart({ columns, rows }: { columns: string[]; rows: string[][] }): JSX.Element {
  const numeric = columns.filter((_, i) => rows.length > 0 && rows.slice(0, 50).every((r) => r[i + 1] === '' || isNum(r[i + 1])))
  const [kind, setKind] = useState<'line' | 'bar' | 'scatter'>('line')
  const [x, setX] = useState('__index__')
  const [ys, setYs] = useState<string[]>(() => numeric.slice(0, 2))
  const data = rows.slice(0, kind === 'bar' ? 120 : 2000)
  const xVals = data.map((r, i) => (x === '__index__' ? (isNum(r[0]) ? Number(r[0]) : i) : Number(r[columns.indexOf(x) + 1])))
  const xNumeric = x === '__index__' || numeric.includes(x)
  const series = ys.filter((y) => numeric.includes(y)).map((y) => ({ name: y, vals: data.map((r) => Number(r[columns.indexOf(y) + 1])) }))
  const W = 900, H = 340, L = 56, R = 16, T = 16, B = 34
  const finite = (v: number[]): number[] => v.filter((n) => Number.isFinite(n))
  const allY = finite(series.flatMap((s) => s.vals))
  let [y0, y1] = allY.length ? [Math.min(...allY), Math.max(...allY)] : [0, 1]
  if (kind === 'bar') y0 = Math.min(0, y0)
  if (y0 === y1) [y0, y1] = [y0 - 1, y1 + 1]
  const xs = finite(xVals)
  const [x0, x1] = xNumeric && xs.length ? [Math.min(...xs), Math.max(...xs) === Math.min(...xs) ? Math.min(...xs) + 1 : Math.max(...xs)] : [0, Math.max(1, data.length - 1)]
  const px = (v: number, i: number): number => L + ((xNumeric ? v - x0 : i) / ((xNumeric ? x1 - x0 : data.length - 1) || 1)) * (W - L - R)
  const py = (v: number): number => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B)
  const ticks = Array.from({ length: 5 }, (_, i) => y0 + ((y1 - y0) * i) / 4)
  const fmt = (n: number): string => (Math.abs(n) >= 1e4 || (Math.abs(n) < 1e-2 && n !== 0) ? n.toExponential(1) : Number(n.toFixed(2)).toString())
  const bw = ((W - L - R) / Math.max(1, data.length)) / Math.max(1, series.length)
  return (
    <div className="table-chart">
      <div className="row" style={{ gap: 8, padding: '6px 10px', flexWrap: 'wrap' }}>
        <select className="input slim" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} title="Chart type">
          <option value="line">Line</option>
          <option value="bar">Bar</option>
          <option value="scatter">Scatter</option>
        </select>
        <span className="faint" style={{ fontSize: 12 }}>X</span>
        <select className="input slim" value={x} onChange={(e) => setX(e.target.value)} title="X axis">
          <option value="__index__">index</option>
          {columns.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <span className="faint" style={{ fontSize: 12 }}>Y</span>
        {numeric.map((c, i) => (
          <label key={c} className="check row" style={{ gap: 4, fontSize: 12 }}>
            <input type="checkbox" checked={ys.includes(c)} onChange={(e) => setYs(e.target.checked ? [...ys, c] : ys.filter((v) => v !== c))} />
            <span style={{ color: ys.includes(c) ? PALETTE[ys.indexOf(c) % PALETTE.length] : undefined }}>{c}</span>
            {i === numeric.length - 1 ? null : null}
          </label>
        ))}
        {!numeric.length && <span className="faint" style={{ fontSize: 12 }}>No numeric columns on this page</span>}
        <span className="spacer" />
        <span className="faint" style={{ fontSize: 11.5 }}>{data.length} rows plotted</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="table-chart-svg" role="img" aria-label={`${kind} chart of ${series.map((s) => s.name).join(', ')}`}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={py(t)} y2={py(t)} className="grid" />
            <text x={L - 6} y={py(t) + 4} textAnchor="end" className="tick">{fmt(t)}</text>
          </g>
        ))}
        <text x={L} y={H - 10} className="tick">{xNumeric ? fmt(x0) : ''}</text>
        <text x={W - R} y={H - 10} textAnchor="end" className="tick">{xNumeric ? fmt(x1) : ''}</text>
        <text x={(W + L) / 2} y={H - 10} textAnchor="middle" className="tick">{x === '__index__' ? 'index' : x}</text>
        {series.map((s, si) => {
          const color = PALETTE[ys.indexOf(s.name) % PALETTE.length]
          if (kind === 'line') {
            const pts = s.vals.map((v, i) => (Number.isFinite(v) && Number.isFinite(xVals[i]) ? `${px(xVals[i], i)},${py(v)}` : null)).filter(Boolean)
            return <polyline key={s.name} points={pts.join(' ')} fill="none" stroke={color} strokeWidth={1.8} />
          }
          if (kind === 'scatter') return <g key={s.name}>{s.vals.map((v, i) => (Number.isFinite(v) ? <circle key={i} cx={px(xVals[i], i)} cy={py(v)} r={2.6} fill={color} opacity={0.8} /> : null))}</g>
          return <g key={s.name}>{s.vals.map((v, i) => (Number.isFinite(v) ? <rect key={i} x={L + (i * (W - L - R)) / Math.max(1, data.length) + si * bw} y={Math.min(py(v), py(0))} width={Math.max(1, bw - 1)} height={Math.abs(py(v) - py(0))} fill={color} /> : null))}</g>
        })}
      </svg>
    </div>
  )
}
