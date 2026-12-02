# PyTechie

A modern, original Python & AI/ML IDE for macOS, Windows and Linux, built with Electron, React and Monaco.

## Run it

```bash
npm install          # installs deps and rebuilds node-pty for Electron (Windows uses its prebuilds)
npm run dev          # development, hot reload
npm run build && npm start   # production build
npm run dist         # installers for the OS you are on → dist/ (see "Build for macOS, Windows and Linux")
```

**Project file** — each project keeps its settings in `<folder name>.pml` (YAML) at its root:
interpreter, package index, run configurations, source/test/excluded folders, breakpoints, bookmarks
and project data sources. Commit it to share the setup; double-click it (or use Open…) to open the
project. Per-user state (open tabs) stays in `.pytechie/workspace.json`.

On first launch PyTechie creates a private tools environment, `tools-venv` with jedi, Ruff and debugpy, in
`~/Library/Application Support/PyTechie` (macOS), `%APPDATA%\PyTechie` (Windows) or `~/.config/PyTechie`
(Linux). Your project interpreters are never modified unless you install packages into them.

## Build for macOS, Windows and Linux

Build each system's installers on that system (or let CI do it, below): node-pty is a native module, and
electron-builder cannot cross-compile native modules.

| | macOS | Windows 10/11 | Linux (Ubuntu 22.04+, Debian 12+, Fedora 38+) |
|---|---|---|---|
| **Node.js** | 22 LTS with npm | 22 LTS with npm (nodejs.org installer) | 22 LTS with npm (NodeSource or nvm) |
| **Git** | Xcode Command Line Tools (`xcode-select --install`) | Git for Windows | `sudo apt install git` |
| **Compiler** | Xcode Command Line Tools | none: node-pty ships prebuilt binaries for x64 and arm64 | `sudo apt install build-essential python3` (Fedora: `sudo dnf groupinstall "Development Tools"`) |
| **Python to use the IDE** | 3.9+ (python.org, Homebrew, pyenv, conda, uv) | 3.9+ (python.org with the `py` launcher, conda, uv, pyenv-win) | 3.9+ (`python3` and `python3-venv` from the system, pyenv, conda, uv) |

```bash
git clone https://github.com/rajujrk/pyTechie.git && cd pyTechie
npm install
npm run dist:mac     # on a Mac
npm run dist:win     # on Windows (PowerShell or cmd)
npm run dist:linux   # on Linux
```

`npm run dist` picks the system you are on. Each build clears `dist/` first, then writes:

| System | Files in `dist/` | Install |
|---|---|---|
| macOS | `PyTechie-1.0.0-arm64.dmg`, `PyTechie-1.0.0-arm64-mac.zip`, `mac-arm64/PyTechie.app` | open the DMG and drag PyTechie to Applications |
| Windows | `PyTechie-Setup-1.0.0-x64.exe` (installer), `PyTechie-1.0.0-win-x64.zip` (portable), `win-unpacked/` | run the Setup: install for you only (no admin rights) or for everyone, choice of folder, Start Menu and desktop shortcuts |
| Linux | `PyTechie-1.0.0-linux-x86_64.AppImage`, `PyTechie-1.0.0-linux-amd64.deb`, `PyTechie-1.0.0-linux-x64.tar.gz`, `linux-unpacked/` | `chmod +x` the AppImage and run it, or `sudo apt install ./PyTechie-*.deb` (installs the `pytechie` command and a menu entry) |

Other architectures pass through to electron-builder: `npm run dist:win -- --arm64`, `npm run dist:linux -- --arm64`
(on an arm64 Linux machine), `npm run dist:mac -- --x64` or `-- --universal`. Pick formats the same way, for
example `npm run dist:linux -- AppImage` or `npm run dist:win -- nsis`. On Windows, `npm install` skips the
Electron rebuild and packaging uses node-pty's N-API prebuilds as they are, so Visual Studio is not needed.

