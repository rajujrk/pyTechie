import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from 'electron'

/** Native macOS menu. Items dispatch command ids to the focused window's command registry. */
export function buildMenu(newWindow: () => void): void {
  const cmd = (id: string, label: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    // registerAccelerator:false keeps shortcuts owned by the renderer keymap (incl. Monaco)
    registerAccelerator: false,
    click: (_i, win) => (win as BrowserWindow | undefined)?.webContents.send('menu:command', id)
  })
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        sep,
        cmd('settings.open', 'Settings…', 'Cmd+,'),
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
    },
    {
      label: 'File',
      submenu: [
        cmd('project.new', 'New Project…'),
        cmd('file.new', 'New File…', 'Cmd+N'),
        cmd('scratch.new', 'New Scratch File', 'Cmd+Shift+N'),
        { label: 'New Window', accelerator: 'Cmd+Shift+Alt+N', click: () => newWindow() },
        sep,
        cmd('project.open', 'Open…', 'Cmd+O'),
        cmd('vcs.clone', 'Get from Version Control…'),
        cmd('project.recent', 'Recent Projects…'),
        sep,
        cmd('file.save', 'Save', 'Cmd+S'),
        cmd('file.saveAll', 'Save All', 'Cmd+Alt+S'),
        sep,
        cmd('editor.closeTab', 'Close Tab', 'Cmd+W'),
        cmd('project.close', 'Close Project')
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
        cmd('search.replaceInFiles', 'Replace in Files…', 'Cmd+Shift+R')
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
        cmd('editor.comment', 'Comment with Line Comment', 'Cmd+/'),
        sep,
        cmd('ai.explain', 'AI: Explain Code'),
        cmd('ai.docstring', 'AI: Generate Docstring'),
        cmd('ai.tests', 'AI: Generate Tests'),
        cmd('ai.refactor', 'AI: Suggest Refactoring'),
        cmd('ai.findProblems', 'AI: Find Problems')
      ]
    },
    { label: 'Refactor', submenu: [cmd('editor.rename', 'Rename…', 'Shift+F6')] },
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
        cmd('tools.lintProject', 'Inspect Code (Ruff)'),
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
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        cmd('help.shortcuts', 'Keyboard Shortcuts'),
        { label: 'Python Documentation', click: () => shell.openExternal('https://docs.python.org/3/') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
