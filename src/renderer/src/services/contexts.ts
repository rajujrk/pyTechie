import { importableSettings, PRIVATE_SETTINGS } from '../../../shared/parse'
import type { Settings, WorkContext, WorkTask } from '../../../shared/types'
import { basename, invoke, uid } from '../api'
import { askForm, askText } from '../components/dialogs/Ask'
import { errorText, getState, notify, updateProjectCfg, updateSettings } from '../store'
import { closeTab, openFile, saveAll } from './editor'

/** Tasks & Contexts: named sets of open tabs, breakpoints and bookmarks; tasks that carry their own context and
 *  branch; and settings export / import. Kept per user (.pytechie/workspace.json), not in the shared .pml. */
const FILE_TABS = new Set(['code', 'notebook', 'image', 'markdown', 'plugin'])

function snapshot(name: string): WorkContext {
  const s = getState()
  return {
    name,
    tabs: s.tabs.filter((t) => FILE_TABS.has(t.kind)).map((t) => t.path),
    active: s.tabs.find((t) => t.id === s.activeTab)?.path,
    breakpoints: s.cfg.breakpoints,
    bookmarks: s.cfg.bookmarks,
    savedAt: new Date().toISOString()
  }
}

/** Closes every tab (unsaved edits are saved first); views of a file close before the file. */
async function closeAll(): Promise<void> {
  await saveAll()
  for (const t of [...getState().tabs].sort((a, b) => Number(a.kind === 'code') - Number(b.kind === 'code'))) await closeTab(t.id, true)
}

async function restore(c: WorkContext): Promise<void> {
  await closeAll()
  await updateProjectCfg({ breakpoints: c.breakpoints ?? {}, bookmarks: c.bookmarks ?? [] })
  for (const p of c.tabs) if (await invoke<boolean>('fs:exists', p)) await openFile(p, { noHistory: true })
  if (c.active && (await invoke<boolean>('fs:exists', c.active))) await openFile(c.active, { noHistory: true })
}

export async function saveContext(): Promise<void> {
  const name = (await askText('Save Context', 'Name', ''))?.trim()
  if (!name) return
  const ctx = snapshot(name)
  await updateProjectCfg({ contexts: [...(getState().cfg.contexts ?? []).filter((c) => c.name !== name), ctx] })
  notify('success', `Context “${name}” saved`, `${ctx.tabs.length} tab${ctx.tabs.length === 1 ? '' : 's'}, with the breakpoints and bookmarks`)
}

async function pickContext(title: string, okLabel: string): Promise<WorkContext | null> {
  const list = getState().cfg.contexts ?? []
  if (!list.length) {
    notify('info', 'No saved contexts', 'Save one with Save Context….')
    return null
  }
  const r = await askForm({
    title,
    fields: [{ key: 'name', label: 'Context', type: 'select', value: list[list.length - 1].name, options: list.map((c) => ({ value: c.name, label: `${c.name} — ${c.tabs.length} tabs, ${new Date(c.savedAt).toLocaleString()}` })) }],
    okLabel
  })
  return list.find((c) => c.name === r?.name) ?? null
}

/** Load Context…: the saved tabs, breakpoints and bookmarks replace the current ones. */
export async function loadContext(): Promise<void> {
  const c = await pickContext('Load Context', 'Load')
  if (!c) return
  await restore(c)
  notify('success', `Context “${c.name}” loaded`)
}

export async function deleteContext(): Promise<void> {
  const c = await pickContext('Delete Context', 'Delete')
  if (c) await updateProjectCfg({ contexts: (getState().cfg.contexts ?? []).filter((x) => x.name !== c.name) })
}

/** Clear Context: every tab closed (breakpoints and bookmarks stay). */
export async function clearContext(): Promise<void> {
  await closeAll()
}

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task'

/** Switch Task…: the current task keeps its context; the chosen (or new) task brings back its own, and its branch. */
export async function switchTask(): Promise<void> {
  const root = getState().project?.root
  if (!root) return
  const s = getState()
  const tasks = s.cfg.tasks ?? []
  const isRepo = s.git.isRepo
  const r = await askForm({
    title: 'Switch Task',
    fields: [
      { key: 'task', label: 'Task', type: 'select', value: '', options: [{ value: '', label: 'New task…' }, ...tasks.map((t) => ({ value: t.id, label: `${t.name}${t.branch ? ` (${t.branch})` : ''}${t.id === s.cfg.activeTask ? ' — current' : ''}` }))] },
      { key: 'name', label: 'New task name', placeholder: 'Fix the invoice totals' }
    ],
    checks: isRepo ? [{ key: 'branch', label: 'Create a branch for a new task', value: true }] : [],
    okLabel: 'Switch'
  })
  if (!r) return
  let target = tasks.find((t) => t.id === r.task)
  if (!target) {
    const name = String(r.name ?? '').trim()
    if (!name) return void notify('info', 'Name the new task')
    target = { id: uid(), name, createdAt: new Date().toISOString(), ...(isRepo && r.branch ? { branch: `task/${slug(name)}` } : {}) }
  }
  if (target.id === s.cfg.activeTask) return
  const chosen = target
  // the task being left keeps what was open
  const kept = tasks.map((t): WorkTask => (t.id === s.cfg.activeTask ? { ...t, context: snapshot(t.name) } : t))
  await updateProjectCfg({ tasks: kept.some((t) => t.id === chosen.id) ? kept : [...kept, chosen], activeTask: chosen.id })
  if (chosen.branch) {
    try {
      await saveAll()
      const exists = (await invoke<Array<{ name: string }>>('git:branches', root).catch(() => [])).some((b) => b.name === chosen.branch)
      await invoke('git:checkout', root, chosen.branch, !exists)
    } catch (e) {
      notify('warning', `Branch ${chosen.branch} was not checked out`, errorText(e))
    }
  }
  if (chosen.context) await restore(chosen.context)
  else await closeAll() // a new task starts clean
  notify('success', `Task “${chosen.name}”`, chosen.branch ? `on branch ${chosen.branch}` : undefined)
}

export async function exportSettings(): Promise<void> {
  const s = getState().settings
  if (!s) return
  const target = await invoke<string | null>('dialog:saveFile', 'pytechie-settings.json')
  if (!target) return
  const settings = Object.fromEntries(Object.entries(s).filter(([k]) => !PRIVATE_SETTINGS.includes(k as keyof Settings)))
  await invoke('fs:writeFile', target, JSON.stringify({ pytechieSettings: 1, exportedAt: new Date().toISOString(), settings }, null, 2) + '\n')
  notify('success', 'Settings exported', basename(target))
}

/** Import Settings…: the known settings of an exported file replace the current ones. */
export async function importSettings(path?: string): Promise<void> {
  const cur = getState().settings
  if (!cur) return
  const file = path ?? (await invoke<string | null>('dialog:openFile', { title: 'Import PyTechie settings', filters: [{ name: 'Settings', extensions: ['json'] }] }))
  if (!file) return
  try {
    const patch = importableSettings(cur, JSON.parse(await invoke<string>('fs:readFile', file)))
    await updateSettings(patch)
    notify('success', 'Settings imported', `${Object.keys(patch).length} settings from ${basename(file)}`)
  } catch (e) {
    notify('error', 'The settings were not imported', errorText(e))
  }
}