**CI.** [`.github/workflows/build.yml`](.github/workflows/build.yml) builds macOS (Apple silicon), Windows x64,
Linux x64 and Linux arm64 on GitHub-hosted runners, after the type check and unit tests, and uploads the
installers as workflow artifacts. Start it from the Actions tab (Run workflow) or push a tag such as `v1.0.0`. To offer the
new installers on the website, run `npm run downloads -- <unzipped artifacts>` (see "Documentation site").

**What differs on Windows and Linux**

- Shortcuts use Ctrl where macOS uses ⌘, and a few follow the usual Windows/Linux IDE keys instead: Settings
  Ctrl+Alt+S, Go to File Ctrl+Shift+N, Go to Line Ctrl+G, Run Shift+F10, Debug Shift+F9, Resume F9, Toggle
  Bookmark F11, Close Tab Ctrl+F4, tool windows Alt+1…Alt+9. Help ▸ Keyboard Shortcuts and Find Action show the
  keys of the system you are on.
- The window has the system title bar and a menu bar; Settings and Exit are in the File menu and About in Help.
- Virtual environments use `Scripts\python.exe` on Windows; interpreters are found on PATH, through the `py`
  launcher, in python.org, conda, pyenv-win, uv and `~\.virtualenvs` locations.
- The terminal opens PowerShell on Windows and your login shell (`$SHELL`) on Linux; shell run configurations
  and before-launch tasks run through `cmd.exe` on Windows.

**Known limits**

- Docker and SSH interpreters need macOS or Linux. On Windows, run PyTechie inside WSL or use a local interpreter.
- Linux needs GNOME Keyring or KWallet to save API keys and passwords; without one PyTechie refuses to save them
  rather than use Electron's weak `basic_text` fallback.
- The installers are unsigned, so Windows SmartScreen and macOS Gatekeeper warn on first launch (Windows: More
  info ▸ Run anyway; macOS: right-click ▸ Open). To sign, set `CSC_LINK` and `CSC_KEY_PASSWORD` before
  `npm run dist` (or as repository secrets for CI).
- The AppImage needs FUSE 2: `sudo apt install libfuse2` (Ubuntu 24.04: `libfuse2t64`), or run it with
  `--appimage-extract-and-run`.
- Windows and Linux builds are packaged and their platform code is unit-tested; the end-to-end suite
  (`npm run test:e2e`) runs on macOS.

## Features

**Editor** — Monaco with Python completion, hover docs, signature help, go to declaration (⌘B),
find usages (⌥F7), cross-file rename (⇧F6), outline, sticky scroll, minimap, multi-cursor, VCS change
bars, breakpoints & run icons in the gutter, Ruff diagnostics with quick fixes and `# noqa`, Ruff
reformat (⌘⌥L) and optimize imports (⌃⌥O), format/optimize on save, missing-package detection with
one-click install, bookmarks (F3), back/forward navigation, preview tabs, session restore.

**Run & debug** — run configurations (script, module, pytest, shell) with args/env/cwd/interpreter,
templates and before-launch tasks, pinned run tabs, stop all, clickable tracebacks, stdin input;
pytest result tree with filters, statistics and rerun-failed-first; **debugpy** debugger
(conditional, hit-count and log breakpoints, mute breakpoints, smart step into, run to cursor,
inline values, set value, threads, library-frame filtering, dependent breakpoints (inactive until
another breakpoint is hit), Jump to Cursor (set next statement), Mark Object (labels shown in the
variables and usable as `<label>_DebugLabel` in expressions), attach to a listening process or to the
Python Console, watches, evaluate console); **Run with Coverage** for any configuration, test file or script (coverage.py):
Coverage window with per-file percentages and missed lines, covered/missed lines marked in the editor
gutter and overview ruler.

**Refactoring & code generation** — Refactor This (⌃T), Rename, Change Signature (calls in every file
follow), Extract Variable / Method, Inline; 24 Python context actions on ⌥⏎ (f-strings, invert / split /
join `if`, import styles, argument names, docstring stubs, …); live templates (Tab), postfix templates
(`expr.if` + Tab), Surround With (⌥⌘T); Generate (⌘N): Override / Implement Methods and dunder methods.

