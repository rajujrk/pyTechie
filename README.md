# PyTechie

A modern, original Python & AI/ML IDE for macOS, built with Electron, React and Monaco. Its feature
set was informed by an REA study of PyCharm 2026.3 (see [docs/PYCHARM_STUDY.md](docs/PYCHARM_STUDY.md));
no JetBrains code, names, icons or assets are used.

## Run it

```bash
npm install          # installs deps and rebuilds node-pty for Electron
npm run dev          # development, hot reload
npm run build && npm start   # production build
npm run dist         # → dist/mac-arm64/PyTechie.app (stops a copy running from there, then overwrites it)
```

**Project file** — each project keeps its settings in `<folder name>.pml` (YAML) at its root:
interpreter, package index, run configurations, source/test/excluded folders, breakpoints, bookmarks
and project data sources. Commit it to share the setup; double-click it (or use Open…) to open the
project. Per-user state (open tabs) stays in `.pytechie/workspace.json`.

On first launch PyTechie creates a private tools environment
(`~/Library/Application Support/PyTechie/tools-venv` with jedi, Ruff and debugpy). Your project
interpreters are never modified unless you install packages into them.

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

**Bookmarks & notifications** — bookmarks with mnemonics (⌥F3; ⌃digit jumps), descriptions and named
lists (stored in the `.pml`); Notifications as a timeline or by type, with type filters and repeated
notifications collapsed.

**AI/ML** — native Jupyter notebook editor (rich outputs, DataFrame HTML, images, `input()`,
kernel restart/interrupt), Python Console with Variables, DataFrame/array viewer with statistics,
Plots gallery (matplotlib `plt.show()` from runs, console and notebooks), DataFrame chart view
(line/bar/scatter of any numeric columns), Variables filter (arrays & frames, collections, scalars),
console history browser (⌥⌘E, kept per project), notebook outline in Structure, notebooks on a
**Jupyter server** (connect with URL + token, run cells, variables, disconnect shuts the remote kernel
down; tokens kept in the Keychain store), project templates for
Data Science, scikit-learn, PyTorch (MPS), TensorFlow, Hugging Face, Claude LLM apps, FastAPI, Flask,
Django, Streamlit; one-click ML package stacks; TensorBoard and Hugging Face Hub plugins; ML snippets.

**AI Assistant** — chat with Claude (Anthropic SDK, `claude-opus-5-5` by default, server-side refusal
fallbacks) or any OpenAI-compatible / Ollama / LM Studio model; explain, docstrings, tests, refactor,
find problems, fix-with-AI quick fix, explain run errors, AI commit messages, optional inline
ghost-text completion. API keys are encrypted with the macOS Keychain.

**Environments & packages** — interpreter discovery (venv, uv, conda, pyenv, Homebrew, python.org),
create venv/uv/conda envs, Python Packages window (installed, outdated filter and upgrade all, PyPI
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
