// Endpoints — static route discovery with Python's ast (no framework import, nothing executed).
const { h } = pytechie.lib

const SCANNER = `
import ast, json, os, sys
root = sys.argv[1]
SKIP = {"node_modules", "__pycache__", "site-packages", "build", "dist", "venv", "env"}
VERBS = {"get", "post", "put", "delete", "patch", "options", "head", "route", "api_route", "websocket"}
out = []
apps = []
for dp, dirs, files in os.walk(root):
    dirs[:] = [d for d in dirs if d not in SKIP and not d.startswith(".")]
    for fn in files:
        if not fn.endswith(".py"):
            continue
        p = os.path.join(dp, fn)
        try:
            tree = ast.parse(open(p, encoding="utf-8", errors="replace").read())
        except (SyntaxError, ValueError):
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                callee = node.value.func
                if (callee.id if isinstance(callee, ast.Name) else getattr(callee, "attr", "")) == "FastAPI":
                    apps.append({"file": p, "var": node.targets[0].id, "line": node.lineno})
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for dec in node.decorator_list:
                    if not (isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute) and dec.func.attr in VERBS):
                        continue
                    if not (dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str)):
                        continue
                    verb = dec.func.attr
                    methods = [verb.upper()] if verb not in ("route", "api_route", "websocket") else ["WS"] if verb == "websocket" else ["GET"]
                    for kw in dec.keywords:
                        if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)):
                            methods = [e.value.upper() for e in kw.value.elts if isinstance(e, ast.Constant)] or methods
                    for m in methods:
                        out.append({"method": m, "path": dec.args[0].value, "file": p, "line": node.lineno,
                                    "handler": node.name, "owner": ast.unparse(dec.func.value)})
            elif fn == "urls.py" and isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("path", "re_path"):
                if node.args and isinstance(node.args[0], ast.Constant):
                    out.append({"method": "ANY", "path": "/" + node.args[0].value.lstrip("^/"), "file": p, "line": node.lineno,
                                "handler": ast.unparse(node.args[1]) if len(node.args) > 1 else "", "owner": "django"})
print(json.dumps({"routes": out, "apps": apps}))
`

// Imports the FastAPI app module (its top-level code runs) and prints the app's OpenAPI schema.
const OPENAPI = `
import importlib.util, json, os, sys
path, var, root = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path[:0] = [os.path.dirname(path), root]
spec = importlib.util.spec_from_file_location("_pytechie_openapi_app", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print("@@OPENAPI@@" + json.dumps(getattr(mod, var).openapi()))
`

const COLORS = { GET: 'var(--ok)', POST: 'var(--info)', PUT: 'var(--warn)', PATCH: 'var(--warn)', DELETE: 'var(--danger)', WS: 'var(--accent-2)', ANY: 'var(--text-dim)' }

async function scan() {
  const root = pytechie.workspace.root()
  const r = pytechie.python.interpreter() ? await pytechie.python.run(SCANNER, [root]) : await pytechie.exec('python3', ['-c', SCANNER, root])
  const line = r.stdout.trim().split('\n').pop()
  if (!line) throw new Error(r.stderr || 'scanner produced no output')
  return JSON.parse(line)
}

