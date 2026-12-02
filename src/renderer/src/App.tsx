import {
  Bookmark, Bot, Bug, FolderTree, GitBranch, GitCommitHorizontal, ListTodo, Package, Play, Search, Bell,
  SquareTerminal, TriangleAlert, ChartColumnBig, ListTree, Terminal, History, Server, Database, ScrollText, ShieldCheck, FolderUp, Network, Copy
} from 'lucide-react'
import { DuplicatesView, locateDuplicates } from './components/tools/DuplicatesTools'
import { DatabaseView, DbOutputView } from './components/tools/DatabaseView'
import { CoverageView, defaultServer, LocalHistoryView, RemoteHostView, ServicesView, uploadPaths } from './components/tools/MoreTools'
import { changeSignature, extractMethod, extractVariable, inlineAtCaret, moveSymbols, refactorThis } from './services/refactor'
import { insertLiveTemplate, surroundWith } from './monaco/templates'
import { completeCurrentStatement, cyclicExpandWord } from './monaco/completion'
import { generateMembers, generateMenu } from './services/generate'
import { HierarchyView, showHierarchy } from './components/tools/HierarchyTools'
import { cleanCompiled, packageActions } from './services/packageTools'
import { newDjangoApp, newModel, newView, refreshDjango, runManageTask } from './services/django'
import { showClassDiagram, showFastApiGraph } from './components/DiagramView'
import { recheckSpelling } from './monaco/spelling'
import { invalidateBdd, runFeature } from './monaco/gherkin'
import { runWatchers, updateCopyright, updateProjectCopyright } from './services/fileTools'
import { clearContext, deleteContext, exportSettings, importSettings, loadContext, saveContext, switchTask } from './services/contexts'
import { installMcp } from './services/mcp'
import { showAbout } from './components/dialogs/AboutDialog'
import { ModalHost } from './components/dialogs/Ask'
import { useEffect, useState } from 'react'
import type { ProjectConfig, Settings } from '../../shared/types'
import { basename, invoke, joinPath, on, uriPath, platform } from './api'
import { executeCommand, installKeymap, registerCommand } from './commands'
import { MenuHost, Toasts } from './components/common'
import { Ide } from './components/Ide'
import { Welcome } from './components/Welcome'
import { DialogHost } from './components/dialogs/ConfigDialogs'
import { AiView } from './components/tools/AiView'
import { CommitView } from './components/tools/GitTools'
import { GitLogView } from './components/tools/GitLog'
import { BookmarksView, editBookmark, FindView, NotificationsView, ProblemsView, ProjectView, StructureView, TodoView } from './components/tools/ProjectTools'
import { ConsoleView, PackagesView, SciView } from './components/tools/PythonTools'
import { DebugView, RunView } from './components/tools/RunTools'
import { TerminalView } from './components/tools/TerminalView'
import { monaco, setupMonaco } from './monaco/setup'
import { loadPlugins } from './plugins/host'
import * as ai from './services/ai'
import { onDidSave, closeTab, currentFile, getActiveEditor, hasUnsaved, navigate, openFile, reloadFromDisk, saveAll, saveFile, selectedText } from './services/editor'
import * as git from './services/git'
import { consoleKernel } from './services/kernel'
import { initProjectInterpreter, installPackages, scheduleAnalysis, typeCheckFile } from './services/python'
import * as runSvc from './services/run'
import { applyTheme } from './themes'
import { closeDialog, errorText, getState, notify, openDialog, setState, showTool, updateProjectCfg, updateSettings, useStore, type ToolWindowDef } from './store'

const BUILTIN_TOOLS: ToolWindowDef[] = [
  { id: 'project', title: 'Project', icon: FolderTree, side: 'left', component: ProjectView },
  { id: 'commit', title: 'Commit', icon: GitCommitHorizontal, side: 'left', component: CommitView },
  { id: 'structure', title: 'Structure', icon: ListTree, side: 'left', component: StructureView },
  { id: 'packages', title: 'Python Packages', icon: Package, side: 'left', component: PackagesView },
  { id: 'bookmarks', title: 'Bookmarks', icon: Bookmark, side: 'left', component: BookmarksView },
  { id: 'history', title: 'Local History', icon: History, side: 'left', component: LocalHistoryView },
  { id: 'services', title: 'Services', icon: Server, side: 'bottom', component: ServicesView },
  { id: 'remoteHost', title: 'Remote Host', icon: FolderUp, side: 'right', component: RemoteHostView },
  { id: 'hierarchy', title: 'Hierarchy', icon: Network, side: 'right', component: HierarchyView },
  { id: 'database', title: 'Database', icon: Database, side: 'right', component: DatabaseView },
  { id: 'dbOutput', title: 'Database Output', icon: ScrollText, side: 'bottom', component: DbOutputView },
  { id: 'run', title: 'Run', icon: Play, side: 'bottom', component: RunView },
  { id: 'debug', title: 'Debug', icon: Bug, side: 'bottom', component: DebugView },
  { id: 'coverage', title: 'Coverage', icon: ShieldCheck, side: 'right', component: CoverageView },
  { id: 'console', title: 'Python Console', icon: Terminal, side: 'bottom', component: ConsoleView },
  { id: 'terminal', title: 'Terminal', icon: SquareTerminal, side: 'bottom', component: TerminalView },
  { id: 'problems', title: 'Problems', icon: TriangleAlert, side: 'bottom', component: ProblemsView },
  { id: 'find', title: 'Find', icon: Search, side: 'bottom', component: FindView },
  { id: 'duplicates', title: 'Duplicates', icon: Copy, side: 'bottom', component: DuplicatesView },
  { id: 'todo', title: 'TODO', icon: ListTodo, side: 'bottom', component: TodoView },
  { id: 'git', title: 'Git', icon: GitBranch, side: 'bottom', component: GitLogView },
  { id: 'ai', title: 'AI Assistant', icon: Bot, side: 'right', component: AiView },
  { id: 'sciview', title: 'SciView', icon: ChartColumnBig, side: 'right', component: SciView },
  { id: 'notifications', title: 'Notifications', icon: Bell, side: 'right', component: NotificationsView }
]

