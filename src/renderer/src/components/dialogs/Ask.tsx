import { useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { Modal } from '../common'

/** One-off modal host: tool windows render their own dialogs without adding a global DialogType. */
const useModalStore = create<{ node: ReactNode | null }>(() => ({ node: null }))
export const openModal = (node: ReactNode): void => useModalStore.setState({ node })
export const closeModal = (): void => useModalStore.setState({ node: null })
export function ModalHost(): JSX.Element | null {
  const node = useModalStore((s) => s.node)
  return node ? <>{node}</> : null
}

export interface AskField {
  key: string
  label: string
  value?: string
  placeholder?: string
  type?: 'text' | 'date' | 'textarea' | 'password' | 'select'
  /** choices for `select` fields: value + label */
  options?: Array<{ value: string; label: string }>
}
export interface AskCheck {
  key: string
  label: string
  value?: boolean
}
export type AskResult = Record<string, string | boolean>

/** Small form dialog that resolves with the entered values, or null when cancelled. */
export function askForm(opts: { title: string; fields?: AskField[]; checks?: AskCheck[]; okLabel?: string; message?: ReactNode; width?: number }): Promise<AskResult | null> {
  return new Promise((resolve) => {
    const done = (v: AskResult | null): void => {
      closeModal()
      resolve(v)
    }
    openModal(<AskDialog {...opts} done={done} />)
  })
}

export async function askText(title: string, label: string, value = '', placeholder = ''): Promise<string | null> {
  const r = await askForm({ title, fields: [{ key: 'v', label, value, placeholder }] })
  const v = typeof r?.v === 'string' ? r.v.trim() : ''
  return v || null
}

function AskDialog({ title, fields = [], checks = [], okLabel = 'OK', message, width = 440, done }: Parameters<typeof askForm>[0] & { done: (v: AskResult | null) => void }): JSX.Element {
  const [vals, setVals] = useState<AskResult>(() => Object.fromEntries([...fields.map((f) => [f.key, f.value ?? '']), ...checks.map((c) => [c.key, c.value ?? false])]))
  const ok = (): void => done(vals)
  return (
    <Modal title={title} onClose={() => done(null)} width={width} footer={<><span className="spacer" /><button className="btn" onClick={() => done(null)}>Cancel</button><button className="btn primary" onClick={ok}>{okLabel}</button></>}>
      <div className="col" style={{ gap: 10 }}>
        {message && <div className="faint" style={{ fontSize: 12.5 }}>{message}</div>}
        {fields.map((f, i) => (
          <label key={f.key} className="col" style={{ gap: 4 }}>
            <span style={{ fontSize: 12 }} className="faint">{f.label}</span>
            {f.type === 'select' ? (
              <select className="input" autoFocus={i === 0} value={String(vals[f.key])} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>
                {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : f.type === 'textarea' ? (
              <textarea className="input mono" rows={6} autoFocus={i === 0} value={String(vals[f.key])} placeholder={f.placeholder} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.metaKey && ok()} />
            ) : (
              <input className="input" type={f.type ?? 'text'} autoFocus={i === 0} value={String(vals[f.key])} placeholder={f.placeholder} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), ok())} />
            )}
          </label>
        ))}
        {checks.map((c) => (
          <label key={c.key} className="check row" style={{ gap: 8 }}>
            <input type="checkbox" checked={Boolean(vals[c.key])} onChange={(e) => setVals({ ...vals, [c.key]: e.target.checked })} />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
    </Modal>
  )
}
