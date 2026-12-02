# PyTechie feature roadmap

This document tracks PyTechie's milestone deliveries across core editing, debugging, testing, data science, Git, databases, remote interpreters, and extensibility.

## Phase 1 — done (Database and Git Log)

Verified by `e2e/smoke.mjs` (SQLite data source, table edit + submit, console, data source dialog, Git Log graph/filters/details/tag; optional `PYTECHIE_E2E_PG=host:port` step installs the PostgreSQL driver and browses a live server) and `python/tests/test_db.py`. Adapters exercised against live servers: SQLite, DuckDB, PostgreSQL 15, Redis. Other families are implemented against their drivers' documented APIs but were not run against a server.

### Database (rebuilt in core; replaces the `plugins/database` prototype)
- **Multiple data sources** in a tree, each with its own connection, color and state; project-level
  (`.pytechie/dataSources.json`) and global data sources; passwords encrypted with the macOS Keychain,
  never written to the project.
- **Empty state**: Create Data Source (PostgreSQL, MySQL, Microsoft SQL Server,
  All Data Sources searchable popup), Explore Demo Databases (SQLite, DuckDB generated locally).
- **Data source dialog**: list of all data sources (+ / − / duplicate) · General (host, port,
  authentication, user, password, database, generated/editable URL, file for embedded DBs) ·
  Options (read-only, auto-commit, startup SQL, row limit) · SSH tunnel (key/agent auth) and SSL
  mode · Schemas (choose visible) · Advanced (driver properties) · driver status with **Install
  driver** (Python DB-API drivers in a private venv, like downloading driver files) · Test Connection.
- **Driver catalog**: SQLite, DuckDB, PostgreSQL, MySQL, MariaDB, Microsoft SQL Server / Azure SQL,
  Oracle, ClickHouse, CockroachDB, Amazon Redshift, Aurora MySQL/PostgreSQL, YugabyteDB, Greenplum,
  TimescaleDB, Snowflake, Google BigQuery, Trino, Presto, Databricks, Apache Cassandra, MongoDB,
  Redis, Exasol, Vertica, IBM Db2, SAP HANA, Teradata, Firebird, plus "SQLAlchemy URL" for any other.
- **Tree**: data source → schemas → tables / views / routines → columns (type, nullability),
  keys, indexes, foreign keys; toolbar: New ▾, Properties, Refresh, Disconnect, Query Console,
  Open Data, Open DDL, Compare DDL, filter.
- **Context menu**: New query console, Open data, SQL scripts (generate SELECT / INSERT / UPDATE /
  DELETE, copy DDL, open DDL in console), import CSV into table, export data (CSV / JSON / SQL
  INSERT / Markdown), dump to SQL file, truncate / drop (confirmed, blocked when read-only),
  copy name, duplicate / remove data source, refresh, disconnect.
- **Query console** (editor tab): SQL editor with keyword + table/column completion, execute
  statement at caret or selection (⌘↩), execute script, explain plan, cancel, transaction mode
  (auto / manual) with commit / rollback, data source + schema switchers, per-console persisted SQL,
  multi-result tabs with grid (sort, copy, export), **Output** log with timings and errors.
- **Table data editor** (editor tab): paging, row count, WHERE / ORDER BY filters, edit cells, set
  NULL, add / delete rows, submit / revert pending changes (Database Changes), export.

### Git Log (rebuilt)
- **Branches panel** (toggle): search "Branch or tag"; HEAD, Local (favorites ★, grouped by
  directory), Remote (per remote), Tags; toolbar: new branch, update, delete, compare with current,
  diff with working tree, favorite, settings (group by directory, show tags, filter or navigate on
  selection); branch context menu: checkout, new branch from, checkout and rebase onto current,
  compare with current, show diff with working tree, rebase current onto, merge into current,
  update, push, rename, delete (local/remote), favorites; tag checkout / push / delete.