/** Diff and other views that show a file's live model close before the file's own tab. */
const tabsInCloseOrder = (): ReturnType<typeof getState>['tabs'] => [...getState().tabs].sort((a, b) => Number(a.kind === 'code') - Number(b.kind === 'code'))

export async function openProject(root: string): Promise<void> {
  const cur = getState().project
  if (cur?.root === root) return
  if (cur) {
    if (hasUnsaved()) await saveAll()
    for (const t of tabsInCloseOrder()) await closeTab(t.id, true)
    await consoleKernel.stop().catch(() => undefined)
  }
  if (!(await invoke<boolean>('fs:exists', root))) {
    notify('error', 'Project folder not found', root)
    await invoke('recent:remove', root)
    return
  }
  const cfg = await invoke<ProjectConfig>('project:load', root)
  if (cfg.fileError) notify('error', 'The project file could not be read', `${cfg.fileError}. Fix it in the editor; if settings change first, the broken file is kept as .pml.bak.`)
  setState({ project: { root, name: basename(root) }, cfg, tabs: [], activeTab: null, runs: [], diagnostics: {}, typeDiagnostics: {}, outlines: {}, plots: [], coverage: null, variables: [], search: null, projectProblems: null, interpreter: null, django: null })
  await invoke('recent:add', root)
  await invoke('window:setTitle', basename(root))
  void invoke('fs:watch', root)
  void git.refreshGit()
  void initProjectInterpreter()
  void refreshDjango()
  // restore tabs from the previous session
  for (const p of cfg.openTabs ?? []) if (await invoke<boolean>('fs:exists', p)) await openFile(p, { noHistory: true })
  if (!cfg.openTabs?.length) {
    const readme = joinPath(root, 'README.md')
    for (const candidate of ['main.py', 'train.py', 'app.py', 'analysis.ipynb'].map((f) => joinPath(root, f))) {
      if (await invoke<boolean>('fs:exists', candidate)) {
        await openFile(candidate)
        break
      }
    }
    if (!getState().tabs.length && (await invoke<boolean>('fs:exists', readme))) await openFile(readme)
  }
}

export async function closeProject(): Promise<void> {
  await saveAll()
  for (const t of tabsInCloseOrder()) await closeTab(t.id, true)
  await consoleKernel.stop().catch(() => undefined)
  setState({ project: null, tabs: [], activeTab: null, runs: [], interpreter: null })
  void refreshDjango() // no project: the Django tool window goes
  await invoke('window:setTitle', 'PyTechie')
}

let reportedDirty = false

async function persistTabs(): Promise<void> {
  const s = getState()
  if (!s.project) return
  const openTabs = s.tabs.filter((t) => t.kind === 'code' || t.kind === 'notebook' || t.kind === 'image' || t.kind === 'plugin').map((t) => t.path)
  if (JSON.stringify(openTabs) !== JSON.stringify(s.cfg.openTabs ?? [])) await updateProjectCfg({ openTabs })
}

function editorAction(id: string): () => void {
  return () => {
    const ed = getActiveEditor()
    if (!ed) return
    ed.focus()
    const action = ed.getAction(id)
    // some Monaco features (Quick Fix) are commands rather than editor actions: run those through trigger
    if (action) void action.run()
    else ed.trigger('keyboard', id, null)
  }
}

const isDebugStopped = (): boolean => getState().debug.status === 'stopped'
const isDebugging = (): boolean => !!getState().debug.sessionId
const hasProject = (): boolean => !!getState().project

