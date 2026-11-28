// CSV / TSV Viewer — table view with sort, filter, "open as text" and "load as DataFrame".
const { h, basename } = pytechie.lib
const MAX_ROWS = 5000

/** RFC 4180-style parser: quoted fields, escaped quotes ("") and newlines inside quotes. */
function parse(text, delim) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === delim) { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else field += c
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows
}

const isNum = (s) => s !== '' && !isNaN(Number(s))

pytechie.registerFileViewer({
  id: 'table',
  extensions: ['csv', 'tsv'],
  async render(el, { path }) {
    el.append(h('div', { className: 'empty' }, 'Loading…'))
    const text = await pytechie.workspace.readFile(path)
    const rows = parse(text, path.toLowerCase().endsWith('.tsv') ? '\t' : ',')
    const header = rows.shift() ?? []
    let sort = null
    let filter = ''
    const tableWrap = h('div', { className: 'grow', style: { overflow: 'auto' } })
    const info = h('span', { className: 'faint' })
    const draw = () => {
      let data = rows
      if (filter) {
        const f = filter.toLowerCase()
        data = data.filter((r) => r.some((c) => c.toLowerCase().includes(f)))
      }
      if (sort) {
        data = [...data].sort((a, b) => {
          const x = a[sort.col] ?? '', y = b[sort.col] ?? ''
          return (isNum(x) && isNum(y) ? Number(x) - Number(y) : x.localeCompare(y)) * sort.dir
        })
      }
      info.textContent = `${rows.length.toLocaleString()} rows × ${header.length} columns${data.length > MAX_ROWS ? ` (showing first ${MAX_ROWS})` : ''}`
      const thead = h('tr', null, h('th', { className: 'idx' }, '#'), header.map((c, i) =>
        h('th', { style: { cursor: 'pointer' }, onClick: () => { sort = sort?.col === i ? (sort.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 }; draw() } },
          c, sort?.col === i ? (sort.dir === 1 ? ' ▲' : ' ▼') : '')))
      const body = data.slice(0, MAX_ROWS).map((r, ri) => h('tr', null, h('td', { className: 'idx' }, String(ri + 1)), header.map((_, ci) => {
        const v = r[ci] ?? ''
        return h('td', { className: isNum(v) ? 'num' : '', title: v }, v)
      })))
      tableWrap.replaceChildren(h('table', { className: 'datagrid' }, h('thead', null, thead), h('tbody', null, body)))
    }
    const toolbar = h('div', { className: 'diff-head' },
      h('span', { className: 'mono', style: { fontWeight: 600 } }, basename(path)), info, h('span', { className: 'spacer' }),
      h('input', { className: 'input', placeholder: 'Filter rows…', style: { height: '24px', width: '200px' }, onInput: (e) => { filter = e.target.value; draw() } }),
      h('button', { className: 'btn small', onClick: () => pytechie.workspace.openAsText(path) }, 'Open as Text'),
      h('button', { className: 'btn small primary', onClick: () => pytechie.console.run(`import pandas as pd\ndf = pd.read_csv(${JSON.stringify(path)}${path.toLowerCase().endsWith('.tsv') ? ", sep='\\t'" : ''})\ndf.head()`) }, 'Load as DataFrame'))
    el.replaceChildren(h('div', { className: 'col', style: { gap: '0', height: '100%' } }, toolbar, tableWrap))
    draw()
  }
})