- **Filters**: text or hash (regex, match case), Branch ▾, User ▾ (me, authors), Date ▾ (24 h,
  7 days, select period), Paths ▾, sort (topological / date); filters run in git, not on a sample.
- **Graph**: colored lanes with merges, ref labels (local, remote, tags, HEAD), bold current-branch
  commits, dimmed merges, highlight my commits; virtualized list with incremental loading.
- **Columns / view options**: author, date, hash toggles; commit vs author timestamp; compact
  references; references on the left; show details / changes panes.
- **Changes pane**: files grouped by directory, status colors, diff on double-click, show changes to
  parents for merges; **Details pane**: full message, hash, author/committer, refs, "In N branches".
- **Commit context menu**: copy revision, create patch, cherry-pick, checkout revision, compare with
  local, reset current branch to here (soft/mixed/hard/keep), revert, undo commit, edit message,
  fixup / squash into, drop, interactively rebase from here (pick/reword/squash/fixup/drop/reorder),
  push all up to here, new branch, new tag, go to parent / child; multi-select compare and
  cherry-pick; ongoing cherry-pick / rebase banner with continue / abort.

## Phase 2 — done

Verified by `e2e/smoke.mjs` (43 steps on the dev build and the packaged app), Vitest (31) and the
Python unit tests (20). Docker runs against the real engine with a compose project the suite starts
and removes itself (`pytechie-e2e`, redis with a healthcheck); the step is skipped when no engine
runs. The package index is exercised against a local PEP 503 index (`e2e/fixtures/make_index.py`).

- **Run / Debug**: run-config templates and before-launch tasks, pinned tabs, stop all, rerun failed
  tests first, test tree filters and statistics; debugger smart step into, run to cursor, mute
  breakpoints, breakpoint properties (condition, log message, hit count, enabled), inline values,
  set value, threads, library-frame filtering, attach to a debugpy listener.
- **Project**: scopes (Project / Changed Files / Tests / Open Files), Always Select Opened File,
  Compare Files / Compare with Editor, copy path variants, Mark Directory as Sources Root (joins the
  PYTHONPATH of runs) / Test Sources Root / Excluded (skipped by Find in Files), Local History for
  folders (`history:listDir` over a snapshot index).
- **Structure / Problems / TODO**: sort, fields and non-public filters, expand/collapse all,
  autoscroll from source; Problems severity filter, sort by severity, grouped project results,
  per-problem Ruff fix, `# noqa` suppression and rule docs; TODO custom patterns, pattern filter,
  project / current file / changed files scope, group by directory.
- **Python Console / SciView / Jupyter**: console history browser (search, insert, execute; kept per
  project), Variables filter, DataFrame/array chart view (line, bar, scatter), notebook outline
  (markdown headings and code cells) in Structure with jump to cell.
- **Packages / Terminal / Services**: per-project package index (index URL, extra index URLs,
  stored in the `.pml`; versions from `pip index versions`), extra pip options, outdated filter and
  upgrade all; terminal split right/down (up to 4 panes per tab), rename session, close pane / other
  tabs; Services grouping (status or configuration type), database connections, Docker: containers
  grouped by compose project with health and published ports (start/stop/restart/pause, logs,
  inspect, open a shell in the container, open a published port, delete with its anonymous
  volumes), compose project start/stop/restart through the project's recorded compose files,
  images (run/delete), volumes and networks (delete), build project image. The Docker plugin was
  folded into Services.
- **Project file**: every project setting lives in `<folder>.pml` (YAML) at the project root —
  interpreter, package index, run configurations, source/test/excluded roots, breakpoints,
  bookmarks and project data sources; open tabs stay per user in `.pytechie/workspace.json`.
  Older `.pytechie/project.json` / `dataSources.json` are migrated on first open. A `.pml` opens
  its project from Finder (file association), Open… and the command line; editing it (in PyTechie
  or elsewhere) reloads the settings; an unparsable file is kept as `.pml.bak` before it is
  rewritten.
- **File history & annotate**: blame gutter, history for file and selection, compare with branch.