function registerBuiltinCommands(): void {
  const C = registerCommand
  // files & project
  C({ id: 'project.new', title: 'New Project…', category: 'File', run: () => openDialog('newProject') })
  C({ id: 'project.open', title: 'Open Project…', category: 'File', keys: 'Cmd+O', run: async () => {
    const p = await invoke<string | null>('dialog:openProject', 'Open a project folder or .pml file')
    if (p) await openProject(p)
  } })
  C({ id: 'project.close', title: 'Close Project', category: 'File', run: closeProject })
  // Sent by the main process before a window with unsaved changes closes (close button or ⌘Q).
  C({ id: 'app.saveAndClose', title: 'Save All and Close Window', category: 'Window', run: async () => {
    let choice = 0 // 0 = save, 1 = don't save, 2 = cancel
    if (!getState().settings?.autoSave) {
      choice = await invoke<number>('dialog:confirm', 'Save changes before closing?', 'Your changes will be lost if you don’t save them.', ['Save', 'Don’t Save', 'Cancel'])
    }
    if (choice === 0) {
      await saveAll()
      if (hasUnsaved()) choice = (await invoke<number>('dialog:confirm', 'Some changes could not be saved.', 'Close anyway and lose them?', ['Close Anyway', 'Cancel'])) === 0 ? 1 : 2
    }
    await invoke('window:close', choice !== 2)
  } })
  C({ id: 'project.recent', title: 'Recent Projects…', category: 'File', run: () => openDialog('search', { mode: 'projects' }) })
  C({ id: 'vcs.clone', title: 'Get from Version Control…', category: 'Git', run: () => openDialog('clone') })
  C({ id: 'file.reloadFromDisk', title: 'Reload from Disk', category: 'File', when: () => !!currentFile(), run: () => void reloadFromDisk([currentFile()!], true) })
  C({ id: 'file.save', title: 'Save', category: 'File', keys: 'Cmd+S', run: async () => {
    const f = currentFile()
    if (f?.endsWith('.ipynb')) window.dispatchEvent(new CustomEvent('pytechie:saveNotebook', { detail: f }))
    else if (f) await saveFile(f)
  } })
  C({ id: 'file.saveAll', title: 'Save All', category: 'File', keys: 'Cmd+Alt+S', run: saveAll })
  // ⌘N is Generate in a focused Python editor, New File everywhere else
  C({ id: 'file.new', title: 'New File…', category: 'File', keys: 'Cmd+N', when: () => hasProject() && !(getActiveEditor()?.hasTextFocus() && inPython()), run: () => openDialog('prompt', { kind: 'newFile' }) })
  C({ id: 'scratch.new', title: 'New Scratch File', category: 'File', keys: 'Cmd+Shift+N', when: hasProject, run: async () => {
    const info = await invoke<{ userData: string }>('app:info')
    const p = joinPath(info.userData, 'scratches', `scratch_${new Date().toISOString().replace(/[:.]/g, '-')}.py`)
    await invoke('fs:writeFile', p, '# Scratch file — run it with ⌃⇧R\n\n')
    await openFile(p, { line: 3 })
  } })
  C({ id: 'editor.closeTab', title: 'Close Tab', category: 'Window', keys: 'Cmd+W', run: async () => {
    const a = getState().activeTab
    if (a) await closeTab(a)
  } })
  C({ id: 'settings.open', title: 'Settings…', category: 'Help', keys: 'Cmd+,', run: () => openDialog('settings') })
  C({ id: 'plugins.open', title: 'Plugins…', category: 'Help', run: () => openDialog('settings', { page: 'plugins' }) })
  C({ id: 'help.shortcuts', title: 'Keyboard Shortcuts', category: 'Help', run: () => openDialog('settings', { page: 'keymap' }) })
  // navigation & search
  C({ id: 'search.everywhere', title: 'Search Everywhere', category: 'Navigate', keys: 'Shift+Shift', run: () => openDialog('search', { mode: 'all' }) })
  C({ id: 'goto.file', title: 'Go to File…', category: 'Navigate', keys: 'Cmd+Shift+O', when: hasProject, run: () => openDialog('search', { mode: 'files' }) })
  C({ id: 'goto.symbol', title: 'Go to Symbol…', category: 'Navigate', keys: 'Cmd+Alt+O', when: hasProject, run: () => openDialog('search', { mode: 'symbols' }) })
  C({ id: 'action.find', title: 'Find Action…', category: 'Navigate', keys: 'Cmd+Shift+A', run: () => openDialog('search', { mode: 'actions' }) })
  C({ id: 'goto.recent', title: 'Recent Files…', category: 'Navigate', keys: 'Cmd+E', when: hasProject, run: () => openDialog('search', { mode: 'recent' }) })
  C({ id: 'goto.line', title: 'Go to Line…', category: 'Navigate', keys: 'Cmd+L', when: () => !!getActiveEditor(), run: () => openDialog('gotoLine') })
  C({ id: 'search.structural', title: 'Search Structurally…', category: 'Edit', when: hasProject, run: () => void import('./services/ssr').then((m) => m.searchStructurally()) })
  C({ id: 'search.inFiles', title: 'Find in Files…', category: 'Edit', keys: 'Cmd+Shift+F', when: hasProject, run: () => openDialog('findInFiles', { query: selectedText() }) })
  C({ id: 'search.replaceInFiles', title: 'Replace in Files…', category: 'Edit', keys: 'Cmd+Shift+R', when: hasProject, run: () => openDialog('findInFiles', { query: selectedText(), replace: true }) })
  C({ id: 'nav.back', title: 'Back', category: 'Navigate', keys: 'Cmd+[', run: () => navigate('back') })
  C({ id: 'nav.forward', title: 'Forward', category: 'Navigate', keys: 'Cmd+]', run: () => navigate('forward') })
  C({ id: 'editor.find', title: 'Find in File', category: 'Edit', run: editorAction('actions.find') })
  C({ id: 'editor.replace', title: 'Replace in File', category: 'Edit', keys: 'Cmd+R', when: () => !!getActiveEditor(), run: editorAction('editor.action.startFindReplaceAction') })
  // code
  C({ id: 'editor.gotoDefinition', title: 'Go to Declaration', category: 'Code', keys: 'Cmd+B', when: () => !!getActiveEditor(), run: editorAction('editor.action.revealDefinition') })
  C({ id: 'editor.findUsages', title: 'Find Usages', category: 'Code', keys: 'Alt+F7', when: () => !!getActiveEditor(), run: findUsages })
  C({ id: 'editor.rename', title: 'Rename…', category: 'Refactor', keys: 'Shift+F6', when: () => !!getActiveEditor(), run: editorAction('editor.action.rename') })
  const inPython = (): boolean => getActiveEditor()?.getModel()?.getLanguageId() === 'python'
  C({ id: 'refactor.this', title: 'Refactor This…', category: 'Refactor', keys: 'Ctrl+T', when: inPython, run: refactorThis })
  C({ id: 'refactor.extractVariable', title: 'Extract Variable…', category: 'Refactor', keys: 'Cmd+Alt+V', when: inPython, run: () => void extractVariable() })
  C({ id: 'refactor.extractMethod', title: 'Extract Method…', category: 'Refactor', keys: 'Cmd+Alt+M', when: inPython, run: () => void extractMethod() })
  C({ id: 'refactor.move', title: 'Move…', category: 'Refactor', keys: 'F6', when: inPython, run: () => void moveSymbols() })
  C({ id: 'refactor.inline', title: 'Inline…', category: 'Refactor', keys: 'Cmd+Alt+N', when: inPython, run: () => void inlineAtCaret() })
  C({ id: 'refactor.changeSignature', title: 'Change Signature…', category: 'Refactor', keys: 'Cmd+F6', when: inPython, run: () => void changeSignature() })
  C({ id: 'code.surroundWith', title: 'Surround With…', category: 'Code', keys: 'Cmd+Alt+T', when: inPython, run: () => surroundWith(getActiveEditor()) })
  C({ id: 'code.generate', title: 'Generate…', category: 'Code', keys: 'Cmd+N', when: () => !!getActiveEditor()?.hasTextFocus() && inPython(), run: () => void generateMenu() })
  C({ id: 'code.overrideMethods', title: 'Override Methods…', category: 'Code', keys: 'Ctrl+O', when: inPython, run: () => void generateMembers('override') })
  C({ id: 'code.implementMethods', title: 'Implement Methods…', category: 'Code', keys: 'Ctrl+I', when: inPython, run: () => void generateMembers('implement') })
  C({ id: 'nav.typeHierarchy', title: 'Type Hierarchy', category: 'Navigate', keys: 'Ctrl+H', when: inPython, run: () => showHierarchy('type') })
  C({ id: 'nav.callHierarchy', title: 'Call Hierarchy', category: 'Navigate', keys: 'Ctrl+Alt+H', when: inPython, run: () => showHierarchy('call') })
  C({ id: 'tools.cleanCompiled', title: 'Clean Python Compiled Files', category: 'Tools', when: hasProject, run: () => void cleanCompiled() })
  for (const a of packageActions) C({ id: a.id, title: a.title, category: 'Packages', when: hasProject, run: () => void a.run() })
  C({ id: 'dbg.forceStepInto', title: 'Force Step Into', category: 'Debug', keys: 'Alt+Shift+F7', when: () => getState().debug.status === 'stopped', run: () => void runSvc.forceStepInto() })
  C({ id: 'dbg.stepIntoMyCode', title: 'Step Into My Code', category: 'Debug', when: () => getState().debug.status === 'stopped', run: () => void runSvc.step('stepIn') })
  C({ id: 'console.runFile', title: 'Run File in Python Console', category: 'Run', when: () => !!currentFile()?.endsWith('.py'), run: async () => {
    const f = currentFile()!
    await saveAll()
    const { runFileInConsole } = await import('./components/tools/PythonTools')
    showTool('console')
    await runFileInConsole(f)
  } })
  C({ id: 'editor.completeStatement', title: 'Complete Current Statement', category: 'Code', keys: 'Cmd+Shift+Enter', when: () => !!getActiveEditor()?.hasTextFocus() && inPython(), run: () => completeCurrentStatement(getActiveEditor()!) })
  C({ id: 'editor.cyclicExpandWord', title: 'Cyclic Expand Word', category: 'Code', keys: 'Alt+/', when: () => !!getActiveEditor()?.hasTextFocus(), run: () => cyclicExpandWord(getActiveEditor()!) })
  C({ id: 'code.insertLiveTemplate', title: 'Insert Live Template…', category: 'Code', keys: 'Cmd+J', when: inPython, run: () => insertLiveTemplate(getActiveEditor()) })
  C({ id: 'editor.reformat', title: 'Reformat Code', category: 'Code', keys: 'Cmd+Alt+L', when: () => !!getActiveEditor(), run: editorAction('editor.action.formatDocument') })
  C({ id: 'editor.comment', title: 'Comment with Line Comment', category: 'Code', run: editorAction('editor.action.commentLine') })
  C({ id: 'editor.quickFix', title: 'Show Context Actions', category: 'Code', keys: 'Alt+Enter', when: () => !!getActiveEditor()?.hasTextFocus(), run: editorAction('editor.action.quickFix') })
  C({ id: 'editor.optimizeImports', title: 'Optimize Imports', category: 'Code', keys: 'Ctrl+Alt+O', when: () => !!getActiveEditor(), run: () => ruffRewrite(true) })
  C({ id: 'editor.fixAll', title: 'Fix All Ruff Problems', category: 'Code', run: () => ruffRewrite(false) })
  C({ id: 'deploy.upload', title: 'Upload to Default Server', category: 'Tools', when: () => !!defaultServer() && !!currentFile(), run: () => { const f = currentFile(); if (f) void uploadPaths([f]) } })
  C({ id: 'app.about', title: 'About PyTechie', category: 'Help', run: showAbout })
  C({ id: 'context.save', title: 'Save Context…', category: 'Tools', when: hasProject, run: () => void saveContext() })
  C({ id: 'context.load', title: 'Load Context…', category: 'Tools', when: hasProject, run: () => void loadContext() })
  C({ id: 'context.clear', title: 'Clear Context', category: 'Tools', when: hasProject, run: () => void clearContext() })
  C({ id: 'context.delete', title: 'Delete Context…', category: 'Tools', when: hasProject, run: () => void deleteContext() })
  C({ id: 'task.switch', title: 'Switch Task…', category: 'Tools', keys: 'Alt+Shift+T', when: hasProject, run: () => void switchTask() })
  C({ id: 'settings.export', title: 'Export Settings…', category: 'File', run: () => void exportSettings() })
  C({ id: 'settings.import', title: 'Import Settings…', category: 'File', run: () => void importSettings() })
  C({ id: 'code.updateCopyright', title: 'Update Copyright', category: 'Code', when: () => !!currentFile()?.endsWith('.py'), run: () => void updateCopyright() })
  C({ id: 'code.updateCopyrightProject', title: 'Update Copyright in Project', category: 'Code', when: hasProject, run: () => void updateProjectCopyright() })
  C({ id: 'code.locateDuplicates', title: 'Locate Duplicates…', category: 'Code', when: hasProject, run: () => void locateDuplicates() })
  C({ id: 'bdd.runFeature', title: 'Run Feature File', category: 'Run', when: () => !!currentFile()?.endsWith('.feature'), run: () => { const f = currentFile(); if (f) void runFeature(f) } })
  const pyFile = (): boolean => !!currentFile()?.endsWith('.py')
  C({ id: 'diagram.classes', title: 'Show Class Diagram', category: 'Tools', keys: 'Cmd+Alt+Shift+U', when: pyFile, run: () => { const f = currentFile(); if (f) showClassDiagram([f], basename(f)) } })
  C({ id: 'diagram.project', title: 'Show Project Class Diagram', category: 'Tools', when: hasProject, run: () => { const r = getState().project; if (r) showClassDiagram([r.root], r.name) } })
  C({ id: 'diagram.fastapi', title: 'Show FastAPI Dependency Graph', category: 'Tools', when: hasProject, run: () => showFastApiGraph() })
  const isDjango = (): boolean => !!getState().django
  C({ id: 'django.manageTask', title: 'Run manage.py Task…', category: 'Tools', keys: 'Alt+R', when: isDjango, run: () => void runManageTask() })
  C({ id: 'django.newApp', title: 'New Django App…', category: 'Tools', when: isDjango, run: () => void newDjangoApp() })
  C({ id: 'django.newModel', title: 'New Django Model…', category: 'Tools', when: isDjango, run: () => void newModel() })
  C({ id: 'django.newView', title: 'New Django View…', category: 'Tools', when: isDjango, run: () => void newView() })
  C({ id: 'django.makemigrations', title: 'Django: makemigrations', category: 'Tools', when: isDjango, run: () => void runManageTask('makemigrations') })
  C({ id: 'django.migrate', title: 'Django: migrate', category: 'Tools', when: isDjango, run: () => void runManageTask('migrate') })
  C({ id: 'django.tool', title: 'Django', category: 'View', when: isDjango, run: () => showTool('django') })
  C({ id: 'deploy.remoteHost', title: 'Remote Host', category: 'Tools', when: hasProject, run: () => showTool('remoteHost') })
  C({ id: 'typecheck.file', title: 'Type Check Current File', category: 'Code', when: () => !!currentFile()?.endsWith('.py'), run: () => { const f = currentFile(); if (f) void typeCheckFile(f, true) } })
  C({ id: 'editor.ruffFixCode', title: 'Ruff: Fix Code', category: 'Code', run: (code) => ruffRewrite(false, String(code)) })
  C({ id: 'bookmark.toggle', title: 'Toggle Bookmark', category: 'Navigate', keys: 'F3', when: () => !!getActiveEditor(), run: toggleBookmark })
  C({ id: 'bookmark.mnemonic', title: 'Toggle Bookmark with Mnemonic…', category: 'Navigate', keys: 'Alt+F3', when: () => !!getActiveEditor(), run: () => {
    const f = currentFile()
    if (f) void editBookmark(f, getState().cursor.line)
  } })
  C({ id: 'bookmark.showAll', title: 'Show All Bookmarks', category: 'Navigate', keys: 'Cmd+F3', run: () => showTool('bookmarks') })
  for (const d of '0123456789')
    C({ id: `bookmark.goto${d}`, title: `Go to Bookmark ${d}`, category: 'Navigate', keys: `Ctrl+${d}`, run: () => {
      const b = getState().cfg.bookmarks.find((x) => x.mnemonic === d)
      if (b) void openFile(b.path, { line: b.line })
      else notify('info', `No bookmark with mnemonic ${d}`, 'Add one with ⌥F3.')
    } })
  // run & debug
  C({ id: 'run.run', title: 'Run', category: 'Run', keys: 'Ctrl+R', when: hasProject, run: () => runSvc.run() })
  C({ id: 'run.debug', title: 'Debug', category: 'Run', keys: 'Ctrl+D', when: hasProject, run: () => runSvc.run(undefined, true) })
  C({ id: 'run.coverage', title: 'Run with Coverage', category: 'Run', when: hasProject, run: () => runSvc.run(undefined, false, 0, { coverage: true }) })
  C({ id: 'run.coverageFile', title: 'Run Current File with Coverage', category: 'Run', when: hasProject, run: () => {
    const f = currentFile()
    if (f) void runSvc.run(runSvc.fileConfig(f), false, 0, { coverage: true })
  } })
  C({ id: 'coverage.toggle', title: 'Show Coverage in Editor', category: 'Run', run: () => setState((s) => ({ showCoverage: !s.showCoverage })) })
  C({ id: 'run.runFile', title: 'Run Current File', category: 'Run', keys: 'Ctrl+Shift+R', when: hasProject, run: () => {
    const f = currentFile()
    if (f) void runSvc.run(runSvc.fileConfig(f))
  } })
  C({ id: 'run.debugFile', title: 'Debug Current File', category: 'Run', keys: 'Ctrl+Shift+D', when: hasProject, run: () => {
    const f = currentFile()
    if (f) void runSvc.run(runSvc.fileConfig(f), true)
  } })
  C({ id: 'run.stop', title: 'Stop', category: 'Run', keys: 'Cmd+F2', run: () => runSvc.stop() })
  C({ id: 'run.editConfigs', title: 'Edit Run Configurations…', category: 'Run', run: () => openDialog('runConfigs') })
  C({ id: 'tests.runAll', title: 'Run All Tests (pytest)', category: 'Run', when: hasProject, run: () => runSvc.run({ id: 'all-tests', name: 'All tests', type: 'pytest', target: '', args: '', env: {}, cwd: '' }) })
  C({ id: 'dbg.toggleBreakpoint', title: 'Toggle Line Breakpoint', category: 'Run', keys: 'Cmd+F8', when: () => !!getActiveEditor(), run: () => {
    const f = currentFile()
    if (f) void runSvc.toggleBreakpoint(f, getState().cursor.line)
  } })
  C({ id: 'dbg.resume', title: 'Resume Program', category: 'Run', keys: 'Cmd+Alt+R', when: isDebugging, run: () => runSvc.step('continue') })
  C({ id: 'console.attachDebugger', title: 'Attach Debugger to Python Console', category: 'Run', when: hasProject, run: () => runSvc.attachToConsole() })
  C({ id: 'dbg.jumpToCursor', title: 'Jump to Cursor', category: 'Run', keys: 'Alt+Shift+F9', when: isDebugStopped, run: () => { const p = currentFile(); const pos = getActiveEditor()?.getPosition(); if (p && pos) void runSvc.jumpToCursor(p, pos.lineNumber) } })
  C({ id: 'dbg.pause', title: 'Pause Program', category: 'Run', when: isDebugging, run: () => runSvc.step('pause') })
  C({ id: 'dbg.stepOver', title: 'Step Over', category: 'Run', keys: 'F8', when: isDebugStopped, run: () => runSvc.step('next') })
  C({ id: 'dbg.stepInto', title: 'Step Into', category: 'Run', keys: 'F7', when: isDebugStopped, run: () => runSvc.step('stepIn') })
  C({ id: 'dbg.stepOut', title: 'Step Out', category: 'Run', keys: 'Shift+F8', when: isDebugStopped, run: () => runSvc.step('stepOut') })
  C({ id: 'dbg.smartStepInto', title: 'Smart Step Into', category: 'Run', keys: 'Shift+F7', when: isDebugStopped, run: () => runSvc.smartStepInto() })
  C({ id: 'dbg.runToCursor', title: 'Run to Cursor', category: 'Run', keys: 'Alt+F9', when: isDebugStopped, run: () => { const p = currentFile(); const pos = getActiveEditor()?.getPosition(); if (p && pos) void runSvc.runToCursor(p, pos.lineNumber) } })
  C({ id: 'dbg.muteBreakpoints', title: 'Mute Breakpoints', category: 'Run', run: () => runSvc.toggleMute() })
  C({ id: 'dbg.viewBreakpoints', title: 'View Breakpoints…', category: 'Run', keys: 'Cmd+Shift+F8', run: () => { showTool('debug'); setTimeout(() => window.dispatchEvent(new CustomEvent('pytechie:debugTab', { detail: 'breakpoints' })), 50) } })
  C({ id: 'dbg.editBreakpoint', title: 'Edit Breakpoint at Caret…', category: 'Run', when: () => !!currentFile(), run: () => { const p = currentFile(); const pos = getActiveEditor()?.getPosition(); if (p && pos) void runSvc.editBreakpoint(p, pos.lineNumber) } })
  C({ id: 'dbg.attach', title: 'Attach to debugpy…', category: 'Run', when: hasProject, run: () => runSvc.attach() })
  C({ id: 'run.stopAll', title: 'Stop All', category: 'Run', keys: 'Cmd+Shift+F2', run: () => runSvc.stopAll() })
  C({ id: 'console.runSelection', title: 'Execute Selection in Python Console', category: 'Run', keys: 'Alt+Shift+E', when: () => !!getActiveEditor(), run: () => {
    const ed = getActiveEditor()
    const code = selectedText() || (ed?.getModel()?.getLineContent(ed.getPosition()?.lineNumber ?? 1) ?? '')
    showTool('console')
    window.dispatchEvent(new CustomEvent('pytechie:consoleRun', { detail: code }))
  } })
  // tool windows
  const tw = (id: string, title: string, keys?: string): void => void C({ id: `tw.${id}`, title: `Show ${title}`, category: 'View', keys, run: () => showTool(id, true) })
  tw('project', 'Project', 'Cmd+1')
  tw('commit', 'Commit', 'Cmd+0')
  tw('run', 'Run', 'Cmd+4')
  tw('debug', 'Debug', 'Cmd+5')
  tw('problems', 'Problems', 'Cmd+6')
  tw('structure', 'Structure', 'Cmd+7')
  tw('git', 'Git Log', 'Cmd+9')
  tw('terminal', 'Terminal', 'Alt+F12')
  tw('console', 'Python Console')
  tw('packages', 'Python Packages')
  tw('todo', 'TODO')
  tw('ai', 'AI Assistant')
  tw('sciview', 'SciView')
  tw('bookmarks', 'Bookmarks')
  tw('history', 'Local History')
  tw('services', 'Services')
  tw('database', 'Database')
  tw('dbOutput', 'Database Output')
  tw('notifications', 'Notifications')
  C({ id: 'view.hideAll', title: 'Hide All Tool Windows', category: 'View', keys: 'Cmd+Shift+F12', run: () => setState((s) => {
    const any = s.tool.left || s.tool.right || s.tool.bottom
    return { tool: any ? { left: null, right: null, bottom: null } : { left: 'project', right: null, bottom: null } }
  }) })
  C({ id: 'view.zen', title: 'Toggle Distraction-Free Mode', category: 'View', run: () => setState((s) => ({ zen: !s.zen, tool: s.zen ? s.tool : { left: null, right: null, bottom: null } })) })
  C({ id: 'view.zoomIn', title: 'Zoom In', category: 'View', keys: 'Cmd+=', run: () => setState((s) => ({ zoom: Math.min(s.zoom + 1, 8) })) })
  C({ id: 'view.zoomOut', title: 'Zoom Out', category: 'View', keys: 'Cmd+-', run: () => setState((s) => ({ zoom: Math.max(s.zoom - 1, -4) })) })
  C({ id: 'view.zoomReset', title: 'Reset Zoom', category: 'View', keys: 'Cmd+Alt+0', run: () => setState({ zoom: 0 }) })
  C({ id: 'view.theme', title: 'Switch Theme…', category: 'View', run: () => openDialog('search', { mode: 'themes' }) })
  // python
  C({ id: 'python.interpreter', title: 'Python Interpreter…', category: 'Tools', when: hasProject, run: () => openDialog('interpreter') })
  C({ id: 'python.createEnv', title: 'Create Virtual Environment…', category: 'Tools', when: hasProject, run: () => openDialog('createEnv') })
  C({ id: 'python.installPackage', title: 'Install Package…', category: 'Tools', run: async (pkg) => {
    if (typeof pkg === 'string') await installPackages([pkg])
    else showTool('packages')
  } })
  C({ id: 'python.installRequirements', title: 'Install Requirements (requirements.txt)', category: 'Tools', when: hasProject, run: async () => {
    const req = joinPath(getState().project!.root, 'requirements.txt')
    if (!(await invoke<boolean>('fs:exists', req))) return notify('warning', 'No requirements.txt in the project root')
    showTool('packages')
    await installPackages(['-r', req])
  } })
  C({ id: 'tools.lintProject', title: 'Inspect Code (Ruff, whole project)', category: 'Tools', when: hasProject, run: async () => {
    showTool('problems')
    window.dispatchEvent(new Event('pytechie:inspectProject'))
  } })
  C({ id: 'tools.reinstall', title: 'Reinstall PyTechie Tools (jedi, ruff, debugpy)', category: 'Tools', run: async () => {
    setState({ toolsReady: false })
    notify('info', 'Installing PyTechie tools…')
    const ok = await invoke<boolean>('tools:ensure')
    setState({ toolsReady: ok })
  } })
  // git
  C({ id: 'vcs.commit', title: 'Commit…', category: 'Git', keys: 'Cmd+K', when: hasProject, run: () => showTool('commit') })
  C({ id: 'vcs.push', title: 'Push', category: 'Git', keys: 'Cmd+Shift+K', when: () => getState().git.isRepo, run: git.push })
  C({ id: 'vcs.pull', title: 'Pull', category: 'Git', keys: 'Cmd+T', when: () => getState().git.isRepo, run: git.pull })
  C({ id: 'vcs.fetch', title: 'Fetch', category: 'Git', when: () => getState().git.isRepo, run: git.fetchAll })
  C({ id: 'vcs.branches', title: 'Branches…', category: 'Git', when: () => getState().git.isRepo, run: () => openDialog('branches') })
  const inRepoFile = (): boolean => getState().git.isRepo && !!currentFile()
  C({ id: 'git.annotate', title: 'Annotate with Git Blame', category: 'Git', when: inRepoFile, run: () => void git.toggleAnnotate(currentFile()!) })
  C({ id: 'git.fileHistory', title: 'Show History', category: 'Git', when: inRepoFile, run: () => git.fileHistory(currentFile()!) })
  C({ id: 'git.selectionHistory', title: 'Show History for Selection', category: 'Git', when: inRepoFile, run: () => { const s = getActiveEditor()?.getSelection(); if (s) void git.selectionHistory(currentFile()!, s.startLineNumber, s.endLineNumber) } })
  C({ id: 'git.compareWithBranch', title: 'Compare with Branch…', category: 'Git', when: inRepoFile, run: () => void git.compareWithBranch(currentFile()!) })
  C({ id: 'git.compareWithRevision', title: 'Compare with Revision…', category: 'Git', when: inRepoFile, run: () => void git.compareWithRevision(currentFile()!) })
  C({ id: 'vcs.init', title: 'Create Git Repository', category: 'Git', when: () => hasProject() && !getState().git.isRepo, run: git.initRepo })
  // AI
  C({ id: 'ai.explain', title: 'AI: Explain Code', category: 'AI', run: ai.explain })
  C({ id: 'ai.docstring', title: 'AI: Generate Docstrings', category: 'AI', run: ai.docstring })
  C({ id: 'ai.tests', title: 'AI: Generate Tests', category: 'AI', run: ai.generateTests })
  C({ id: 'ai.refactor', title: 'AI: Suggest Refactoring', category: 'AI', run: ai.refactor })
  C({ id: 'ai.findProblems', title: 'AI: Find Problems', category: 'AI', run: ai.findProblems })
  C({ id: 'ai.fixProblem', title: 'AI: Fix Problem', category: 'AI', run: (path, line, msg) => ai.fixProblem(String(path), Number(line), String(msg)) })
  C({ id: 'ai.toggleInline', title: 'AI: Toggle Inline Code Completion', category: 'AI', run: async () => {
    const s = getState().settings!
    await updateSettings({ ai: { ...s.ai, inlineCompletion: !s.ai.inlineCompletion } })
    notify('info', `AI inline completion ${!s.ai.inlineCompletion ? 'enabled' : 'disabled'}`)
  } })
}