**Code completion** — jedi plus auto-import of names not imported yet (project, standard library,
installed packages), override / dunder methods after `def `, docstring fields, Ruff codes after `# noqa:`,
requirements-file package names and versions, f-string format specs, ranking that learns from your picks,
Complete Current Statement (⇧⌘↩) and cyclic word expansion (⌥/).

**Django** — detected from `manage.py` and the settings module: Django Server / Django Tests run
configurations, Run manage.py Task (⌥R), a Django tool window (apps → models, views, admin, commands,
files; URL patterns; templates) with New App / Model / View, Register in Admin, makemigrations and migrate;
templates with `{% %}` / `{{ }}` highlighting, tag / filter / template / URL-name completion and ⌘B;
template-name, URL-name and `settings.` completion and navigation in Python.

**Hierarchies** — Call Hierarchy (⌃⌥H, callers and callees) and Type Hierarchy (⌃H) in the Hierarchy
tool window.

**Python packaging** — uv, Poetry, Pipenv, Hatch and Conda project actions; Sync Python Requirements;
New Python Package, convert module ↔ package, Clean Python Compiled Files.

**Version control extras** — three-way merge-conflict resolver, stash (create, apply, pop, drop,
diffs), changelists in the Commit window.

**Type checking** — mypy, basedpyright or ty (Settings → Code Quality), installed into the tools
environment on first use; results on save, in Problems and in Inspect Code.

**Remote Host** — SFTP deployment servers per project: browse the server, upload / download / compare
project files (the project folder maps to a remote folder); passwords kept in the system keychain.

**Bookmarks & notifications** — bookmarks with mnemonics (⌥F3; ⌃digit jumps), descriptions and named
lists (stored in the `.pml`); Notifications as a timeline or by type, with type filters and repeated
notifications collapsed.

**AI/ML** — native Jupyter notebook editor (rich outputs, DataFrame HTML, images, `input()`,
kernel restart/interrupt), Python Console with Variables, DataFrame/array viewer with statistics,
Plots gallery (matplotlib `plt.show()` from runs, console and notebooks), DataFrame chart view
(line/bar/scatter of any numeric columns), Variables filter (arrays & frames, collections, scalars),
console history browser (⌥⌘E, kept per project), notebook outline in Structure, notebooks on a
**Jupyter server** (connect with URL + token, run cells, variables, disconnect shuts the remote kernel
down; tokens kept in the system keychain), notebook export (Python script, Markdown, HTML) and a
cell-level notebook diff, Mermaid diagrams in Markdown, project templates for
Data Science, scikit-learn, PyTorch (MPS), TensorFlow, Hugging Face, Claude LLM apps, FastAPI, Flask,
Django, Streamlit; one-click ML package stacks; TensorBoard and Hugging Face Hub plugins; ML snippets.

**AI Assistant** — chat with Claude (Anthropic SDK, `claude-opus-5-5` by default, server-side refusal
fallbacks) or any OpenAI-compatible / Ollama / LM Studio model; explain, docstrings, tests, refactor,
find problems, fix-with-AI quick fix, explain run errors, AI commit messages, optional inline
ghost-text completion. API keys are encrypted with the system keychain (Keychain, DPAPI, or GNOME Keyring / KWallet).

**Diagrams & duplicates** — class diagrams (Mermaid) of a file, a package or the project with inheritance,
fields, methods and associations, a FastAPI dependency graph, both leading to the source and saved as `.mmd` /
`.svg`; Locate Duplicates finds repeated code (names and literals may differ) with a side-by-side diff;
Spelling marks typos in comments, strings, names and text files with corrections and dictionaries.

**BDD** — Gherkin `.feature` files for behave and pytest-bdd: highlighting, ⌘B to step definitions, undefined
steps with Create Step Definition, step completion and Run Feature File.

**Structural Search & Replace** — Python patterns with `$variables$` matched on syntax trees, filters, and a
replacement template.

