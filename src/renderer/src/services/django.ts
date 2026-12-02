import { Globe } from 'lucide-react'
import * as monaco from 'monaco-editor'
import type { DjangoInfo, RunConfig } from '../../../shared/types'
import { invoke, relPath, uid } from '../api'
import { askForm, type AskField } from '../components/dialogs/Ask'
import { errorText, getState, notify, setState, showTool, updateProjectCfg } from '../store'
import { applyFileText, openFile, saveFile } from './editor'
import { reasonOf } from './refactor'
import { run, runAndWait } from './run'

/** Django support: detection, the Django tool window, run configurations and manage.py tasks. */
const insight = <T>(method: string, params: unknown): Promise<T> => invoke<T>('insight:request', method, params)

export const DJANGO_COMMANDS = [
  'runserver', 'migrate', 'makemigrations', 'showmigrations', 'sqlmigrate', 'squashmigrations', 'optimizemigration', 'createsuperuser',
  'changepassword', 'startapp', 'shell', 'dbshell', 'test', 'check', 'collectstatic', 'findstatic', 'dumpdata', 'loaddata', 'flush',
  'inspectdb', 'diffsettings', 'clearsessions', 'createcachetable', 'makemessages', 'compilemessages', 'sendtestemail'
]

let refreshing: { root: string | undefined; p: Promise<DjangoInfo | null> } | null = null

/** Reads the project's Django layout (on project open, on save of a Python file, from the tool window).
 *  Calls while a read of the same project runs share it; another project starts its own. */
export function refreshDjango(): Promise<DjangoInfo | null> {
  const root = getState().project?.root
  if (!refreshing || refreshing.root !== root) {
    const p: Promise<DjangoInfo | null> = load(root).finally(() => {
      if (refreshing?.p === p) refreshing = null
    })
    refreshing = { root, p }
  }
  return refreshing.p
}

async function load(root: string | undefined): Promise<DjangoInfo | null> {
  const d = root ? await insight<DjangoInfo | { django: false }>('django_info', { root }).catch(() => null) : null
  if (getState().project?.root !== root) return null // another project was opened meanwhile
  const info = d?.django ? d : null
  const was = getState().django
  setState({ django: info })
  if (info && !was) await detected(info)
  if (!info && getState().toolDefs.some((t) => t.id === 'django')) {
    setState((s) => ({ toolDefs: s.toolDefs.filter((t) => t.id !== 'django'), tool: Object.fromEntries(Object.entries(s.tool).map(([k, v]) => [k, v === 'django' ? null : v])) as typeof s.tool }))
  }
  return info
}

async function detected(info: DjangoInfo): Promise<void> {
  const { DjangoView } = await import('../components/tools/DjangoTools') // the view imports this service
  setState((s) => ({ toolDefs: s.toolDefs.some((t) => t.id === 'django') ? s.toolDefs : [...s.toolDefs, { id: 'django', title: 'Django', icon: Globe, side: 'left', component: DjangoView }] }))
  // HTML files opened before detection become templates
  for (const m of monaco.editor.getModels()) if (m.uri.scheme === 'file' && m.getLanguageId() === 'html') monaco.editor.setModelLanguage(m, 'django-html')
  const root = getState().project!.root
  const target = relPath(root, info.manage)
  const cfg = getState().cfg
  if (cfg.runConfigs.some((c) => c.target === target || c.target.endsWith('manage.py'))) return
  const server: RunConfig = { id: uid(), name: 'Django Server', type: 'script', target, args: 'runserver', env: {}, cwd: info.base === root ? '' : relPath(root, info.base) }
  const tests: RunConfig = { ...server, id: uid(), name: 'Django Tests', args: 'test' }
  await updateProjectCfg({ runConfigs: [...cfg.runConfigs, server, tests], activeRunConfig: cfg.activeRunConfig ?? server.id })
  notify('info', 'Django project', 'Added the Django Server and Django Tests run configurations.')
}

/** A run configuration for `manage.py <task>` that is not saved in the project. */
function manageConfig(d: DjangoInfo, task: string): RunConfig {
  const root = getState().project!.root
  return { id: `django:${task}`, name: `manage.py ${task}`, type: 'script', target: relPath(root, d.manage), args: task, env: {}, cwd: d.base === root ? '' : relPath(root, d.base) }
}

function requireDjango(): DjangoInfo | null {
  const d = getState().django
  if (!d) notify('info', 'Not a Django project', 'No manage.py was found in the project.')
  return d
}

/** Run manage.py Task (⌥R): a Django command, the project's own commands first. */
export async function runManageTask(task?: string): Promise<void> {
  const d = requireDjango()
  if (!d) return
  if (task === undefined) {
    const own = [...new Set(d.apps.flatMap((a) => a.commands))]
    const r = await askForm({
      title: 'Run manage.py Task',
      fields: [
        { key: 'cmd', label: 'Task', type: 'select', value: 'migrate', options: [...own.map((c) => ({ value: c, label: `${c} (project)` })), ...DJANGO_COMMANDS.map((c) => ({ value: c, label: c }))] },
        { key: 'args', label: 'Arguments', placeholder: 'e.g. shop 0002' }
      ],
      okLabel: 'Run'
    })
    if (!r) return
    task = `${r.cmd} ${String(r.args ?? '').trim()}`.trim()
  }
  await run(manageConfig(d, task))
}