async function ruffRewrite(organizeImports: boolean, code?: string): Promise<void> {
  const ed = getActiveEditor()
  const model = ed?.getModel()
  if (!ed || !model) return
  try {
    const text = await invoke<string>('ruff:fix', uriPath(model.uri), model.getValue(), code ?? getState().settings?.ruffSelect ?? '', organizeImports)
    if (text !== model.getValue()) ed.executeEdits('ruff', [{ range: model.getFullModelRange(), text }])
    scheduleAnalysis(uriPath(model.uri), 50)
  } catch (e) {
    notify('error', 'Ruff', errorText(e))
  }
}

async function findUsages(): Promise<void> {
  const ed = getActiveEditor()
  const model = ed?.getModel()
  const pos = ed?.getPosition()
  if (!ed || !model || !pos) return
  const word = model.getWordAtPosition(pos)?.word ?? ''
  const s = getState()
  const refs = await invoke<Array<{ path: string; line: number; column: number; name: string; code: string }>>('insight:request', 'references', {
    source: model.getValue(), path: uriPath(model.uri), root: s.project?.root, python: s.interpreter?.path, line: pos.lineNumber, column: pos.column - 1
  }).catch((e) => {
    notify('warning', 'Find Usages', errorText(e))
    return []
  })
  setState({ search: { query: `Usages of ${word}`, opts: {}, hits: refs.filter((r) => r.path).map((r) => ({ path: r.path, line: r.line, column: r.column + 1, length: r.name.length, text: r.code })) } })
  showTool('find')
}

