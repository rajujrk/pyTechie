# Writing PyTechie plugins

A plugin is a folder with a `plugin.json` manifest and a JavaScript entry file:

```
my-plugin/
  plugin.json   {"id": "me.hello", "name": "Hello", "version": "1.0.0", "description": "…", "main": "index.js"}
  index.js
```

Install it from **Settings → Plugins → Install from Disk…** (it is copied to the
`plugins` folder in `~/Library/Application Support/PyTechie` on macOS, `%APPDATA%\PyTechie` on Windows or
`~/.config/PyTechie` on Linux). The bundled plugins in this repository's
`plugins/` folder use exactly the same API and are good examples.

`index.js` runs once when the plugin is enabled, with a single global object, `pytechie`.
Everything it registers is disposed automatically when the plugin is disabled or uninstalled.
Plugins are trusted local code (like editor extensions): only install plugins you trust.

## API

| Member | Purpose |
|---|---|
| `registerCommand(id, title, run, keys?)` | Adds an action (Find Action ⇧⌘A, keymap). `keys` like `"Cmd+Alt+H"`. |
| `registerToolWindow({id, title, icon, side, render})` | Adds a tool window. `icon` is a [Lucide](https://lucide.dev) icon name, `side` is `left`/`right`/`bottom`, `render(el)` builds the UI and may return a dispose function. |
| `showToolWindow(id)` | Opens one of the plugin's tool windows. |
| `onDispose(fn)` | Runs `fn` when the plugin is disabled or uninstalled (clear timers, remove global listeners). |
| `registerFileViewer({id, extensions, render})` | Opens files with these extensions in a custom viewer: `render(el, {path, api})`. |
| `registerStatusBarItem({id, text, tooltip?, onClick?})` | Returns `{update(text, tooltip?)}`. |
| `registerTheme(theme)` | Adds a UI + editor theme (see `plugins/theme-pack`). |
| `workspace.root()` / `currentFile()` / `currentText()` / `selectedText()` | Project and editor state. |
| `workspace.textOf(path)` | The text of a file open in an editor (unsaved edits included), or `null`. |
| `workspace.openFile(path, line?)` / `openAsText(path, line?)` | Open files (bypassing custom viewers with `openAsText`). |
| `workspace.readFile` / `readBase64` / `writeFile` / `listFiles` | File access. |
| `workspace.scratchDir()` | Path of the Scratches folder (for generated files the user can open from the Project view). |
| `workspace.insertText(text)` | Insert or replace at the caret of the active editor. |
| `workspace.onDidSave(cb)` | `cb(path, content)` after each save. |
| `python.interpreter()` / `python.install(pkgs)` / `python.run(code, args?, input?)` | Use the project interpreter. |
| `console.run(code)` | Execute code in the Python Console. |
| `terminal.run(command)` | Run a command in the integrated terminal. |
| `exec(cmd, args, opts?)` | Run a process to completion → `{code, stdout, stderr}`. |
| `process.spawn(cmd, args, opts?)` | Long-running process → `{onOutput(cb), onExit(cb), kill()}`. |
| `http(url, {method, headers, body})` | HTTP from the main process (no CORS) → `{status, headers, body, time}`. |
| `ai.ask(prompt)` | Send a prompt to the AI Assistant. |
| `ui.notify(kind, title, body?)` / `ui.confirm(msg)` / `ui.openExternal(url)` | Notifications and dialogs. |
| `storage.get(key, fallback)` / `storage.set(key, value)` | Per-plugin persisted settings. |
| `lib.h(tag, attrs, ...children)` | Safe DOM builder (strings become text nodes). |
| `lib.marked(md)` / `lib.sanitize(html)` | Markdown rendering and HTML sanitizing (DOMPurify). |
| `lib.renderDiagrams(el)` | Renders the ```` ```mermaid ```` blocks inside `el` as diagrams (Mermaid, strict mode). |

Use the IDE's CSS classes (`btn`, `input`, `panel-head`, `panel-body`, `list-row`, `datagrid`, `badge`, …)
so plugin UIs follow the active theme automatically.

## Example

```js
const { h } = pytechie.lib
pytechie.registerCommand('hello', 'Hello: Greet', () => pytechie.ui.notify('info', `Hi from ${pytechie.workspace.root()}`))
pytechie.registerToolWindow({
  id: 'panel', title: 'Hello', icon: 'Hand', side: 'right',
  render(el) {
    el.append(h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Hello')),
              h('button', { className: 'btn', onClick: () => pytechie.console.run('import sys; sys.version') }, 'Python version'))
  }
})
```
