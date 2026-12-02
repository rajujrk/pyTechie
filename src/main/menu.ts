import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { acceleratorFor } from '../shared/keymap'
import { isMac } from './platform'

/** The native menu (the app menu on macOS, File / Help on Windows and Linux). Items dispatch command ids to the
 *  focused window's command registry; shortcuts are shown in each platform's keymap. */
export function buildMenu(newWindow: () => void): void {
  const cmd = (id: string, label: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator: acceleratorFor(id, accelerator, isMac),
    // registerAccelerator:false keeps shortcuts owned by the renderer keymap (incl. Monaco)
    registerAccelerator: false,
    click: (_i, win) => (win as BrowserWindow | undefined)?.webContents.send('menu:command', id)
  })
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const appMenu: MenuItemConstructorOptions = {
      label: app.name,
      submenu: [
        cmd('app.about', 'About PyTechie'),
        sep,
        cmd('settings.open', 'Settings…', 'Cmd+,'),
        {
          label: 'Manage IDE Settings',
          submenu: [cmd('settings.export', 'Export Settings…'), cmd('settings.import', 'Import Settings…')]
        },
        cmd('plugins.open', 'Plugins…'),
        sep,
        { role: 'services' },
        sep,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        sep,
        { role: 'quit' }
      ]
    }
  // Windows / Linux: Settings, Plugins and Exit live in File; About in Help
  const fileExtras: MenuItemConstructorOptions[] = isMac
    ? []
    : [
        sep,
        cmd('settings.open', 'Settings…', 'Cmd+,'),
        { label: 'Manage IDE Settings', submenu: [cmd('settings.export', 'Export Settings…'), cmd('settings.import', 'Import Settings…')] },
        cmd('plugins.open', 'Plugins…'),
        sep,
        { role: 'quit', label: 'Exit' }
      ]
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu] : []),
    {
      label: 'File',
      submenu: [
        cmd('project.new', 'New Project…'),
        cmd('file.new', 'New File…', 'Cmd+N'),
        cmd('scratch.new', 'New Scratch File', 'Cmd+Shift+N'),
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+Alt+N', click: () => newWindow() },
        sep,
        cmd('project.open', 'Open…', 'Cmd+O'),
        cmd('vcs.clone', 'Get from Version Control…'),
        cmd('project.recent', 'Recent Projects…'),
        sep,
        cmd('file.save', 'Save', 'Cmd+S'),
        cmd('file.saveAll', 'Save All', 'Cmd+Alt+S'),
        sep,
        cmd('editor.closeTab', 'Close Tab', 'Cmd+W'),
        cmd('project.close', 'Close Project'),
        ...fileExtras
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        sep,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        sep,
        cmd('editor.find', 'Find…', 'Cmd+F'),
        cmd('editor.replace', 'Replace…', 'Cmd+R'),
        cmd('search.inFiles', 'Find in Files…', 'Cmd+Shift+F'),
        cmd('search.replaceInFiles', 'Replace in Files…', 'Cmd+Shift+R'),
        cmd('search.structural', 'Search Structurally…')
      ]
    },
    {
      label: 'View',
      submenu: [
        cmd('tw.project', 'Project', 'Cmd+1'),
        cmd('tw.commit', 'Commit', 'Cmd+0'),
        cmd('tw.structure', 'Structure', 'Cmd+7'),
        cmd('tw.packages', 'Python Packages'),
        cmd('tw.run', 'Run', 'Cmd+4'),
        cmd('tw.debug', 'Debug', 'Cmd+5'),
        cmd('tw.terminal', 'Terminal', 'Alt+F12'),
        cmd('tw.console', 'Python Console'),
        cmd('tw.problems', 'Problems', 'Cmd+6'),
        cmd('tw.todo', 'TODO'),
        cmd('tw.git', 'Git Log', 'Cmd+9'),
        cmd('tw.ai', 'AI Assistant'),
        cmd('tw.sciview', 'Variables & Plots'),
        sep,
        cmd('view.hideAll', 'Hide All Tool Windows', 'Cmd+Shift+F12'),
        cmd('view.zen', 'Distraction-Free Mode'),
        cmd('view.zoomIn', 'Zoom In', 'Cmd+='),
        cmd('view.zoomOut', 'Zoom Out', 'Cmd+-'),
        cmd('view.zoomReset', 'Actual Size', 'Cmd+Alt+0'),
        sep,
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'Navigate',
      submenu: [
        cmd('search.everywhere', 'Search Everywhere  (⇧⇧)'),
        cmd('goto.file', 'Go to File…', 'Cmd+Shift+O'),
        cmd('goto.symbol', 'Go to Symbol…', 'Cmd+Alt+O'),
        cmd('goto.line', 'Go to Line…', 'Cmd+L'),
        cmd('goto.recent', 'Recent Files…', 'Cmd+E'),
        cmd('action.find', 'Find Action…', 'Cmd+Shift+A'),
        sep,
        cmd('editor.gotoDefinition', 'Declaration', 'Cmd+B'),
        cmd('editor.findUsages', 'Find Usages', 'Alt+F7'),
        cmd('nav.typeHierarchy', 'Type Hierarchy', 'Ctrl+H'),
        cmd('nav.callHierarchy', 'Call Hierarchy', 'Ctrl+Alt+H'),
        cmd('nav.back', 'Back', 'Cmd+['),
        cmd('nav.forward', 'Forward', 'Cmd+]'),
        sep,
        cmd('bookmark.toggle', 'Toggle Bookmark', 'F3')
      ]
    },
    {
      label: 'Code',
      submenu: [
        cmd('editor.reformat', 'Reformat Code', 'Cmd+Alt+L'),
        cmd('editor.optimizeImports', 'Optimize Imports', 'Ctrl+Alt+O'),
        cmd('editor.fixAll', 'Fix All Ruff Problems'),
        cmd('code.locateDuplicates', 'Locate Duplicates…'),
        cmd('code.updateCopyright', 'Update Copyright'),
        cmd('editor.comment', 'Comment with Line Comment', 'Cmd+/'),
        sep,
        cmd('editor.quickFix', 'Show Context Actions', 'Alt+Enter'),
        cmd('code.generate', 'Generate…'),
        cmd('code.overrideMethods', 'Override Methods…', 'Ctrl+O'),
        cmd('code.implementMethods', 'Implement Methods…', 'Ctrl+I'),
        cmd('editor.completeStatement', 'Complete Current Statement', 'Cmd+Shift+Enter'),
        cmd('editor.cyclicExpandWord', 'Cyclic Expand Word', 'Alt+/'),
        cmd('code.surroundWith', 'Surround With…', 'Cmd+Alt+T'),
        cmd('code.insertLiveTemplate', 'Insert Live Template…', 'Cmd+J'),
        sep,
        cmd('ai.explain', 'AI: Explain Code'),
        cmd('ai.docstring', 'AI: Generate Docstring'),
        cmd('ai.tests', 'AI: Generate Tests'),
        cmd('ai.refactor', 'AI: Suggest Refactoring'),
        cmd('ai.findProblems', 'AI: Find Problems')
      ]
    },
    {
      label: 'Refactor',
      submenu: [
        cmd('refactor.this', 'Refactor This…', 'Ctrl+T'),
        sep,
        cmd('editor.rename', 'Rename…', 'Shift+F6'),
        cmd('refactor.changeSignature', 'Change Signature…', 'Cmd+F6'),
        cmd('refactor.move', 'Move…', 'F6'),
        sep,
        cmd('refactor.extractVariable', 'Extract Variable…', 'Cmd+Alt+V'),
        cmd('refactor.extractMethod', 'Extract Method…', 'Cmd+Alt+M'),
        cmd('refactor.inline', 'Inline…', 'Cmd+Alt+N')
      ]
    },
    {
      label: 'Run',
      submenu: [
        cmd('run.run', 'Run', 'Ctrl+R'),
        cmd('run.debug', 'Debug', 'Ctrl+D'),
        cmd('run.runFile', 'Run Current File', 'Ctrl+Shift+R'),
        cmd('run.debugFile', 'Debug Current File', 'Ctrl+Shift+D'),
        cmd('run.stop', 'Stop', 'Cmd+F2'),
        cmd('run.editConfigs', 'Edit Configurations…'),
        sep,
        cmd('dbg.resume', 'Resume Program', 'Cmd+Alt+R'),
        cmd('dbg.pause', 'Pause Program'),
        cmd('dbg.stepOver', 'Step Over', 'F8'),
        cmd('dbg.stepInto', 'Step Into', 'F7'),
        cmd('dbg.stepOut', 'Step Out', 'Shift+F8'),
        cmd('dbg.toggleBreakpoint', 'Toggle Breakpoint', 'Cmd+F8'),
        sep,
        cmd('console.runSelection', 'Execute Selection in Python Console', 'Alt+Shift+E'),
        cmd('tests.runAll', 'Run All Tests')
      ]
    },
    {
      label: 'Tools',
      submenu: [
        cmd('python.interpreter', 'Python Interpreter…'),
        cmd('python.createEnv', 'Create Virtual Environment…'),
        cmd('python.installRequirements', 'Install Requirements'),
        {
          label: 'Python Packaging',
          submenu: [
            cmd('pm.syncRequirements', 'Sync Python Requirements…'),
            sep,
            cmd('pm.uvLock', 'uv: Lock'),
            cmd('pm.uvSync', 'uv: Sync Environment'),
            sep,
            cmd('pm.poetryLock', 'Poetry: Lock'),
            cmd('pm.poetryUpdate', 'Poetry: Update Dependencies'),
            sep,
            cmd('pm.pipenvLock', 'Pipenv: Lock'),
            cmd('pm.pipenvInstall', 'Pipenv: Install from Pipfile'),
            sep,
            cmd('pm.hatchRun', 'Hatch: Run Script…'),
            sep,
            cmd('pm.condaExport', 'Conda: Export environment.yml'),
            cmd('pm.condaUpdate', 'Conda: Update from environment.yml')
          ]
        },
        {
          label: 'Tasks & Contexts',
          submenu: [
            cmd('task.switch', 'Switch Task…', 'Alt+Shift+T'),
            sep,
            cmd('context.save', 'Save Context…'),
            cmd('context.load', 'Load Context…'),
            cmd('context.clear', 'Clear Context'),
            cmd('context.delete', 'Delete Context…')
          ]
        },
        {
          label: 'Diagrams',
          submenu: [
            cmd('diagram.classes', 'Show Class Diagram', 'Alt+Shift+Cmd+U'),
            cmd('diagram.project', 'Show Project Class Diagram'),
            cmd('diagram.fastapi', 'Show FastAPI Dependency Graph')
          ]
        },
        {
          label: 'Django',
          submenu: [
            cmd('django.manageTask', 'Run manage.py Task…', 'Alt+R'),
            cmd('django.newApp', 'New Django App…'),
            cmd('django.newModel', 'New Model…'),
            cmd('django.newView', 'New View…'),
            sep,
            cmd('django.makemigrations', 'makemigrations'),
            cmd('django.migrate', 'migrate'),
            sep,
            cmd('django.tool', 'Django Tool Window')
          ]
        },
        cmd('tools.lintProject', 'Inspect Code (Ruff)'),
        cmd('tools.cleanCompiled', 'Clean Python Compiled Files'),
        cmd('tools.reinstall', 'Reinstall PyTechie Tools')
      ]
    },
    {
      label: 'Git',
      submenu: [
        cmd('vcs.commit', 'Commit…', 'Cmd+K'),
        cmd('vcs.push', 'Push…', 'Cmd+Shift+K'),
        cmd('vcs.pull', 'Pull', 'Cmd+T'),
        cmd('vcs.fetch', 'Fetch'),
        cmd('vcs.branches', 'Branches…'),
        cmd('vcs.init', 'Create Git Repository')
      ]
    },
    ...(isMac ? [{ role: 'windowMenu' } as MenuItemConstructorOptions] : []),
    {
      role: 'help',
      submenu: [
        cmd('help.shortcuts', 'Keyboard Shortcuts'),
        { label: 'Python Documentation', click: () => shell.openExternal('https://docs.python.org/3/') },
        ...(isMac ? [] : [sep, cmd('app.about', 'About PyTechie')])
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