async function toggleBookmark(): Promise<void> {
  const f = currentFile()
  if (!f) return
  const line = getState().cursor.line
  const list = getState().cfg.bookmarks
  const exists = list.some((b) => b.path === f && b.line === line)
  await updateProjectCfg({ bookmarks: exists ? list.filter((b) => !(b.path === f && b.line === line)) : [...list, { path: f, line }] })
}

export function App(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const project = useStore((s) => s.project)
  const zoom = useStore((s) => s.zoom)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let disposed = false
    void (async () => {
      const s = await invoke<Settings>('settings:load')
      if (disposed) return
      setState({ settings: s, toolDefs: BUILTIN_TOOLS })
      applyTheme(s.theme, monaco)
      setupMonaco()
      registerBuiltinCommands()
      const st = await invoke<{ ready: boolean }>('tools:status')
      setState({ toolsReady: st.ready })
      await loadPlugins()
      const q = new URLSearchParams(location.search).get('project')
      if (q) {
        const isFile = /\.[A-Za-z0-9]+$/.test(q) && !(await invoke<{ isDir: boolean }>('fs:stat', q).then((x) => x.isDir).catch(() => false))
        if (isFile) {
          await openProject(q.replace(/\/[^/]+$/, ''))
          await openFile(q)
        } else await openProject(q)
      }
      setReady(true)
    })()
    const offs = [
      installMcp(), // answers the MCP server's tool calls for this window's project
      installKeymap(),
      on<string>('menu:command', (id) => void executeCommand(id)),
      on<boolean>('tools:ready', (ok) => {
        setState({ toolsReady: ok })
        notify('success', 'PyTechie tools are ready', 'Code insight, Ruff and the debugger are now available.')
        void invoke('insight:restart')
        void refreshDjango() // detection needs the helper, which may not have been ready at project open
        for (const p of Object.keys(getState().outlines)) scheduleAnalysis(p, 100)
      }),
      on<string>('tools:log', (line) => setState({ statusMessage: line.trim().split('\n').pop()?.slice(0, 100) ?? '' })),
      onDidSave((p) => void typeCheckFile(p)),
      onDidSave((p) => p.endsWith('.py') && void refreshDjango()), // settings, urls, models and views shape the Django view
      onDidSave((p) => p.endsWith('.py') && invalidateBdd()), // step definitions may have changed
      onDidSave((p, _c, auto) => !auto && void runWatchers(p)), // watchers may rewrite the file: not while typing
      on<string[]>('fs:changed', (paths) => {
        void reloadFromDisk(paths)
        // the .pml was edited (in an editor tab or outside): use its settings from now on
        const root = getState().project?.root
        if (root && paths.some((p) => p.endsWith('.pml') && p.slice(0, p.lastIndexOf('/')) === root))
          void invoke<ProjectConfig>('project:load', root).then((cfg) => setState({ cfg }))
        window.dispatchEvent(new CustomEvent('pytechie:fsChanged', { detail: paths }))
      }),
      useStore.subscribe((s, prev) => {
        if (s.tabs !== prev.tabs) void persistTabs()
        if (s.settings && s.settings.theme !== prev.settings?.theme) applyTheme(s.settings.theme, monaco)
        if (s.settings?.spellcheck !== prev.settings?.spellcheck || s.settings?.userDictionary !== prev.settings?.userDictionary || s.cfg.dictionary !== prev.cfg.dictionary) recheckSpelling()
        if (s.dirty !== prev.dirty) {
          // tell the main process, so closing the window saves first (see app.saveAndClose)
          const dirty = Object.values(s.dirty).some(Boolean)
          if (dirty !== reportedDirty) {
            reportedDirty = dirty
            void invoke('window:setDirty', dirty)
          }
        }
      })
    ]
    const blur = (): void => {
      if (getState().settings?.autoSave) void saveAll()
    }
    window.addEventListener('blur', blur)
    return () => {
      disposed = true
      offs.forEach((o) => o())
      window.removeEventListener('blur', blur)
      closeDialog()
    }
  }, [])

  useEffect(() => {
    if (!settings) return
    document.documentElement.style.setProperty('--ui', `${settings.uiFontSize}px`)
    document.documentElement.dataset.platform = platform
  }, [settings?.uiFontSize])

  useEffect(() => {
    // native page zoom: CSS zoom would break Monaco's mouse-to-text coordinate mapping
    void invoke('window:zoom', zoom * 0.5)
  }, [zoom])

  if (!settings || !ready) return null
  return (
    <>
      {project ? <Ide /> : <Welcome />}
      <DialogHost />
      <MenuHost />
      <ModalHost />
      <Toasts />
    </>
  )
}