Carried to Phase 3: debugger force return, mark object and dependent breakpoints; Project view
compact middle packages and file nesting; Structure "show inherited"; attach the debugger to the
Python Console; Jupyter server connect.

## Phase 3 — done

Verified by `e2e/smoke.mjs` (50 steps on the dev build and the packaged app; the GitHub step runs with
`PYTECHIE_E2E_GH=1` against a private sandbox repo `<login>/pytechie-e2e-pr`), Vitest and the Python
unit tests.
- **Coverage** is a core run mode: Run with Coverage for configurations, test files and scripts,
  Coverage tool window, covered/missed lines in the editor gutter and overview ruler.
- **Profiler**: call graph (callers / function / callees with times) and a flame graph with zoom.
- **Endpoints / HTTP Client**: `.http` request files, requests generated from routes, OpenAPI export.
- **Pull Requests**: create, conversation, comment, review (comment / approve / request changes),
  line comments on changed files, checks, merge (merge / squash / rebase, delete branch), ready for
  review, close / reopen. GitHub refuses approving your own PR; the error is shown in place.
- **Bookmarks** (mnemonics, descriptions, lists), **Notifications** (timeline / by type, filters,
  collapsed repeats), **Time Tracking** tasks.
- Carried from Phase 2:
  - Debugger: dependent breakpoints, Jump to Cursor (debugpy has no force return; jumping to a line is
    the Python equivalent), Mark Object with `<label>_DebugLabel` in expressions, attach to the Python
    Console (debugpy listens inside the console process; detaching keeps the console running). Attach
    now talks DAP directly to the listening debugpy adapter.
  - Project view: Compact Middle Packages, File Nesting.
  - Structure: Show Inherited.
  - Jupyter server connect (REST + kernel channels, messaging v5). The data viewer (paged table) still
    needs a local kernel; remote variables show their repr.

## Phase 4 — done (VCS extras, type checking, Jupyter export, SFTP)

Verified by `e2e/smoke.mjs` (55 steps on the dev build and the packaged app), Vitest (42) and the
Python unit tests.
- **VCS**: three-way merge-conflict resolver (yours / editable result / theirs, per-conflict and
  accept-all), Stash tab (stash with message / unversioned / keep index / only checked files; apply,
  pop, drop; stash diffs), changelists (move files, new / rename / delete / set active, commit a list).
- **Type checking**: mypy, basedpyright or ty, installed into the tools environment on first use; on
  save, per file, and in Inspect Code; per-checker suppression comments.
- **Jupyter**: export to a percent-format script, Markdown or HTML; cell-level notebook diff.
- **Tooling**: `.env` files for run configurations; Mermaid diagrams in Markdown preview and notebooks.
- **Environments**: Poetry / Pipenv / Hatch environments discovered through their tools and created
  from the dialog (Poetry exercised end to end; Pipenv and Hatch are not installed on the build machine).
- **Remote Host / File Transfer**: SFTP servers per project (password in the Keychain store, key file or
  ssh-agent), Remote Host window (browse, download, compare, delete), Upload / Download / Compare with
  Deployed Version from the Project view; exercised against an SFTP server in Docker.

## Phase 5 — editor intelligence — done

Python refactorings, context intentions, live/postfix templates, code generation, call/type hierarchies, and packaging actions:

1. **Refactor** — done: Refactor This (⌃T), Extract Variable (⌥⌘V, picks the expression at the caret),
   Extract Method (⌥⌘M), Inline (⌥⌘N: variables, and functions / methods — all calls or one, locals renamed
   on clashes, imports added, the function removed when every reference was inlined), Change Signature
   (⌘F6: rename, add / remove / reorder / retype parameters, value for existing calls; calls in every
   project file follow, constructors via `__init__`, overriding methods with the same parameters follow,
   calls that unpack `*args` / `**kwargs` are reported), Move (F6: top-level functions, classes and
   variables to another or a new module; imports across the project follow, circular imports flagged).
