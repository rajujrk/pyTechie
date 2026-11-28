# PyTechie feature-completion roadmap (from the REA tool study)

Source: PyCharm 2026.3.0.2 bundle, studied with REA (`open_binary` → `extract_artifact`) on the
shipped plugin/module descriptors and message bundles. PyTechie implements original equivalents —
no JetBrains code, text bundles, icons or assets are copied; the action lists below are used only as
a feature checklist.

| Evidence | Jar | What it gave |
|---|---|---|
| ev_012fb524… | `platform-vcs-plugin/lib/modules/intellij.platform.vcs.log.impl.jar` | VCS Log toolbar, filters (text/regex/case, Branch, User, Date, Paths), presentation options, columns, highlighters, context menu, details/changes panes |
| ev_bd63c36b… | `vcs-git/lib/vcs-git.jar` | Git log context menu (reset, revert, uncommit, reword, fixup, squash, drop, interactive rebase, push up to here, new branch/tag), branches panel toolbar & settings, branch actions (compare, diff with local, rename, push tags), ongoing-rebase actions |
| ev_d8d2ecf5… | `vcs-git/lib/modules/intellij.vcs.git.frontend.jar` | Branch toolbar widget, quick actions (commit, history, rollback, update/push) |
| ev_96955a5a… | `DatabaseTools/lib/database-plugin.jar` | Tool windows `Database`, `Database.Output`, `Database Changes`; tree toolbar, popup menu, add-data-source group, empty-state groups (create/all/cloud/demo), SQL scripts, alterations, console transaction/explain groups |
| ev_b313b3e6… | `DatabaseTools/…/intellij.database.dialects.postgresbase.jar` | Driver definition schema (URL templates, default port/database, driver properties) |
| catalog | all `intellij.database.dialects.*` jars | 54 driver types with dialects and default ports |
| ev_dda6a2f1… | `lib/intellij.platform.ide.impl.jar` | Project view popup menu, run context group, console popup (most other tool windows register actions in code, so descriptors are partial for them) |

## Phase 1 — done (Database and Git Log)

Verified by `e2e/smoke.mjs` (SQLite data source, table edit + submit, console, data source dialog, Git Log graph/filters/details/tag; optional `PYTECHIE_E2E_PG=host:port` step installs the PostgreSQL driver and browses a live server) and `python/tests/test_db.py`. Adapters exercised against live servers: SQLite, DuckDB, PostgreSQL 15, Redis. Other families are implemented against their drivers' documented APIs but were not run against a server.

### Database (rebuilt in core; replaces the `plugins/database` prototype)
- **Multiple data sources** in a tree, each with its own connection, color and state; project-level
  (`.pytechie/dataSources.json`) and global data sources; passwords encrypted with the macOS Keychain,
  never written to the project.
- **Empty state** like the reference: Create Data Source (PostgreSQL, MySQL, Microsoft SQL Server,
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

## Phase 4 — in progress (remaining gaps from the REA module inventory)

Areas the study's feature-surface table lists for PyCharm 2026.3 that PyTechie does not cover yet:
- **VCS** (`vcs-git`, commit modal): merge-conflict resolver (yours / result / theirs with per-chunk
  accept), stash (stash, unstash: apply / pop / drop, stash diff), changelists (named groups of
  changes, move between lists, commit one list).
- **Type checking** (`pyright`, `pyrefly`, `ty` code-insight modules): a type checker's diagnostics
  in the editor and Problems.
- **Jupyter** (`jupyter.convert`, `jupyter.diff`): export notebooks (HTML, Python script, Markdown),
  cell-level notebook diff.
- **Tooling** (`dotenv`, `mermaid`): `.env` files for run configurations, Mermaid diagrams in
  Markdown preview.
- **Environments** (poetry, pipenv, hatch): discover and create those environments.
- **Remote Host / File Transfer** (deployment): browse a server over SFTP, upload / download.

