import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron'
import { handlers as aiHandlers } from './ai'
import { handlers as dapHandlers, stopAll as stopDebug } from './dap'
import { handlers as dbHandlers, stopDb } from './db'
import { handlers as dockerHandlers } from './docker'
import { closeRemotes, handlers as remoteHandlers } from './remote'
import { handlers as remoteInterpHandlers } from './remoteInterp'
import { isMac, isWin, slashDeep } from './platform'
import { handlers as mcpHandlers, startMcpFromSettings, stopMcp } from './mcp'
import { projectRootOf } from './projectFile'
import { handlers as fsHandlers } from './fsops'
import { handlers as gitHandlers } from './git'
import { handlers as insightHandlers } from './helper'
import { handlers as kernelHandlers, shutdownAll as stopKernels } from './kernel'
import { buildMenu } from './menu'
import { handlers as pluginHandlers, killPluginProcesses } from './plugins'
import { handlers as ptyHandlers, killAll as killTerms } from './pty'
import { ensureTools, handlers as pythonHandlers, toolsDir } from './python'
import { handlers as runHandlers, stopAll as stopRuns } from './runner'
import { addRecent, getSecret, hasSecret, loadProject, loadSettings, recentProjects, removeRecent, saveProject, saveSettings, setSecret } from './settings'
import { appResource, resolveShellEnv } from './util'

type Handler = (e: IpcMainInvokeEvent, ...args: never[]) => unknown

// Close guard: windows whose page reported unsaved changes, and windows whose page finished saving.
const dirtyWindows = new WeakSet<BrowserWindow>()
const readyToClose = new WeakSet<BrowserWindow>()
let quitting = false

const coreHandlers: Record<string, Handler> = {
  'settings:load': () => loadSettings(),
  'settings:save': (_e, s: never) => saveSettings(s),
  'secret:set': (_e, key: never, value: never) => setSecret(key, value),
  'secret:has': (_e, key: never) => hasSecret(key),
  'recent:list': () => recentProjects(),
  'recent:add': (_e, p: never) => addRecent(p),
  'recent:remove': (_e, p: never) => removeRecent(p),
  'project:load': (_e, root: never) => loadProject(root),
  'project:save': (_e, root: never, cfg: never) => saveProject(root, cfg),
  'window:new': (_e, project?: never) => {
    createWindow(project) // return nothing: a BrowserWindow cannot be sent back over IPC
  },
  'window:setTitle': (e, title: never) => BrowserWindow.fromWebContents(e.sender)?.setTitle(title),
  'window:setRepresentedFile': (e, p: never) => BrowserWindow.fromWebContents(e.sender)?.setRepresentedFilename(p ?? ''),
  'window:zoom': (e, level: never) => e.sender.setZoomLevel(level),
  'window:setDirty': (e, dirty: never) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w) return
    if (dirty) dirtyWindows.add(w)
    else dirtyWindows.delete(w)
    w.setDocumentEdited(!!dirty) // macOS "unsaved" dot in the close button
  },
  // the page answers a close request: proceed after saving, or cancel (user chose Cancel)
  'window:close': (e, proceed: never) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w) return
    if (!proceed) {
      quitting = false
      return
    }
    readyToClose.add(w)
    w.close()
    if (quitting) app.quit() // the guarded close cancelled the original ⌘Q; resume it
  },
  'app:info': () => ({
    version: appVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    userData: app.getPath('userData'),
    toolsDir: toolsDir(),
    home: app.getPath('home'),
    hasAnthropicKey: !!getSecret('anthropic') || !!process.env.ANTHROPIC_API_KEY
  })
}

