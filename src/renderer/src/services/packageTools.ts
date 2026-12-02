import type { FileEntry, RunConfig } from '../../../shared/types'
import { basename, invoke } from '../api'
import { askForm, askText } from '../components/dialogs/Ask'
import { errorText, getState, notify } from '../store'
import { applyFileText, followMove, openFile } from './editor'
import { runAndWait } from './run'

/** Project package-manager actions (uv, Poetry, Pipenv, Hatch, Conda) and Sync Python Requirements. */
type Tool = 'uv' | 'poetry' | 'pipenv' | 'hatch' | 'conda'

const INSTALL_HINT: Record<Tool, string> = {
  uv: 'Install it with `brew install uv` (or see docs.astral.sh/uv), then try again.',
  poetry: 'Install it with `pipx install poetry`, then try again.',
  pipenv: 'Install it with `pipx install pipenv`, then try again.',
  hatch: 'Install it with `pipx install hatch`, then try again.',
  conda: 'Install Miniforge or Anaconda, then try again.'
}

/** Single-quotes a value for the shell. */
const sh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** The project root when `tool` is installed and `file` (project-relative) exists; null after telling why not. */
async function ready(tool: Tool, file?: string): Promise<string | null> {
  const root = getState().project?.root
  if (!root) return null
  const tools = await invoke<Record<Tool, boolean>>('python:envTools')
  if (!tools[tool]) return (notify('warning', `${tool} is not installed`, INSTALL_HINT[tool]), null)
  if (file && !(await invoke<boolean>('fs:exists', `${root}/${file}`))) return (notify('warning', `No ${file} in the project`, `${tool} works from ${file} in the project root.`), null)
  return root
}

/** Runs a command in the Run tool window from the project root; refreshes the package list when it succeeds. */
async function runTool(name: string, command: string): Promise<void> {
  const cfg: RunConfig = { id: `pm:${name}`, name, type: 'shell', target: command, args: '', env: {}, cwd: '' }
  const code = await runAndWait(cfg)
  if (code === 0) {
    notify('success', `${name} finished`)
    window.dispatchEvent(new Event('pytechie:packagesChanged'))
  } else if (code !== null && code !== -1) notify('error', `${name} failed (exit code ${code})`, 'The Run tool window has the output.')
}

const simple = (tool: Tool, file: string, command: string) => async (): Promise<void> => {
  if (await ready(tool, file)) await runTool(command, command)
}

function condaPrefix(): string | null {
  const it = getState().interpreter
  if (it?.kind !== 'conda') return (notify('info', 'The project interpreter is not a conda environment', 'Choose a conda environment as the project interpreter first.'), null)
  return it.prefix
}
const CONDA = '"$(command -v conda || command -v mamba)"'

export const packageActions: Array<{ id: string; title: string; run: () => Promise<void> }> = [
  { id: 'pm.syncRequirements', title: 'Sync Python Requirements…', run: () => syncRequirements() },
  { id: 'pm.uvLock', title: 'uv: Lock (uv lock)', run: simple('uv', 'pyproject.toml', 'uv lock') },
  { id: 'pm.uvSync', title: 'uv: Sync Environment (uv sync)', run: simple('uv', 'pyproject.toml', 'uv sync') },
  { id: 'pm.poetryLock', title: 'Poetry: Lock (poetry lock)', run: simple('poetry', 'pyproject.toml', 'poetry lock') },
  { id: 'pm.poetryUpdate', title: 'Poetry: Update Dependencies (poetry update)', run: simple('poetry', 'pyproject.toml', 'poetry update') },
  { id: 'pm.pipenvLock', title: 'Pipenv: Lock (pipenv lock)', run: simple('pipenv', 'Pipfile', 'pipenv lock') },
  { id: 'pm.pipenvInstall', title: 'Pipenv: Install from Pipfile (pipenv install --dev)', run: simple('pipenv', 'Pipfile', 'pipenv install --dev') },
  {
    id: 'pm.hatchRun',
    title: 'Hatch: Run Script…',
    run: async () => {
      if (!(await ready('hatch', 'pyproject.toml'))) return
      const script = await askText('Hatch: Run Script', 'Script name from [tool.hatch.envs.*.scripts], or a command', 'test')
      if (script) await runTool(`hatch run ${script}`, `hatch run ${script}`)
    }
  },
  {
    id: 'pm.condaExport',
    title: 'Conda: Export environment.yml',
    run: async () => {
      const prefix = condaPrefix()
      if (prefix && (await ready('conda'))) await runTool('conda env export', `${CONDA} env export --no-builds --prefix ${sh(prefix)} --file environment.yml`)
    }
  },
  {
    id: 'pm.condaUpdate',
    title: 'Conda: Update Environment from environment.yml',
    run: async () => {
      const prefix = condaPrefix()
      if (prefix && (await ready('conda', 'environment.yml'))) await runTool('conda env update', `${CONDA} env update --prefix ${sh(prefix)} --file environment.yml --prune`)
    }
  }
]

type SyncResult = { text: string; updated: string[]; missing: string[]; added: string[]; note: string }