2. **Context actions** (⌥⏎) — done: 24 Python intentions in `python/pytechie_intentions.py` — convert to
   f-string (from `.format()`, `%` and `+`), toggle quotes, copy string literal, flip / negate comparison,
   De Morgan, invert `if`, split / join `if`, collection ↔ list / tuple / set, dict literal ↔ `dict()`,
   lambda → function, conditional expression → `if`, comprehension → `for` loop, `for … yield` →
   `yield from`, docstring stub (reST / Google / NumPy / plain, Settings → Code Quality), add type
   annotation (jedi inference), add / remove argument names (jedi signatures), `import x` ↔ `from x
   import …`, relative ↔ absolute import.
3. **Templates** — done: 16 live templates (Tab after the abbreviation, in completion, or Insert Live
   Template ⌘J; contexts: anywhere / module level / class body / function body; editable in Settings →
   Live Templates), 16 postfix templates (`expr.if` / `.for` / `.not` / `.return` / `.print` / `.par` …
   then Tab), Surround With (⌥⌘T: if / if-else / while / for / try-except / try-finally / with, or
   `(expr)` / `not (expr)` / `str(expr)` for a selected expression).
4. **Generate** — done: ⌘N in a Python editor (New File elsewhere) — Override Methods (⌃O) and Implement
   Methods (⌃I) with signatures copied from the base's source (.py or stub; annotations this module cannot
   resolve are left out; `super()` forwarding), plus `__init__` / `__repr__` / `__eq__` / `__hash__` from the
   class's fields.
5. **Hierarchies** — done: Hierarchy tool window — Call Hierarchy (⌃⌥H: callers grouped by calling function or
   module, expanded lazily level by level; callees with library calls marked) and Type Hierarchy (⌃H:
   supertypes through jedi, subtypes found across the project's modules).
6. **Package-manager actions** — done (Tools → Python Packaging, Find Action): uv lock / sync, Poetry lock /
   update, Pipenv lock / install, Hatch run script, Conda export / update `environment.yml` (run in the Run
   window; the package list refreshes after), and Sync Python Requirements (installed versions with ==, >=,
   ~= or no version; options, URLs, markers and comments kept; optionally adds installed packages the
   project imports).
7. **Project actions** — done: New Python Package (dotted names make nested packages), Convert to Python
   Package (`foo.py` → `foo/__init__.py`) and back to a module (only when nothing else is in the package),
   Clean Python Compiled Files (never inside a virtual environment).
8. **Debugger / console extras** — done: Force Step Into (⌥⇧F7, into library code; Step Into and Step Into
   My Code stay in the project's code), View as Array / DataFrame for debugger variables (the data viewer
   pages through the paused program's value), Run File in Python Console (`runfile()`; the file's names
   stay in the console). Copy Value already existed; Rename Console does not apply (one console).

## Phase 6 — completion, frameworks, remote interpreters & MCP — done

Delivered across 12 areas:

1. **Code completion** — done: on top of jedi (which already completes names, attributes, keyword arguments,
   dict keys, f-string expressions and paths): auto-import completion of names not imported yet (project
   modules, the standard library, installed packages; the import is added), override / dunder method
   completion after `def ` with the full signature and body, docstring completion (`:param` names, tags,
   Google / NumPy sections), Ruff codes after `# noqa:`, requirements file package names and versions,
   f-string format specs, Complete Current Statement (⇧⌘↩), cyclic word expansion (⌥/), and ranking that
   learns from the items you pick.
2. **Django** — done: the project is read from its sources (`manage.py`, the settings module, INSTALLED_APPS,
   ROOT_URLCONF with `include()` followed, TEMPLATES DIRS / APP_DIRS; Django itself is not imported).
   Detection adds the Django Server and Django Tests run configurations; Run manage.py Task (⌥R) lists
   Django's commands and the project's own `management/commands`. A Django tool window shows apps → models
   (fields), views, admin registrations, commands and files, the URL patterns and the templates, with New App
   (startapp + INSTALLED_APPS), New Model, New View (+ template), Register in Admin, makemigrations and migrate.
   Templates (`.html` in a Django project) get `{% %}` / `{{ }}` / `{# #}` highlighting with HTML completion,
   tag / filter / template-name / URL-name completion and ⌘B from `{% extends / include / url %}`; in Python,
   ⌘B and completion for `render(…, "x.html")`, `reverse("name")` and `settings.<NAME>`.
3. **Remote interpreters** — done. Docker image or Compose service (Python Interpreter → Docker…): PyTechie writes
   a local `python` launcher that runs `docker run` / `docker compose run` with the project, the temp folder and its
   helper scripts mounted at the same paths, so runs, the Python Console and package listing work unchanged (other
   tools that run the interpreter, such as Sync Requirements, go through the same launcher); run options (published ports, `--service-ports` for Compose) apply to run
   configurations only; debugging starts the program under `debugpy.listen()` in the container (debugpy mounted
   read-only) and attaches through the published port; the image's site-packages are copied out for code
   completion and External Libraries; installing into an image is refused (it belongs in the Dockerfile).
   SSH (Python Interpreter → SSH…, on a Remote Host server with its pinned host key): changed files are uploaded
   to the server's folder (size + mtime), runs execute there with paths mapped both ways (tracebacks lead to the
   local files, pytest results come back), stop signals the server process, debugging forwards the server's
   debugpy port over the SSH connection with path mappings, the Python Console runs on the server (Run File in
   Console included), packages are listed and installed there, and its libraries are downloaded for completion.
