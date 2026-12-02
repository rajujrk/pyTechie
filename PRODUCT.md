# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

The IDE itself: Electron 45, electron-vite, React 19, zustand, Monaco, TypeScript, with a Python helper
(jedi, Ruff, debugpy) in a private tools environment. The documentation site in `web/`: plain static
HTML/CSS/JS with relative links and no build step (user's choice, 2026-11-30), so it opens straight from
the folder and works on any static host (GitHub Pages, rajutechie.com, …).

## Users

Python and AI/ML developers on macOS, Windows and Linux who want a full-featured Python IDE: writing, running, debugging and
testing Python; notebooks and data work; Django/FastAPI services; Git; databases; remote and container
interpreters. A second audience writes plugins for PyTechie or connects AI agents to it (MCP).

## Product Purpose

PyTechie is an original, modern Python & AI/ML IDE for macOS. It brings the depth of a professional
Python IDE (refactorings, debugger, test runner, coverage, Django, Git, database tools, notebooks,
remote interpreters) into one fast desktop app with built-in AI assistance and a plugin API. Success:
a developer installs it, opens a project and does real daily work without reaching for another tool.

## Positioning

An independent, original IDE for Python and AI/ML development built with Electron, React, and Monaco. Projects keep their setup in a shareable `<folder>.pml` (YAML)
file; per-user state stays in `.pytechie/workspace.json`. It ships an opt-in local MCP server so AI
agents (Claude Code and other MCP clients) can work with the open project.

## Operating Context

Desktop app (`PyTechie.app`, macOS arm64). Opens a folder as a project; a private tools venv
(`~/Library/Application Support/PyTechie/tools-venv`) is created on first launch, and project
interpreters are never modified unless the user installs packages into them. Interpreters: venv, uv,
conda, Poetry, Pipenv, Hatch, Docker, Docker Compose and SSH. Bundled plugins live in `plugins/`.

## Capabilities and Constraints

Confirmed feature areas (see README.md and docs/ROADMAP.md for the authoritative list): editor and code
completion, refactorings and intentions, run/debug/test/coverage, Python console and notebooks, Django,
FastAPI diagrams, BDD (Gherkin), Git (log, branches, merge, stash, changelists, PRs/MRs), database tools,
packages and environments, Docker and remote interpreters, terminal, AI assistant, plugins, spelling,
Structural Search & Replace, EditorConfig, copyright headers, File Watchers, Tasks & Contexts, settings
export/import, MCP server, auto save, Markdown viewer.

Distribution: free desktop installers for macOS, Windows, and Linux (or build from source via `npm install && npm run dist`), released under the MIT License (see `LICENSE`).

## Brand Commitments

- Name: **PyTechie**. App mark: the "Pt" gradient tile.
- Credits: "Developed and crafted by Rajkumar Jayakumar"; copyright to **rajutechie.com**
  (https://rajutechie.com), as shown in the app's About box.
- Must stay original: no third-party proprietary names, icons, screenshots or assets.

## Evidence on Hand

- Real screenshots of the running app, produced by the end-to-end test suite: `e2e/screenshots/*.png`.
- Feature descriptions: `README.md`; feature history and scope: `docs/ROADMAP.md`.
- Plugin API surface: `src/renderer/src/plugins/host.ts`; bundled example plugins: `plugins/*`.
- MCP tools: `src/main/mcp.ts`. Commands and shortcuts: `src/renderer/src/App.tsx`, `src/main/menu.ts`.
- No testimonials, user counts, benchmarks or press exist; do not fabricate them.

## Product Principles

1. Depth without friction: professional Python tooling that works on first open.
2. The user's project stays theirs: shared setup in the `.pml`, private state out of version control,
   project interpreters untouched.
3. Safe by default: commands from shared project files need the user's approval; network-facing
   features (MCP server) are off and local-only until turned on.
4. Extensible: a documented plugin API and an MCP server rather than a closed box.
