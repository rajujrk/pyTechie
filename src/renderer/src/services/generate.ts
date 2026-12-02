import { createElement } from 'react'
import { invoke } from '../api'
import { showMenu, type MenuItem } from '../components/common'
import { openModal } from '../components/dialogs/Ask'
import { insightParams, type monaco } from '../monaco/setup'
import { notify } from '../store'
import { applyModelText, caretPoint, getActiveEditor } from './editor'
import { reasonOf } from './refactor'

/** Generate (⌘N) for the class at the caret — python/pytechie_generate.py does the work. */
export type MemberInfo = { name: string; from: string; kind: string; signature: string; abstract: boolean }
type GenInfo = { className: string | null; override: MemberInfo[]; implement: MemberInfo[]; dunders: string[]; fields: string[] }
type Mode = 'override' | 'implement' | 'dunder'

const insight = <T>(method: string, params: unknown): Promise<T> => invoke<T>('insight:request', method, params)

type Target = { ed: monaco.editor.IStandaloneCodeEditor; model: monaco.editor.ITextModel; pos: monaco.IPosition }

function target(): Target | null {
  const ed = getActiveEditor()
  const model = ed?.getModel()
  if (!ed || !model || model.getLanguageId() !== 'python') {
    notify('info', 'Generate works in Python files')
    return null
  }
  return { ed, model, pos: ed.getPosition()! }
}

async function load(t: Target): Promise<GenInfo | null> {
  try {
    const info = await insight<GenInfo>('generate_info', insightParams(t.model, t.pos))
    if (!info.className) notify('info', 'Put the caret inside a class to generate members')
    return info.className ? info : null
  } catch (e) {
    notify('warning', 'Generate is not available here', reasonOf(e))
    return null
  }
}

async function apply(t: Target, mode: Mode, names: string[]): Promise<void> {
  if (!names.length) return
  try {
    const r = await insight<{ text: string; caret: [number, number] }>('generate_code', { ...insightParams(t.model, t.pos), mode, names })
    applyModelText(t.model, r.text)
    t.ed.setPosition({ lineNumber: r.caret[0], column: r.caret[1] + 1 })
    t.ed.revealPositionInCenterIfOutsideViewport({ lineNumber: r.caret[0], column: 1 })
  } catch (e) {
    notify('warning', 'Could not generate the code', reasonOf(e))
  }
  t.ed.focus()
}

async function chooseMembers(t: Target, info: GenInfo, mode: 'override' | 'implement'): Promise<void> {
  const list = mode === 'implement' ? info.implement : info.override
  if (!list.length) return void notify('info', mode === 'implement' ? `${info.className} has no abstract methods left to implement` : `${info.className} has no inherited methods to override`)
  const { MembersDialog } = await import('../components/dialogs/MembersDialog')
  openModal(createElement(MembersDialog, { title: `${mode === 'implement' ? 'Implement' : 'Override'} Members of ${info.className}`, members: list, preselect: mode === 'implement', onOk: (names: string[]) => void apply(t, mode, names) }))
}

/** Override Methods (⌃O) / Implement Methods (⌃I). */
export async function generateMembers(mode: 'override' | 'implement'): Promise<void> {
  const t = target()
  const info = t && (await load(t))
  if (t && info) await chooseMembers(t, info, mode)
}

/** Generate (⌘N in a Python editor): a popup at the caret. */
export async function generateMenu(): Promise<void> {
  const t = target()
  const info = t && (await load(t))
  if (!t || !info) return
  const items: MenuItem[] = [
    { label: 'Override Methods…', keys: '⌃O', disabled: !info.override.length, run: () => void chooseMembers(t, info, 'override') },
    { label: 'Implement Methods…', keys: '⌃I', disabled: !info.implement.length, run: () => void chooseMembers(t, info, 'implement') }
  ]
  if (info.dunders.length) items.push('sep', ...info.dunders.map((d) => ({ label: d, run: () => void apply(t, 'dunder', [d]) })))
  if (info.dunders.length > 1) items.push({ label: `${info.dunders.filter((d) => d !== '__hash__').join(', ')}`, run: () => void apply(t, 'dunder', info.dunders.filter((d) => d !== '__hash__')) })
  showMenu(caretPoint(t.ed), items)
}