4. **Diagrams** — done: Show Class Diagram (⌥⇧⌘U, the Project view's menu for a file or a folder, or the whole
   project) draws a Mermaid class diagram read from the sources: classes with their fields (class body,
   `self.x` assignments typed from the parameters), properties and methods (visibility, static and abstract
   markers), stereotypes (dataclass, enumeration, interface, abstract), inheritance (library bases shown by
   name) and associations between the classes shown (`"*"` for collections). Show FastAPI Dependency Graph
   draws the endpoints and their `Depends()` chains (parameters, `Annotated[…, Depends()]`, `dependencies=[…]`,
   class dependencies). A diagram tab lists the classes / nodes, leads from a node to its source, zooms,
   copies the Mermaid text and saves it as `.mmd` or `.svg`; unsaved editor text is included.
5. **Locate Duplicates** — done: Code → Locate Duplicates… compares runs of consecutive statements at every
   nesting level across the project after making variable names and literals anonymous (each optional; called
   function and attribute names are kept, imports and docstrings skipped), with a minimum size, for the whole
   project or the copies of the current file's code. Only the largest copies are kept. The Duplicates tool
   window lists the groups; a copy opens with its lines selected and compares with the group's first copy in
   a side-by-side diff. Unsaved editor text is included.
6. **Spelling** — done: typos in Python comments, docstrings and prose strings (one-word strings, f-string
   placeholders and bytes are not prose), in names where they are defined (split at snake_case / camelCase /
   acronyms), and in Markdown / text prose (code and URLs left out), checked with the macOS spell checker (its
   languages and learned words; no bundled word list) plus a list of programming words. Alt+Enter on a typo:
   Change to (in the word's case), Rename for a name, Save to the project dictionary (`.pml`) or the user
   dictionary (Settings → Code Quality, where the inspection can be turned off).
7. **BDD** — done: Gherkin `.feature` files highlighted (keywords, tags, strings, `<placeholders>`, tables,
   doc strings); step definitions read from the sources for behave (parse format, `use_step_matcher("re")`) and
   pytest-bdd (strings, `parsers.parse` / `cfparse` / `re`, `scenarios()` bindings); ⌘B from a step to its
   definition (And / But / * take the step type before them, Scenario Outline steps match every Examples row);
   undefined steps marked, with Create Step Definition (a stub in `features/steps` or the pytest-bdd test module,
   numbers and quoted values as parameters, the import added); step completion; Run Feature File (behave on the
   file, or pytest on the module that loads it) from the Run menu, Find Action and the Project view.
8. **Structural Search & Replace** — done: Edit → Search Structurally… takes a Python pattern (an expression or
   statements) matched on syntax trees: `$x$` matches any expression or name (also `def $f$`, `obj.$attr$`,
   parameters), the same variable twice the same code, `$x*$` any number of arguments (keyword arguments too)
   or statements; filters restrict a variable's text with a regular expression; whole project or the current
   file. Matches are listed in the Find tool window, whose Replace All fills a template (`not $x$`) and keeps the
   indentation of replaced statements; open files keep their undo history.
9. **EditorConfig, copyright headers, File Watchers** — done. EditorConfig: `.editorconfig` files from a file's
   folder up to `root = true` (globs with `*`, `**`, `?`, `[…]`, `{a,b}`, `{1..3}`; nearer files and later
   sections win; `unset`) set the indent style and size when the file opens, and on save the line endings,
   trailing whitespace and the final newline. Copyright: a project text with `$year` / `$project` (Settings →
   Project), Code → Update Copyright (file) / Update Copyright in Project, added to new Python files on request;
   it goes after a shebang / encoding line and renews an older copyright comment. File Watchers (Settings →
   Project): a command run in the project folder when a file matching a glob is saved, with `$FilePath$`,
   `$FileDir$`, `$FileName$`, `$FileNameWithoutExtension$`, `$FileRelativePath$` and `$ProjectRoot$` filled in
   (shell-quoted); a failure shows its output. The .pml is shared through version control, so a watcher that
   comes with the project runs only after the user allows it (approvals of root + pattern + command are kept in
   the user's settings; one written in Settings is the user's own).
10. **GitLab merge requests** — built (the Merge Requests plugin, alongside Pull Requests): through the user's
    `glab` login, open / merged / closed lists, a merge request's description, comments and approvals (comment,
    approve, revoke, merge with squash / rebase / delete source branch, mark ready, checkout, close, reopen), its
    changes with line comments (discussions on the new side), the latest pipeline's jobs, and new merge requests
    from a branch. Flags follow glab's documentation; notes, discussions, approvals and pipelines use `glab api`.
    Verified here: the window and its message when glab is missing; the GitLab calls need `brew install glab`
    and `glab auth login` to be exercised against a real project.