/** New Django App: `manage.py startapp`, then the app is added to INSTALLED_APPS. */
export async function newDjangoApp(): Promise<void> {
  const d = requireDjango()
  if (!d) return
  const r = await askForm({
    title: 'New Django App',
    fields: [{ key: 'name', label: 'App name', placeholder: 'blog' }],
    checks: [{ key: 'install', label: 'Add to INSTALLED_APPS', value: true }],
    okLabel: 'Create'
  })
  const name = String(r?.name ?? '').trim()
  if (!r || !name) return
  if (!/^[A-Za-z_]\w*$/.test(name)) return void notify('error', 'Not a valid app name', 'An app name is a Python identifier, like blog or user_profiles.')
  if (d.apps.some((a) => a.label === name)) return void notify('error', `The app ${name} already exists`)
  const code = await runAndWait(manageConfig(d, `startapp ${name}`))
  if (code !== 0) return void notify('error', 'startapp failed', 'The Run tool window has the output.')
  if (r.install) {
    try {
      const e = await insight<{ path: string; text: string }>('django_add_app', { root: getState().project?.root, name })
      await applyFileText(e.path, e.text)
      if (getState().dirty[e.path]) await saveFile(e.path, { silent: true }) // the open settings file: saved, so the app is read from disk
    } catch (e) {
      notify('error', 'The app was created but not added to INSTALLED_APPS', reasonOf(e) || errorText(e))
    }
  }
  await refreshDjango()
  showTool('django')
  notify('info', `App ${name} created`)
}

type Edit = { path: string; text: string; line?: number; template?: string }

/** Writes a generated edit (open files keep their undo history), saves it and shows the new code. */
async function writeEdit(e: Edit): Promise<void> {
  await applyFileText(e.path, e.text)
  if (getState().dirty[e.path]) await saveFile(e.path, { silent: true })
  await openFile(e.path, { line: e.line ?? e.text.split('\n').length })
  await refreshDjango()
}

const appField = (d: DjangoInfo, app?: string): AskField => ({ key: 'app', label: 'App', type: 'select', value: app ?? d.apps[0]?.label, options: d.apps.map((a) => ({ value: a.label, label: a.name })) })

function requireApps(): DjangoInfo | null {
  const d = requireDjango()
  if (d && !d.apps.length) notify('info', 'No apps yet', 'Create one with New Django App first.')
  return d?.apps.length ? d : null
}

/** New Model: a model class in the app's models.py. */
export async function newModel(app?: string): Promise<void> {
  const d = requireApps()
  if (!d) return
  const r = await askForm({ title: 'New Django Model', fields: [appField(d, app), { key: 'name', label: 'Model name', placeholder: 'Article' }], okLabel: 'Create' })
  const name = String(r?.name ?? '').trim()
  if (!r || !name) return
  try {
    await writeEdit(await insight<Edit>('django_new_model', { root: getState().project?.root, app: r.app, name }))
    notify('info', `Model ${name} added`, 'Run makemigrations to create its table.', [{ label: 'makemigrations', run: () => void runManageTask('makemigrations') }])
  } catch (e) {
    notify('error', 'The model was not added', reasonOf(e) || errorText(e))
  }
}

/** New View: a function view in the app's views.py, and its template. */
export async function newView(app?: string): Promise<void> {
  const d = requireApps()
  if (!d) return
  const r = await askForm({
    title: 'New Django View',
    fields: [appField(d, app), { key: 'name', label: 'View name', placeholder: 'article_detail' }],
    checks: [{ key: 'template', label: 'Create the template', value: true }],
    okLabel: 'Create'
  })
  const name = String(r?.name ?? '').trim()
  if (!r || !name) return
  try {
    const e = await insight<Edit>('django_new_view', { root: getState().project?.root, app: r.app, name })
    if (r.template && e.template && !(await invoke<boolean>('fs:exists', e.template))) {
      const base = d.templates.some((t) => t.name === 'base.html')
      await invoke('fs:writeFile', e.template, base ? `{% extends "base.html" %}\n\n{% block content %}\n<h1>${name}</h1>\n{% endblock %}\n` : `<h1>${name}</h1>\n`)
    }
    await writeEdit(e)
    notify('info', `View ${name} added`, 'Route it in urls.py with path(…).')
  } catch (e) {
    notify('error', 'The view was not added', reasonOf(e) || errorText(e))
  }
}

/** Register in Admin: `admin.site.register(Model)` in the app's admin.py. */
export async function registerInAdmin(app: string, model: string): Promise<void> {
  try {
    await writeEdit(await insight<Edit>('django_register_admin', { root: getState().project?.root, app, model }))
    notify('info', `${model} is registered in the admin`)
  } catch (e) {
    notify('error', `${model} was not registered`, reasonOf(e) || errorText(e))
  }
}
