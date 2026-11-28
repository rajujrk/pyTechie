// SQLite Browser — uses Python's built-in sqlite3 through the project interpreter (no extra packages).
const { h, basename } = pytechie.lib

const RUNNER = `
import json, pathlib, sqlite3, sys
path, sql, mode = sys.argv[1], sys.argv[2], sys.argv[3]
con = sqlite3.connect(pathlib.Path(path).resolve().as_uri() + "?mode=" + mode, uri=True)
try:
    cur = con.execute(sql)
    rows = cur.fetchmany(2000) if cur.description else []
    cols = [d[0] for d in cur.description] if cur.description else []
    con.commit()
    print(json.dumps({"columns": cols, "rows": [[None if v is None else str(v) for v in r] for r in rows], "changes": con.total_changes}))
except Exception as e:
    print(json.dumps({"error": f"{type(e).__name__}: {e}"}))
`

async function query(path, sql, writable) {
  const args = [path, sql, writable ? 'rw' : 'ro']
  const py = pytechie.python.interpreter()
  const r = py ? await pytechie.python.run(RUNNER, args) : await pytechie.exec('python3', ['-c', RUNNER, ...args])
  const line = r.stdout.trim().split('\n').pop()
  if (!line) throw new Error(r.stderr || 'no output from python')
  const res = JSON.parse(line)
  if (res.error) throw new Error(res.error)
  return res
}

pytechie.registerFileViewer({
  id: 'db',
  extensions: ['sqlite', 'sqlite3', 'db'],
  render(el, { path }) {
    let writable = false
    const tables = h('div', { className: 'pane', style: { width: '200px', borderRight: '1px solid var(--border)' } })
    const sql = h('textarea', { className: 'input mono', rows: 3, style: { width: '100%' } })
    const result = h('div', { className: 'grow', style: { overflow: 'auto' } })
    const status = h('span', { className: 'faint', style: { fontSize: '12px' } })
    const run = async () => {
      status.textContent = 'Running…'
      try {
        const res = await query(path, sql.value, writable)
        status.textContent = res.columns.length ? `${res.rows.length} rows${res.rows.length === 2000 ? ' (limited)' : ''}` : `OK · ${res.changes} changes`
        result.replaceChildren(h('table', { className: 'datagrid' },
          h('thead', null, h('tr', null, res.columns.map((c) => h('th', null, c)))),
          h('tbody', null, res.rows.map((r) => h('tr', null, r.map((v) => h('td', { className: v === null ? 'faint' : '' }, v === null ? 'NULL' : v)))))))
      } catch (e) {
        status.textContent = ''
        result.replaceChildren(h('div', { className: 'banner' }, e.message))
      }
    }
    const loadTables = async () => {
      try {
        const res = await query(path, "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name", false)
        tables.replaceChildren(h('div', { className: 'section-title' }, 'Tables'), ...res.rows.map(([name, type]) => h('div', { className: 'list-row', onClick: () => { sql.value = `SELECT * FROM "${name.replace(/"/g, '""')}" LIMIT 200`; run() } }, type === 'view' ? '◇ ' : '▦ ', name)))
        if (res.rows.length) { sql.value = `SELECT * FROM "${res.rows[0][0].replace(/"/g, '""')}" LIMIT 200`; run() }
      } catch (e) {
        tables.replaceChildren(h('div', { className: 'banner' }, e.message))
      }
    }
    const rw = h('input', { type: 'checkbox', onChange: (e) => { writable = e.target.checked } })
    sql.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run() })
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'diff-head' }, h('span', { className: 'mono', style: { fontWeight: 600 } }, basename(path)), h('span', { className: 'spacer' }), h('label', { className: 'check', style: { fontSize: '12px' } }, rw, 'Allow writes'), status, h('button', { className: 'btn small primary', onClick: run }, 'Run ⌘↩')),
      h('div', { className: 'split-pane grow', style: { minHeight: '0' } }, tables, h('div', { className: 'pane grow col', style: { gap: '0' } }, h('div', { style: { padding: '8px' } }, sql), result))))
    loadTables()
  }
})
