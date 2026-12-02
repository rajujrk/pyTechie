import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Minus, Plus } from 'lucide-react'
import { Modal } from '../common'
import { closeModal } from './Ask'
import { reasonOf, type NewParam, type ParamKind, type Signature, type SigParam } from '../../services/refactor'

type Row = NewParam & { key: number }

const KINDS: Array<[ParamKind, string]> = [
  ['posonly', 'Positional-only'],
  ['normal', 'Positional or keyword'],
  ['varargs', '*args'],
  ['kwonly', 'Keyword-only'],
  ['varkw', '**kwargs']
]
const RANK: Record<ParamKind, number> = { posonly: 0, normal: 1, varargs: 2, kwonly: 3, varkw: 4 }
const byKind = (rows: Row[]): Row[] => rows.map((r, i) => [r, i] as const).sort((a, b) => RANK[a[0].kind] - RANK[b[0].kind] || a[1] - b[1]).map(([r]) => r)

/** The parameter list as Python text (the same shape the helper writes). */
function render(params: SigParam[]): string {
  const hasVar = params.some((p) => p.kind === 'varargs')
  const out: string[] = []
  params.forEach((p, i) => {
    if (p.kind === 'kwonly' && !hasVar && params[i - 1]?.kind !== 'kwonly') out.push('*')
    const ann = p.annotation?.trim()
    const def = p.default?.trim()
    let piece = (p.kind === 'varargs' ? '*' : p.kind === 'varkw' ? '**' : '') + (p.name || '?') + (ann ? `: ${ann}` : '')
    if (def && p.kind !== 'varargs' && p.kind !== 'varkw') piece += (ann ? ' = ' : '=') + def
    out.push(piece)
    if (p.kind === 'posonly' && params[i + 1]?.kind !== 'posonly') out.push('/')
  })
  return out.join(', ')
}