function registerAll(): void {
  const all: Record<string, Handler> = {
    ...coreHandlers,
    ...(fsHandlers as unknown as Record<string, Handler>),
    ...(pythonHandlers as unknown as Record<string, Handler>),
    ...(insightHandlers as unknown as Record<string, Handler>),
    ...(kernelHandlers as unknown as Record<string, Handler>),
    ...(runHandlers as unknown as Record<string, Handler>),
    ...(ptyHandlers as unknown as Record<string, Handler>),
    ...(dapHandlers as unknown as Record<string, Handler>),
    ...(gitHandlers as unknown as Record<string, Handler>),
    ...(aiHandlers as unknown as Record<string, Handler>),
    ...(pluginHandlers as unknown as Record<string, Handler>),
    ...(dbHandlers as unknown as Record<string, Handler>),
    ...(dockerHandlers as unknown as Record<string, Handler>),
    ...(remoteHandlers as unknown as Record<string, Handler>),
    ...(remoteInterpHandlers as unknown as Record<string, Handler>),
    ...(mcpHandlers as unknown as Record<string, Handler>)
  }
  // On Windows every path reaches the renderer as C:/a/b (see platform.ts); channels that return file contents or
  // data (a cell may hold a path-like string) pass through untouched.
  const RAW = /^(fs:readFile$|fs:readBase64$|git:show$|history:read$|db:|plugins:|ai:|kernel:)/
  for (const [channel, fn] of Object.entries(all)) {
    const shape = isWin && !RAW.test(channel) ? slashDeep : <T,>(v: T): T => v
    ipcMain.handle(channel, async (e, ...args) => {
      try {
        return { ok: true, value: shape(await fn(e, ...(args as never[]))) }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })
  }
}

const pendingOpen: string[] = []

function createWindow(project?: string): BrowserWindow {
  if (project) project = projectRootOf(project) // a .pml opens its project folder
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'PyTechie',
    // macOS: the toolbar is the title bar (traffic lights inset). Windows / Linux keep the native frame, which
    // carries the window buttons and the menu bar.
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 13 } } : { autoHideMenuBar: false, icon: appResource('resources', 'icon.png') }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14161b' : '#f5f6f8',
    vibrancy: undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // on for the Spelling inspection (webFrame.isWordMisspelled); <html spellcheck="false"> keeps squiggles out of inputs
      spellcheck: true
    }
  })
  win.once('ready-to-show', () => win.show())
  // links clicked inside the app open in the system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // The UI is a single page and never navigates. Any page loaded here would inherit window.api
  // (file access, running commands), so a clicked file:// link must never replace it.
  win.webContents.on('will-navigate', (ev, url) => {
    ev.preventDefault()
    if (/^https?:\/\//.test(url) && !(process.env.ELECTRON_RENDERER_URL && url.startsWith(process.env.ELECTRON_RENDERER_URL))) void shell.openExternal(url)
  })
  // Save unsaved work before the window closes (incl. ⌘Q). Only intercept when the page reported
  // unsaved changes, so a page that has not loaded or has crashed can always be closed.
  win.on('close', (e) => {
    if (readyToClose.has(win) || !dirtyWindows.has(win) || win.webContents.isCrashed()) return
    e.preventDefault()
    win.webContents.send('menu:command', 'app.saveAndClose')
  })
  const query = project ? { project } : undefined
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL + (project ? `?project=${encodeURIComponent(project)}` : ''))
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { query })
  return win
}

/** PyTechie's own version (app.getVersion() reports Electron's when launched via the entry script). */
function appVersion(): string {
  try {
    return (JSON.parse(readFileSync(appResource('package.json'), 'utf8')) as { version: string }).version
  } catch {
    return app.getVersion()
  }
}

/** A project folder or file passed on the command line (ignores flags and the app's own entry script). */
function projectFromArgv(argv = process.argv, cwd = process.cwd()): string | undefined {
  const own = new Set([resolve(app.getAppPath()), resolve(__dirname, 'index.js'), resolve(__dirname, '..', '..')])
  const args = argv.slice(1).map((a) => (a.startsWith('-') || a === '.' ? '' : resolve(cwd, a))).filter((a) => a && !own.has(a) && existsSync(a))
  return args.length ? args[args.length - 1] : undefined
}

app.setName('PyTechie')

// Windows and Linux start a new process for every file opened from the desktop (macOS sends open-file instead):
// that process hands its path to the running PyTechie and exits, so two IDEs never share settings or the MCP port
if (!isMac && !app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', (_e, argv, cwd) => {
  const path = projectFromArgv(argv, cwd)
  const win = BrowserWindow.getAllWindows()[0]
  if (path || !win) return void createWindow(path)
  if (win.isMinimized()) win.restore()
  win.focus()
})

app.on('open-file', (ev, path) => {
  ev.preventDefault()
  if (app.isReady()) createWindow(path)
  else pendingOpen.push(path)
})

app.whenReady().then(async () => {
  await resolveShellEnv()
  registerAll()
  void startMcpFromSettings()
  buildMenu(() => createWindow())
  if (pendingOpen.length) pendingOpen.splice(0).forEach((p) => createWindow(p))
  else createWindow(projectFromArgv())
  // provision jedi/ruff/debugpy in the background on first launch
  void ensureTools(BrowserWindow.getAllWindows()[0]?.webContents)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  quitting = true
})

// runs only once every window has really closed (a guarded close can still cancel the quit)
app.on('will-quit', () => {
  stopMcp()
  stopRuns()
  stopKernels()
  stopDebug()
  killTerms()
  killPluginProcesses()
  stopDb()
  closeRemotes()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
