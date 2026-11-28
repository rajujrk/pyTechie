// HTTP Client — compose requests, view status/headers/body, keep a short history; open `.http`
// request files (requests separated by `###`, `@name = value` variables used as `{{name}}`).
const { h, basename } = pytechie.lib

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
const COLORS = { GET: 'var(--ok)', POST: 'var(--info)', PUT: 'var(--warn)', PATCH: 'var(--warn)', DELETE: 'var(--danger)' }

function parseHeaders(text) {
  const out = {}
  for (const line of text.split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

/** `.http` text → { vars, requests: [{ name, method, url, headers, body, line }] } with {{vars}} substituted. */
function parseHttpFile(text) {
  const vars = {}
  const blocks = []
  let cur = null
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '')
    if (/^###/.test(line)) {
      cur = { name: line.replace(/^###\s*/, '').trim(), lines: [], line: i + 1 }
      blocks.push(cur)
      return
    }
    const v = /^@([\w.-]+)\s*=\s*(.*)$/.exec(line)
    if (v && !(cur && cur.lines.some((l) => l.trim() && !/^\s*(#|\/\/)/.test(l)))) {
      vars[v[1]] = v[2].trim()
      return
    }
    if (!cur) {
      cur = { name: '', lines: [], line: i + 1 }
      blocks.push(cur)
    }
    cur.lines.push(line)
  })
  const sub = (s) => s.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m))
  const requests = []
  for (const b of blocks) {
    const lines = b.lines.slice()
    while (lines.length && (!lines[0].trim() || /^\s*(#|\/\/)/.test(lines[0]))) lines.shift()
    if (!lines.length) continue
    const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/i.exec(lines[0].trim()) || /^()(https?:\/\/\S+|\{\{\S+)/.exec(lines[0].trim())
    if (!m) continue
    let i = 1
    const headers = []
    for (; i < lines.length && lines[i].trim(); i++) if (!/^\s*(#|\/\/)/.test(lines[i])) headers.push(lines[i])
    const body = lines.slice(i + 1).join('\n').replace(/\s+$/, '')
    const method = (m[1] || 'GET').toUpperCase()
    requests.push({ name: b.name || `${method} ${m[2]}`, method, url: sub(m[2]), headers: sub(headers.join('\n')), body: sub(body), line: b.line })
  }
  return { vars, requests }
}

async function execute(req) {
  const hdrs = parseHeaders(req.headers)
  if (req.body && !Object.keys(hdrs).some((k) => k.toLowerCase() === 'content-type')) hdrs['Content-Type'] = 'application/json'
  return pytechie.http(req.url, { method: req.method, headers: hdrs, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body || undefined })
}

/** Shows a response (or error) in a meta line + output block. */
function showResponse(meta, out, res, err) {
  if (err) {
    meta.replaceChildren(h('span', { className: 'err' }, err.message || String(err)))
    out.textContent = ''
    return
  }
  const ok = res.status < 400
  meta.replaceChildren(h('span', { className: `badge ${ok ? 'ok' : 'danger'}` }, `${res.status} ${res.statusText}`), h('span', { className: 'faint' }, `${res.time} ms · ${res.body.length.toLocaleString()} bytes · ${res.headers['content-type'] || ''}`))
  let text = res.body
  try {
    text = JSON.stringify(JSON.parse(res.body), null, 2)
  } catch {
    /* not JSON */
  }
  out.textContent = Object.entries(res.headers).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n\n' + text
}

pytechie.registerToolWindow({
  id: 'client',
  title: 'HTTP Client',
  icon: 'Globe',
  side: 'bottom',
  render(el) {
    const last = pytechie.storage.get('last', { method: 'GET', url: 'http://127.0.0.1:8000/', headers: 'Accept: application/json', body: '' })
    const method = h('select', { className: 'input', style: { width: '96px' } }, METHODS.map((m) => h('option', { value: m }, m)))
    method.value = last.method
    const url = h('input', { className: 'input grow mono', value: last.url })
    const headers = h('textarea', { className: 'input mono', rows: 4, placeholder: 'Header: value', value: last.headers })
    const body = h('textarea', { className: 'input mono', rows: 6, placeholder: '{"name": "value"}', value: last.body })
    const meta = h('div', { className: 'row', style: { padding: '6px 10px', borderBottom: '1px solid var(--border)', fontSize: '12px' } }, h('span', { className: 'faint' }, 'Send a request to see the response'))
    const out = h('pre', { className: 'output', style: { margin: '0' } })
    const historyEl = h('div')
    const drawHistory = () => {
      const hist = pytechie.storage.get('history', [])
      historyEl.replaceChildren(h('div', { className: 'section-title' }, 'History'), ...hist.map((r) => h('div', { className: 'list-row', style: { fontSize: '12px' }, onClick: () => { method.value = r.method; url.value = r.url; headers.value = r.headers; body.value = r.body } }, h('b', null, r.method), h('span', { className: 'ellipsis mono' }, r.url))))
    }
    const send = async () => {
      const req = { method: method.value, url: url.value.trim(), headers: headers.value, body: body.value }
      pytechie.storage.set('last', req)
      const hist = [req, ...pytechie.storage.get('history', []).filter((r) => r.url !== req.url || r.method !== req.method)].slice(0, 15)
      pytechie.storage.set('history', hist)
      drawHistory()
      meta.replaceChildren(h('span', { className: 'faint' }, 'Sending…'))
      try {
        showResponse(meta, out, await execute(req))
      } catch (e) {
        showResponse(meta, out, null, e)
      }
    }
    url.addEventListener('keydown', (e) => e.key === 'Enter' && send())
    drawHistory()
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head', style: { gap: '6px' } }, h('span', { className: 'title' }, 'HTTP Client'), method, url, h('button', { className: 'btn small primary', onClick: send }, 'Send')),
      h('div', { className: 'split-pane grow', style: { minHeight: '0' } },
        h('div', { className: 'pane col', style: { width: '380px', padding: '8px 10px', borderRight: '1px solid var(--border)', gap: '6px' } }, h('span', { className: 'faint', style: { fontSize: '12px' } }, 'Headers'), headers, h('span', { className: 'faint', style: { fontSize: '12px' } }, 'Body'), body, historyEl),
        h('div', { className: 'pane grow col', style: { gap: '0' } }, meta, h('div', { className: 'panel-body' }, out)))))
  }
})

// `.http` / `.rest` request files: a list of the requests with a run button each, and the response below.
pytechie.registerFileViewer({
  id: 'http-file',
  extensions: ['http', 'rest'],
  render(el, { path }) {
    const list = h('div', { className: 'panel-body', style: { flex: '0 0 auto', maxHeight: '50%', borderBottom: '1px solid var(--border)' } })
    const meta = h('div', { className: 'row http-meta', style: { padding: '6px 10px', borderBottom: '1px solid var(--border)', fontSize: '12px' } }, h('span', { className: 'faint' }, 'Run a request (▶) to see its response'))
    const out = h('pre', { className: 'output', style: { margin: '0' } })
    let requests = []
    const run = async (r) => {
      meta.replaceChildren(h('span', { className: 'faint' }, `${r.method} ${r.url} …`))
      try {
        showResponse(meta, out, await execute(r))
      } catch (e) {
        showResponse(meta, out, null, e)
      }
    }
    const load = async () => {
      try {
        requests = parseHttpFile(await pytechie.workspace.readFile(path)).requests
      } catch (e) {
        requests = []
        list.replaceChildren(h('div', { className: 'banner' }, e.message))
        return
      }
      if (!requests.length) return list.replaceChildren(h('div', { className: 'empty' }, 'No requests in this file. Add one with “Edit as Text”: ### name, then “GET http://…”.'))
      list.replaceChildren(...requests.map((r) => h('div', { className: 'list-row http-request', title: `line ${r.line}` },
        h('button', { className: 'icon-btn sm', title: 'Run request', onClick: () => run(r) }, '▶'),
        h('span', { className: 'mono', style: { width: '58px', fontSize: '11px', fontWeight: '700', color: COLORS[r.method] || 'var(--text-dim)' } }, r.method),
        h('span', { className: 'mono ellipsis grow' }, r.url),
        h('span', { className: 'faint ellipsis', style: { fontSize: '11.5px', maxWidth: '220px' } }, r.name))))
    }
    const runAll = async () => {
      for (const r of requests) await run(r)
    }
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head', style: { gap: '6px' } }, h('span', { className: 'title' }, basename(path)), h('span', { className: 'spacer' }),
        h('button', { className: 'btn small', onClick: runAll }, 'Run All'),
        h('button', { className: 'btn small', onClick: load }, 'Reload'),
        h('button', { className: 'btn small', onClick: () => pytechie.workspace.openAsText(path) }, 'Edit as Text')),
      list, meta, h('div', { className: 'panel-body grow' }, out)))
    void load()
    return pytechie.workspace.onDidSave((p) => p === path && load())
  }
})

pytechie.registerCommand('open', 'HTTP Client: New Request', () => pytechie.showToolWindow('client'))