/** Change Signature: rename the function, add / remove / reorder / retype its parameters. */
export function ChangeSignatureDialog({ sig, apply }: { sig: Signature; apply: (name: string, params: NewParam[]) => Promise<void> }): JSX.Element {
  const [name, setName] = useState(sig.name)
  const [rows, setRows] = useState<Row[]>(() => sig.params.map((p, i) => ({ ...p, old: p.name, callValue: null, key: i })))
  const [selKey, setSelKey] = useState<number | null>(rows[0]?.key ?? null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const nextKey = useRef(rows.length)
  const fixedName = !!sig.className || sig.name.startsWith('__')
  const sel = rows.findIndex((r) => r.key === selKey)

  const patch = (key: number, p: Partial<Row>): void => setRows((rs) => (p.kind ? byKind : (x: Row[]) => x)(rs.map((r) => (r.key === key ? { ...r, ...p } : r))))
  const add = (): void => {
    const taken = new Set(rows.map((r) => r.name))
    let n = 1
    while (taken.has(`param${n}`)) n++
    const at = sel >= 0 ? rows[sel] : undefined
    const kind: ParamKind = at && (at.kind === 'kwonly' || at.kind === 'varkw') ? 'kwonly' : at?.kind === 'posonly' ? 'posonly' : 'normal'
    const row: Row = { name: `param${n}`, kind, default: null, annotation: null, old: null, callValue: '', key: nextKey.current++ }
    setRows((rs) => byKind([...rs.slice(0, sel + 1), row, ...rs.slice(sel + 1)]))
    setSelKey(row.key)
  }
  const remove = (): void => {
    if (sel < 0) return
    setRows((rs) => rs.filter((r) => r.key !== selKey))
    setSelKey(rows[sel + 1]?.key ?? rows[sel - 1]?.key ?? null)
  }
  // rows move within their kind; changing the kind is what moves them across
  const canMove = (d: -1 | 1): boolean => sel >= 0 && !!rows[sel + d] && RANK[rows[sel + d].kind] === RANK[rows[sel].kind]
  const move = (d: -1 | 1): void => {
    if (!canMove(d)) return
    setRows((rs) => {
      const out = [...rs]
      ;[out[sel], out[sel + d]] = [out[sel + d], out[sel]]
      return out
    })
  }
  const ok = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const clean = (v: string | null): string | null => v?.trim() || null
      await apply(fixedName ? sig.name : name.trim(), rows.map(({ key: _k, ...r }) => ({ ...r, name: r.name.trim(), default: clean(r.default), annotation: clean(r.annotation), callValue: clean(r.callValue) })))
      closeModal()
    } catch (e) {
      setError(reasonOf(e))
    } finally {
      setBusy(false)
    }
  }
  const preview = `def ${fixedName ? sig.name : name || '?'}(${[sig.self?.name, render(rows)].filter(Boolean).join(', ')})`

  return (
    <Modal
      title={`Change Signature of ${sig.className ? `${sig.className}.` : ''}${sig.name}()`}
      onClose={closeModal}
      width={760}
      footer={
        <>
          {error && <span className="sig-error" role="alert">{error}</span>}
          <span className="spacer" />
          <button className="btn" onClick={closeModal}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void ok()}>{busy ? 'Refactoring…' : 'Refactor'}</button>
        </>
      }
    >
      <div className="col" style={{ gap: 10 }}>
        <label className="row" style={{ gap: 8 }}>
          <span className="faint" style={{ fontSize: 12, width: 90 }}>Name</span>
          <input className="input" title="Function name" value={fixedName ? sig.name : name} disabled={fixedName} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="row" style={{ gap: 2 }}>
          <button className="icon-btn sm" title="Add Parameter" onClick={add}><Plus size={13} /></button>
          <button className="icon-btn sm" title="Remove Parameter" disabled={sel < 0} onClick={remove}><Minus size={13} /></button>
          <button className="icon-btn sm" title="Move Up" disabled={!canMove(-1)} onClick={() => move(-1)}><ArrowUp size={13} /></button>
          <button className="icon-btn sm" title="Move Down" disabled={!canMove(1)} onClick={() => move(1)}><ArrowDown size={13} /></button>
          {sig.self && <span className="faint" style={{ fontSize: 11.5, marginLeft: 8 }}>{sig.self.name} stays first</span>}
        </div>
        <div className="sig-table-wrap">
          <table className="sig-table">
            <colgroup>
              <col style={{ width: '22%' }} />
              <col style={{ width: '17%' }} />
              <col style={{ width: '17%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: 172 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Default value</th>
                <th title="What existing calls pass for a new parameter (or one that loses its default)">Value in existing calls</th>
                <th>Kind</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={r.key === selKey ? 'sel' : ''} onFocusCapture={() => setSelKey(r.key)} onMouseDown={() => setSelKey(r.key)}>
                  <td><input className="input slim" title="Parameter name" value={r.name} onChange={(e) => patch(r.key, { name: e.target.value })} /></td>
                  <td><input className="input slim" title="Parameter type" value={r.annotation ?? ''} placeholder="—" onChange={(e) => patch(r.key, { annotation: e.target.value })} /></td>
                  <td><input className="input slim" title="Default value" value={r.default ?? ''} placeholder="—" disabled={r.kind === 'varargs' || r.kind === 'varkw'} onChange={(e) => patch(r.key, { default: e.target.value })} /></td>
                  <td><input className="input slim" title="Value in existing calls" value={r.callValue ?? ''} placeholder={r.old ? '' : 'required without a default'} disabled={r.kind === 'varargs' || r.kind === 'varkw'} onChange={(e) => patch(r.key, { callValue: e.target.value })} /></td>
                  <td>
                    <select className="input slim" title="Parameter kind" value={r.kind} onChange={(e) => patch(r.key, { kind: e.target.value as ParamKind })}>
                      {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={5} className="faint" style={{ padding: 10 }}>No parameters</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="sig-preview" title="Signature preview">{preview}</div>
      </div>
    </Modal>
  )
}
