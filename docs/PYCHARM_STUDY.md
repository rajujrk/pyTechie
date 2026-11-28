# PyCharm study (REA) → PyTechie design inputs

Target: `~/Applications/PyCharm.app` — **PyCharm 2026.3.0.2, build PY-263.7307.351**, arm64,
IntelliJ-platform (JVM, min Java 25). Studied 2026-11-27 with REA + read-only bundle listing.
PyTechie is an *original* app: no JetBrains code, icons, names or assets are reused — only the
feature surface and general layout conventions informed the design.

## Evidence ledger

| ID | What | How |
|----|------|-----|
| ev_5cdeb4aa… | Info.plist: bundle id, version, 16 document types (py, ipynb, yaml, md, json, csv, toml, sql, env, sh, dockerfile…), `pycharm://` URL scheme | `inspect_plist` (observed) |
| ev_597d13ca… | Bundle inventory: 5,438 files; no Electron/.NET/Unity runtime candidates (JVM app) | `inspect_desktop_application` (derived, partial coverage) |
| product-info.json | 118 bundled plugin IDs, 75 platform modules, 2,310 layout modules, ~280 file extensions | read-only `python3` JSON parse |
| ev (native UI) | Live window of a scratch project: accessibility tree (187 nodes, truncated) + screenshot | `observe_native_ui` on pid/window (observed) |

Limitations: static inventory doesn't prove which features load at runtime; the accessibility tree
was truncated and custom Swing stripe buttons expose no labels. AWS notifications in the
capture came from the user's third-party plugins, not PyCharm itself.

## Observed main-window layout (new UI)

- **Main toolbar**: project widget (initials badge + name ▾) · VCS widget (`Version Control ▾`) ·
  run-configuration widget (`Current File ▾`, Run ▶, Debug, ⋮) · AI session widget · search, settings.
- **Left tool-window stripe**: Project, Structure, … ; bottom group: Python Packages, Python
  Console, Run, Terminal, Problems, Git.
- **Right stripe**: Notifications, Database, AI.
- **Editor**: tabs, editor notification banner ("No Python interpreter configured — Set up uv
  environment / Custom environment"), gutter run icon on `if __name__ == "__main__":`,
  code-vision inlay ("1 usage"), inspection status widget (✓) top-right, notification balloons.
- **Status bar**: `line:col`, LF, UTF-8, project, theme, indent (`4 spaces`), AI completion state,
  interpreter widget (`No interpreter`), read-only lock.

## Feature surface (from module inventory)

| Area | PyCharm modules observed | PyTechie equivalent |
|------|--------------------------|---------------------|
| Environments | venv, conda, pipenv, poetry, hatch, **uv**, system, remote, docker, WSL | Interpreter discovery (system/Homebrew/pyenv/conda/.venv/uv) + create venv/uv env |
| Code insight | lsp.core, pyright, pyrefly, ty, zuban, typeEngine | Jedi-based completion, hover, signatures, go-to, usages, rename |
| Lint/format | ruff, black | Ruff check (diagnostics + fix) & Ruff format, format-on-save |
| Run | execution, run.targets, buildView | Run configurations (script, module, pytest, shell), Run tool window, clickable tracebacks |
| Debug | pydev, **dap**, xdebugger, logpoints | debugpy over DAP: breakpoints (conditional), stepping, frames, variables, evaluate |
| Tests | testRunner, pytestBdd, coverage | pytest runner with JUnit-XML result tree, re-run failed; Coverage plugin (coverage.py) |
| Scientific | python.scientific, scientific.tables(+charts), notebooks.dataframe/visualization | Python Console with Variables, DataFrame viewer, Plots |
| Jupyter | jupyter.core/execution/convert/diff/tables/colab, notebooks.* | Native `.ipynb` editor: cells, run/run-all, rich outputs, kernel control |
| AI | ml.llm (chat, completion, nextEdits, agents, mcp), providers anthropic/openai/google/ollama/lmstudio, fullLine local | AI Assistant chat + code actions + inline completion; Anthropic, OpenAI-compatible, Ollama/LM Studio |
| VCS | vcs-git, github, gitlab, commit modal | Branch widget, Commit window, diff, stage, commit, push/pull, log, clone |
| Navigation | searchEverywhere(Ml), structureView, recentFiles, bookmarks, navbar | Search Everywhere, Go to File/Line, Recent Files, Structure, Bookmarks, breadcrumbs |
| Tooling | terminal (pty4j), todo, problemsView, DatabaseTools, restClient, markdown, mermaid, dotenv, toml, yaml, requirements | Terminal (node-pty), TODO, Problems, Database plugin (SQLite/SQLAlchemy), HTTP client, Markdown, CSV, .env |
| Packaging | python.packaging, requirements, pyproject | Packages window: list/search/install/upgrade/uninstall, install requirements |
| Extensibility | 118 bundled plugins, marketplace | Plugin API + bundled plugins + install-from-folder |
| Look | color schemes (GitHub, Monokai, Twilight, Warm Neon) | Original themes: PyTechie Dark, Light, Midnight, Solar |

## Tool-window gap analysis (second REA pass)

PyCharm declares 41 tool windows across its bundled plugin descriptors (`<toolWindow id=…>` in
`META-INF/plugin.xml` / module XMLs), plus code-registered ones. The Endpoints declaration was confirmed
with REA (`open_binary` → `extract_artifact` on `plugins/microservices-plugin/lib/microservices-plugin.jar`,
`<toolWindow id="Endpoints" anchor="right" …>`). Windows PyTechie lacked, and what was built:

| PyCharm tool window (module) | PyTechie original equivalent |
|---|---|
| Endpoints (`intellij.python.endpoints`, microservices) | `plugins/endpoints` — static `ast` route scan, filter, jump to handler, GET try-out |
| Coverage (`intellij.python.coverage`) | `plugins/coverage` — coverage.py run + JSON report, per-file bars, missed line ranges |
| Profiler (`intellij.python.profiler`) | `plugins/profiler` — cProfile/pstats table, sortable, project-code filter |
| Local History (`intellij.platform.lvcs`) | core `LocalHistoryView` — snapshots on open/save in userData, diff, undoable revert |
| Services (`execution.serviceView`) | core `ServicesView` — runs, debug sessions, kernels with lifecycle actions |
| Database + Database Output (DatabaseTools) | core Database tool (`python/pytechie_db.py` worker, `src/main/db.ts`, `components/db/*`) — see ROADMAP Phase 1 |
| Time Tracking (`tasks-timeTracking`) | `plugins/time-tracking` — status-bar total, per-day/per-file log |
| Pull Requests (`vcs-github`) | `plugins/pull-requests` — `gh` list/diff/checkout/open |

Not reproduced: Learn (tutorial content), Remote Host / File Transfer (SFTP deployment), Backup & Sync
(cloud account), and internal/dev-only windows.

## Default macOS shortcuts mirrored

⇧⇧ Search Everywhere · ⌘⇧O Go to File · ⌘E Recent Files · ⌘L Go to Line · ⌃R Run · ⌃D Debug ·
⌘F8 Toggle Breakpoint · F8/F7/⇧F8 Step Over/Into/Out · ⌘⌥R Resume · ⌘⌥L Reformat · ⌘B Go to
Declaration · ⌥F7 Find Usages · ⇧F6 Rename · ⌘K Commit · ⌘⇧K Push · ⌘, Settings · ⌥F12 Terminal ·
⌘1 Project · ⌘F12 Structure · ⌘⇧F Find in Files · ⌘⇧A Find Action.