**Merge Requests** — GitLab merge requests through `glab` (list, review, comment, approve, merge, pipeline jobs),
next to the GitHub Pull Requests window.

**Everyday editing** — auto save after changes (once typing stops; the text is saved as typed, while formatting on
save, EditorConfig fixes and File Watchers run on ⌘S and on focus loss), Markdown files open rendered by default
(Edit / Edit with Preview, working links, relative images, Mermaid), the Run console takes input right after the
program's prompt (click the console and type), Git branch Update with a status-bar progress that ends with the
operation, and PyTechie → About PyTechie.

**MCP server** — AI agents (Claude Code and other MCP clients) work with the open project: files as edited,
problems, search and run configurations; local only, token required, off by default.

**Tasks & contexts** — named contexts of open files, breakpoints and bookmarks; tasks that keep their own
context and branch; settings export and import.

**EditorConfig, copyright, File Watchers** — `.editorconfig` indentation and save rules, a project copyright
header (Update Copyright, new files), and commands run when matching files are saved.

**Environments & packages** — interpreter discovery (venv, uv, conda, pyenv, Homebrew, python.org,
and the project's Poetry / Pipenv / Hatch environment), create venv / uv / conda / Poetry / Pipenv /
Hatch environments, remote interpreters (a Docker image or Compose service, or a Remote Host server over
SSH: run, debug, console and packages there), `.env` files for run configurations, Python Packages window (installed, outdated filter and upgrade all, PyPI
search & details, version picker, extra pip options, per-project package repositories / custom index
URLs, install/upgrade/uninstall, requirements).

**Database** — many simultaneous data sources (SQLite, DuckDB, PostgreSQL, MySQL/MariaDB, SQL Server,
Oracle, ClickHouse, Snowflake, BigQuery, Trino, Databricks, Redshift, CockroachDB, MongoDB, Redis,
Cassandra and more, plus any SQLAlchemy URL) with drivers installed on demand into a private
environment; data source dialog (SSH tunnel, SSL, read-only, schemas, driver properties, test
connection, Keychain passwords); schema tree (tables, views, routines, columns, keys, indexes,
foreign keys); query consoles with schema-aware completion, multi-result grids, explain, cancel and
manual transactions; table editor with paging, filters, sorting and editable cells submitted in one
transaction; DDL view and compare; CSV import, export (CSV/JSON/Markdown/SQL), SQL dump; demo
databases; Database Output log.

**Git Log** — branches panel (local/remote/tags, favorites, folders), commit graph with colored
lanes and ref labels, text/regex/hash, branch, user, date and path filters, changes and details
panes, cherry-pick, revert, reset, undo commit, reword, fixup/squash, drop, interactive rebase,
push up to here, new branch/tag, branch checkout/merge/rebase/compare/update/push/rename/delete,
ongoing-operation Continue/Abort banner.

**Project view** — scopes (Project, Changed Files, Tests, Open Files), Always Select Opened File,
⌘-click multi-select with Compare Files and Compare with Editor, copy absolute / content-root path,
file name and Python reference, Mark Directory as Sources Root (added to PYTHONPATH of runs), Test
Sources Root or Excluded (skipped by Find in Files), Local History for folders, Compact Middle Packages
(`a/b/c` chains in one row) and File Nesting (`x.pyi` under `x.py`, lock files under their manifest).

**Tools** — integrated terminal (node-pty, venv auto-activated, split panes, renamable sessions), Git
(status colors, commit with staging, diff viewer, rollback, branches, push/pull/fetch, clone, annotate
with blame, file and selection history, compare with branch),
Search Everywhere (⇧⇧), Go to File/Symbol/Line, Find Action, Find & Replace in Files (ripgrep),
**Problems** (file & whole project, severity filter, sort, per-problem quick fix / `# noqa` / rule
docs), **TODO** (custom patterns, pattern filter, project / current file / changed files scope, group
by directory), **Structure** (sort, show fields, show non-public, show inherited members of base classes —
resolved with jedi across modules —, expand/collapse, autoscroll from source), Notifications, **Local History** (snapshots on open and save, diff and revert independent of
git), **Services** (runs grouped by status or configuration type, debug sessions, Python kernels,
open database connections, and Docker: containers grouped by compose project with health, ports,
start/stop/restart/pause, logs, inspect, shell in container and delete; compose project start/stop/
restart; images with run/delete; volumes and networks; build the project image), themes, keymap editor,
distraction-free mode, zoom.

**Plugins** — a documented plugin API ([docs/PLUGINS.md](docs/PLUGINS.md)) with 13 bundled plugins:
Markdown Preview, CSV/TSV Viewer, SQLite Browser, **HTTP Client** (request composer and `.http`
request files with `###` requests, `@variables` and per-request run), TensorBoard, Hugging Face Hub,
ML Snippets, Requirements Tools, Theme Pack, **Endpoints** (FastAPI/Starlette/Flask/Django routes found
with `ast`, jump to handler, test GET, generate `.http` requests for the routes, export a FastAPI
app's OpenAPI schema), **Profiler** (cProfile statistics, call graph of callers/callees, flame graph
with zoom), **Time Tracking** (active time per day, file and task; the active task shows in the status
bar), **Pull Requests** (GitHub PRs via `gh`: create, list by state, details with description and
conversation, comment, review / approve / request changes, changed files with line comments, checks,
merge / squash / rebase with branch deletion, ready for review, close / reopen, checkout).

## Documentation site

`web/` is the PyTechie website (open `web/index.html`, or publish the folder on any static host). Its front page
(`index.html`) is the product page for end users: what PyTechie does, real screenshots, install steps and one
download per system. The documentation starts at `docs.html`: a seven-step tutorial, the build guide for macOS,
Windows and Linux, every module with real screenshots, the plugin API, the MCP server, all shortcuts and the settings.

**Downloads.** The product page links to fixed names beside it: `web/windows/PyTechie-Setup.exe`,
`web/mac/PyTechie.dmg`, `web/linux/PyTechie.AppImage` and `web/linux/PyTechie.deb`, so only the latest version is
ever offered. After a build, `npm run downloads` copies the newest installers from `dist/` there (or
`npm run downloads -- <folder>...` from unzipped CI artifacts), replacing the old ones; copying a file in by hand
under the same name works too. Then upload `web/`. The installers are git-ignored. Served over HTTP, the page shows
each file's size and date, and "Coming soon" for a system whose file is missing.

The commands, MCP tools and bundled plugins come from the source: after changing them run
`npm run docs:reference` to regenerate `web/assets/reference.js`. The screenshots in `web/assets/shots` are WebP
copies of `e2e/screenshots`; three of them (`15-welcome`, `16-new-project`, `77-about`) were redacted to remove
local paths and project names, so check any refreshed screenshot for personal details before publishing it.

## Tests

```bash
npm test          # vitest (parsers) + Python unittest (kernel & code-insight helper)
npm run test:e2e  # builds, launches the app with Playwright and drives 16 real workflows
npm run typecheck
```

## Architecture

```
src/main        Electron main: fs, git, pty, run/test runner, debugpy DAP client, kernels,
                interpreter/pip management, Ruff, AI providers, plugins, menus
src/preload     contextBridge API (invoke + whitelisted events)
src/renderer    React UI: store (zustand), command registry & keymap, Monaco providers,
                tool windows, dialogs, plugin host
python/         pytechie_kernel.py (dependency-free execution engine), pytechie_helper.py (jedi),
                mpl/pytechie_mpl_backend.py (plots → IDE)
plugins/        bundled plugins (same API as user plugins)
```

## License & Notices

PyTechie is released under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for open-source library and font attributions.

PyTechie is an independent project developed by Rajkumar Jayakumar ([rajutechie.com](https://rajutechie.com)) and is not affiliated with or endorsed by the Python Software Foundation or any third-party tools, frameworks, or vendors mentioned.