/** Sync Python Requirements: the installed versions of the project interpreter, written into a requirements file. */
export async function syncRequirements(): Promise<void> {
  const s = getState()
  if (!s.project) return
  if (!s.interpreter) return void notify('warning', 'No Python interpreter configured', 'Choose the project interpreter first.')
  const r = await askForm({
    title: 'Sync Python Requirements',
    message: `Writes the versions installed in ${s.interpreter.label} into a requirements file. Options, URLs and comments in the file are kept.`,
    fields: [
      { key: 'file', label: 'Requirements file (in the project)', value: 'requirements.txt' },
      {
        key: 'op',
        label: 'Version in requirements',
        type: 'select',
        value: '==',
        options: [
          { value: '==', label: '== (the installed version)' },
          { value: '>=', label: '>= (at least the installed version)' },
          { value: '~=', label: '~= (compatible release)' },
          { value: 'none', label: "Don't specify a version" }
        ]
      }
    ],
    checks: [{ key: 'add', label: 'Add the installed packages that the project imports', value: true }],
    okLabel: 'Sync'
  })
  if (!r) return
  const rel = String(r.file).trim().replace(/^\.?\//, '') || 'requirements.txt'
  const file = `${s.project.root}/${rel}`
  try {
    const res = await invoke<SyncResult>('python:syncRequirements', s.interpreter.path, file, String(r.op), !!r.add, s.project.root)
    const before = (await invoke<boolean>('fs:exists', file)) ? await invoke<string>('fs:readFile', file) : null
    if (res.text === before) return void notify('info', `${rel} is already in sync`, res.missing.length ? `Not installed: ${res.missing.join(', ')}` : undefined)
    await applyFileText(file, res.text)
    await openFile(file)
    const parts = [
      res.updated.length && `Updated: ${res.updated.join(', ')}`,
      res.added.length && `Added: ${res.added.join(', ')}`,
      res.missing.length && `Not installed (left as they were): ${res.missing.join(', ')}`,
      res.note
    ].filter(Boolean)
    notify(res.missing.length ? 'warning' : 'success', `Synced ${rel}`, parts.join('\n') || undefined)
  } catch (e) {
    notify('error', 'Could not sync the requirements', errorText(e))
  }
}

// ------------------------------------------------------------------- packages and modules

/** New Python Package: a folder with __init__.py; a dotted name makes the nested packages too. */
export async function newPythonPackage(dir: string): Promise<void> {
  const name = await askText('New Python Package', 'Name (a.b.c makes nested packages)', '', 'mypackage')
  if (!name) return
  const parts = name.split('.')
  if (parts.some((p) => !/^[A-Za-z_]\w*$/.test(p))) return void notify('warning', `"${name}" is not a valid package name`)
  let cur = dir
  try {
    for (const part of parts) {
      cur = `${cur}/${part}`
      if (!(await invoke<boolean>('fs:exists', cur))) await invoke('fs:create', cur, true)
      if (!(await invoke<boolean>('fs:exists', `${cur}/__init__.py`))) await invoke('fs:create', `${cur}/__init__.py`, false)
    }
    await openFile(`${cur}/__init__.py`)
  } catch (e) {
    notify('error', 'Could not create the package', errorText(e))
  }
}

/** Convert to Python Package: foo.py becomes foo/__init__.py, so `import foo` keeps working. */
export async function convertToPackage(file: string): Promise<void> {
  const dir = file.replace(/\.py$/, '')
  if (await invoke<boolean>('fs:exists', dir)) return void notify('warning', `A folder named ${basename(dir)} already exists`)
  try {
    const text = await invoke<string>('fs:readFile', file)
    await invoke('fs:create', dir, true)
    await invoke('fs:rename', file, `${dir}/__init__.py`)
    await followMove(file, `${dir}/__init__.py`)
    const relative = /^\s*from\s+\.+/m.test(text)
    notify(relative ? 'warning' : 'success', `${basename(file)} is now the package ${basename(dir)}`, relative ? 'Its relative imports now resolve inside the new package; check them.' : undefined)
  } catch (e) {
    notify('error', `Could not convert ${basename(file)}`, errorText(e))
  }
}

/** Convert to Python Module: a package that only has __init__.py becomes foo.py (the emptied folder is removed). */
export async function convertToModule(dir: string): Promise<void> {
  const entries = await invoke<FileEntry[]>('fs:readDir', dir)
  const others = entries.filter((e) => e.name !== '__init__.py' && e.name !== '__pycache__')
  if (others.length) return void notify('warning', `${basename(dir)} has more than __init__.py`, `Move or remove ${others.map((e) => e.name).slice(0, 5).join(', ')} first.`)
  if (!entries.some((e) => e.name === '__init__.py')) return void notify('warning', `${basename(dir)} is not a Python package`)
  const file = `${dir}.py`
  if (await invoke<boolean>('fs:exists', file)) return void notify('warning', `${basename(file)} already exists`)
  try {
    await invoke('fs:rename', `${dir}/__init__.py`, file)
    await followMove(`${dir}/__init__.py`, file)
    await invoke('fs:removeEmptyDir', dir)
    notify('success', `${basename(dir)} is now the module ${basename(file)}`)
  } catch (e) {
    notify('error', `Could not convert ${basename(dir)}`, errorText(e))
  }
}

/** Clean Python Compiled Files under the project (virtual environments are left alone). */
export async function cleanCompiled(): Promise<void> {
  const root = getState().project?.root
  if (!root) return
  try {
    const r = await invoke<{ dirs: number; files: number }>('fs:cleanCompiled', root)
    notify('success', r.dirs || r.files ? `Removed ${r.dirs} __pycache__ folder${r.dirs === 1 ? '' : 's'} and ${r.files} compiled file${r.files === 1 ? '' : 's'}` : 'No compiled Python files to clean')
  } catch (e) {
    notify('error', 'Could not clean the compiled files', errorText(e))
  }
}
