import { useMemo, useState } from 'react'
import { Modal } from '../common'
import { closeModal } from './Ask'
import type { MemberInfo } from '../../services/generate'

/** Choose inherited members to override or implement, grouped by the class they come from. */
export function MembersDialog({ title, members, preselect, onOk }: { title: string; members: MemberInfo[]; preselect: boolean; onOk: (names: string[]) => void }): JSX.Element {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(preselect ? members.map((m) => m.name) : []))
  const [showProtected, setShowProtected] = useState(false)
  const visible = members.filter((m) => showProtected || !m.name.startsWith('_') || m.name.startsWith('__') || checked.has(m.name))
  const groups = useMemo(() => {
    const by = new Map<string, MemberInfo[]>()
    for (const m of visible) by.set(m.from, [...(by.get(m.from) ?? []), m])
    // public before protected, dunders last, each in source order
    const rank = (n: string): number => (n.startsWith('__') ? 2 : n.startsWith('_') ? 1 : 0)
    return [...by].map(([from, list]) => [from, [...list].sort((a, b) => rank(a.name) - rank(b.name))] as const)
  }, [visible])
  const toggle = (name: string): void => setChecked((s) => {
    const n = new Set(s)
    if (n.has(name)) n.delete(name)
    else n.add(name)
    return n
  })
  const ok = (): void => {
    closeModal()
    onOk(members.filter((m) => checked.has(m.name)).map((m) => m.name))
  }
  const hidden = members.length - visible.length
  return (
    <Modal
      title={title}
      onClose={closeModal}
      width={560}
      footer={
        <>
          <label className="check" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={showProtected} onChange={(e) => setShowProtected(e.target.checked)} /> Show protected members{hidden ? ` (${hidden})` : ''}
          </label>
          <span className="spacer" />
          <button className="btn" onClick={closeModal}>Cancel</button>
          <button className="btn primary" disabled={!checked.size} onClick={ok}>OK</button>
        </>
      }
    >
      <div className="members-list">
        {groups.map(([from, list]) => (
          <div key={from}>
            <div className="members-group">{from}</div>
            {list.map((m) => (
              <label key={m.name} className="members-row" title={`${m.name}${m.signature}`}>
                <input type="checkbox" checked={checked.has(m.name)} onChange={() => toggle(m.name)} />
                <span className="members-name">{m.kind === 'property' ? `@property ${m.name}` : m.name}</span>
                <span className="faint ellipsis grow members-sig">{m.signature}</span>
                {m.abstract && <span className="badge">abstract</span>}
              </label>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  )
}