pytechie.registerToolWindow({
  id: 'list',
  title: 'Endpoints',
  icon: 'Waypoints',
  side: 'right',
  render(el) {
    let items = []
    let apps = []
    const base = h('input', { className: 'input', value: pytechie.storage.get('baseUrl', 'http://127.0.0.1:8000'), style: { height: '24px', width: '170px' }, title: 'Base URL for test requests' })
    base.addEventListener('change', () => pytechie.storage.set('baseUrl', base.value.replace(/\/$/, '')))
    const filter = h('input', { className: 'input grow', placeholder: 'Filter by path, method or handler', style: { height: '24px' } })
    const list = h('div', { className: 'panel-body' })
    const openapiBtn = h('button', { className: 'btn small', disabled: true, title: 'Build the FastAPI app\'s OpenAPI schema (imports the app module with the project interpreter)', onClick: () => exportOpenApi() }, 'OpenAPI')
    const draw = () => {
      const q = filter.value.toLowerCase()
      const shown = items.filter((e) => !q || `${e.method} ${e.path} ${e.handler}`.toLowerCase().includes(q))
      if (!items.length) return list.replaceChildren(h('div', { className: 'empty' }, 'No FastAPI / Starlette / Flask / Django routes found in this project.'))
      list.replaceChildren(...shown.map((e) => {
        const status = h('span', { className: 'faint', style: { fontSize: '11.5px' } })
        const tryIt = h('button', { className: 'btn small', title: 'Send a GET request', onClick: async (ev) => {
          ev.stopPropagation()
          status.textContent = '…'
          try {
            const res = await pytechie.http(base.value.replace(/\/$/, '') + e.path)
            status.textContent = `${res.status} · ${res.time} ms`
            status.style.color = res.status < 400 ? 'var(--ok)' : 'var(--danger)'
          } catch (err) {
            status.textContent = 'not reachable'
            status.style.color = 'var(--danger)'
          }
        } }, 'GET')
        return h('div', { className: 'list-row', title: `${e.file}:${e.line}`, onClick: () => pytechie.workspace.openFile(e.file, e.line) },
          h('span', { className: 'mono', style: { width: '52px', fontSize: '11px', fontWeight: '700', color: COLORS[e.method] || 'var(--text-dim)' } }, e.method),
          h('span', { className: 'mono ellipsis grow' }, e.path),
          h('span', { className: 'faint ellipsis', style: { fontSize: '11.5px', maxWidth: '120px' } }, `${e.owner}.${e.handler}`),
          status,
          e.method === 'GET' && !e.path.includes('{') && !e.path.includes('<') ? tryIt : null)
      }))
    }
    const refresh = async () => {
      list.replaceChildren(h('div', { className: 'empty' }, 'Scanning…'))
      try {
        const found = await scan()
        items = found.routes
        apps = found.apps
        openapiBtn.disabled = !apps.length
        items.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
        draw()
      } catch (e) {
        list.replaceChildren(h('div', { className: 'banner' }, e.message))
      }
    }
    const rel = (f) => f.replace(pytechie.workspace.root() + '/', '')
    // one request per shown route into Scratches/generated-requests.http; path parameters become variables
    const generate = async () => {
      const q = filter.value.toLowerCase()
      const shown = items.filter((e) => e.method !== 'WS' && (!q || `${e.method} ${e.path} ${e.handler}`.toLowerCase().includes(q)))
      if (!shown.length) return pytechie.ui.notify('info', 'No routes to generate requests for')
      const params = new Set()
      const blocks = shown.map((e) => {
        const m = e.method === 'ANY' ? 'GET' : e.method
        const path = e.path
          .replace(/\{([^}:]+)(?::[^}]*)?\}/g, (_, n) => (params.add(n), `{{${n}}}`))
          .replace(/<(?:[^:>]+:)?([^>]+)>/g, (_, n) => (params.add(n), `{{${n}}}`))
        const body = ['POST', 'PUT', 'PATCH'].includes(m) ? 'Content-Type: application/json\n\n{}\n' : ''
        return `### ${e.owner}.${e.handler}  (${rel(e.file)}:${e.line})\n${m} {{base}}${path}\nAccept: application/json\n${body}`
      })
      const text = [`# Requests generated by Endpoints for ${pytechie.workspace.root()}`, `@base = ${base.value.replace(/\/$/, '')}`, ...[...params].map((n) => `@${n} = 1`), '', ...blocks].join('\n')
      const file = `${await pytechie.workspace.scratchDir()}/generated-requests.http`
      await pytechie.workspace.writeFile(file, text)
      pytechie.workspace.openFile(file)
    }
    // shortcut: exports the first FastAPI app found; a chooser is needed once projects hold several
    const exportOpenApi = async () => {
      const a = apps[0]
      if (!a) return
      if (!pytechie.python.interpreter()) return pytechie.ui.notify('warning', 'OpenAPI', 'Configure a Python interpreter first.')
      const r = await pytechie.python.run(OPENAPI, [a.file, a.var, pytechie.workspace.root()])
      const m = /@@OPENAPI@@(.*)/.exec(r.stdout)
      if (!m) return pytechie.ui.notify('error', `Could not build the OpenAPI schema of ${rel(a.file)}`, (r.stderr || r.stdout).trim().split('\n').slice(-3).join('\n'))
      const file = `${await pytechie.workspace.scratchDir()}/openapi-${rel(a.file).replace(/\.py$/, '').replace(/\//g, '.')}.json`
      await pytechie.workspace.writeFile(file, JSON.stringify(JSON.parse(m[1]), null, 2) + '\n')
      pytechie.workspace.openFile(file)
    }
    filter.addEventListener('input', draw)
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head', style: { gap: '6px' } }, h('span', { className: 'title' }, 'Endpoints'), h('span', { className: 'spacer' }), base, h('button', { className: 'btn small', onClick: refresh }, 'Refresh')),
      h('div', { className: 'row', style: { padding: '6px 10px 0', gap: '6px' } },
        h('button', { className: 'btn small', title: 'Write a request for every shown route to Scratches/generated-requests.http', onClick: generate }, 'HTTP requests'),
        openapiBtn),
      h('div', { className: 'row', style: { padding: '6px 10px', borderBottom: '1px solid var(--border)' } }, filter),
      list))
    const off = pytechie.workspace.onDidSave((p) => p.endsWith('.py') && refresh())
    refresh()
    return off
  }
})

pytechie.registerCommand('open', 'Endpoints: Show Routes', () => pytechie.showToolWindow('list'))
