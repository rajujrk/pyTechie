# Third-Party Notices

PyTechie incorporates or integrates with the following open-source software, fonts, and tools. Each component remains the copyright of its respective authors and is distributed under its own license.

## Runtime & Bundled Libraries

| Package | Version | License | Project URL |
|---|---|---|---|
| `@anthropic-ai/sdk` | 1.8.0 | Apache-2.0 | https://github.com/anthropics/anthropic-sdk-typescript |
| `@xterm/xterm` | 6.0.0 | MIT | https://github.com/xtermjs/xterm.js |
| `@xterm/addon-fit` | 0.11.0 | MIT | https://github.com/xtermjs/xterm.js |
| `@xterm/addon-web-links` | 0.12.0 | MIT | https://github.com/xtermjs/xterm.js |
| `dompurify` | 3.4.17 | MPL-2.0 OR Apache-2.0 | https://github.com/cure53/DOMPurify |
| `electron` | 45.3.1 | MIT | https://github.com/electron/electron |
| `lucide-react` | 1.72.0 | ISC | https://lucide.dev |
| `marked` | 18.2.0 | MIT | https://marked.js.org |
| `mermaid` | 11.12.0 | MIT | https://github.com/mermaid-js/mermaid |
| `monaco-editor` | 0.57.0 | MIT | https://github.com/microsoft/monaco-editor |
| `node-pty` | 1.1.0 | MIT | https://github.com/microsoft/node-pty |
| `react` / `react-dom` | 19.3.1 | MIT | https://react.dev |
| `ssh2` | 1.16.0 | MIT | https://github.com/mscdex/ssh2 |
| `yaml` | 2.8.1 | ISC | https://eemeli.org/yaml/ |
| `zustand` | 5.1.0 | MIT | https://github.com/pmndrs/zustand |

Electron bundles Chromium and Node.js; their respective third-party notices are included in packaged Electron distributions (`LICENSES.chromium.html` and `LICENSE`).

## Build & Test Tooling

| Package | Version | License | Project URL |
|---|---|---|---|
| `electron-builder` | 26.18.1 | MIT | https://github.com/electron-userland/electron-builder |
| `electron-vite` | 6.0.0 | MIT | https://electron-vite.org |
| `playwright` | 1.65.0 | Apache-2.0 | https://playwright.dev |
| `typescript` | 7.0.2 | Apache-2.0 | https://www.typescriptlang.org |
| `vite` | 8.3.8 | MIT | https://vite.dev |
| `vitest` | 5.1.0 | MIT | https://vitest.dev |

## Python Tools Installed On First Launch (`tools-venv`)

On first launch, PyTechie creates a local private virtual environment (`tools-venv`) containing:

| Package | License | Project URL |
|---|---|---|
| `jedi` | MIT | https://github.com/davidhalter/jedi |
| `ruff` | MIT | https://github.com/astral-sh/ruff |
| `debugpy` | MIT | https://github.com/microsoft/debugpy |

Optional type checkers (`mypy`, `basedpyright`, `ty`) and database drivers are installed on demand by the user into private environments under their respective open-source licenses.

## Fonts (Documentation Site — `web/assets/fonts/`)

| Font | License |
|---|---|
| Onest | SIL Open Font License 1.1 (OFL-1.1) |
| Fragment Mono | SIL Open Font License 1.1 (OFL-1.1) |

## Trademarks & Non-Affiliation

PyTechie is an independent project developed by Rajkumar Jayakumar (https://rajutechie.com). All third-party product names, logos, and trademarks mentioned in documentation or integrations (including Python, Jupyter, Django, FastAPI, Docker, Git, GitHub, GitLab, PostgreSQL, SQLite, DuckDB, PyTorch, TensorFlow, Hugging Face, Anthropic/Claude, macOS, Windows, and Linux) are the property of their respective owners and do not imply affiliation or endorsement.