11. **Tasks & contexts** — done: Tools → Tasks & Contexts saves the open tabs (and the active one), breakpoints
    and bookmarks as a named context, clears it, loads it back or deletes it; Switch Task… (⌥⇧T) keeps the left
    task's context, starts a new task clean (optionally on a `task/<name>` branch) or brings an existing task's
    files and branch back. Kept per user in `.pytechie/workspace.json`, not in the shared .pml. File → Manage
    IDE Settings exports the settings to JSON and imports them (known keys of the same type only; what the user
    allowed, such as File Watcher approvals, is never exported or imported).
12. **MCP server** — done: Settings → AI Assistant → MCP server runs a Model Context Protocol server (Streamable
    HTTP, JSON responses) on 127.0.0.1 for AI agents such as Claude Code, off until turned on. Every request
    needs the bearer token (kept in the encrypted secrets store; New Token replaces it); requests from a browser
    (an Origin header) or for another Host are refused. Tools, answered by the project's window: list_projects,
    get_project_info, get_open_files, get_file_text (as edited, inside the project only), get_selection,
    get_problems, find_in_files, list_run_configurations, run_configuration (exit code and output) and
    open_file. "Copy claude mcp add command" gives the ready-made client setup.

Out of scope on purpose: the web-framework plugins (JavaScript / TypeScript / React / Vue / Angular / CSS
language services beyond what Monaco has), UI localization, Gateway / remote development, Colab, WSL
(PyTechie targets macOS) and learning content.

