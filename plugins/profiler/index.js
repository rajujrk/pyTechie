// Profiler — stdlib cProfile + pstats; results come back through a JSON file named by a marker line.
// Views: statistics table, call graph (callers / function / callees) and a flame graph rebuilt from
// pstats caller data (each child's width is the time it took when called from its parent).
const { h, basename } = pytechie.lib

const WRAPPER = `
import cProfile, json, os, pstats, runpy, sys, tempfile, traceback
target = os.path.abspath(sys.argv[1])
sys.argv = [target] + sys.argv[2:]
sys.path.insert(0, os.path.dirname(target))
prof = cProfile.Profile()
try:
    prof.runcall(runpy.run_path, target, run_name="__main__")
except SystemExit:
    pass
except BaseException:
    traceback.print_exc()
st = pstats.Stats(prof)
stats = st.stats
keys = sorted(stats, key=lambda k: -stats[k][3])[:800]
index = {k: i for i, k in enumerate(keys)}
rows = [[k[2], k[0], k[1], stats[k][1], stats[k][0], stats[k][2], stats[k][3]] for k in keys]
edges = []
for callee in keys:
    for caller, (cc, nc, tt, ct) in stats[callee][4].items():
        if caller in index:
            edges.append([index[caller], index[callee], ct, nc])
children = {}
for caller_i, callee_i, ct, nc in edges:
    children.setdefault(caller_i, []).append((callee_i, ct))
root = next((index[k] for k in keys if k[0] == target and k[2] == "<module>"), 0 if keys else None)
total = st.total_tt or 1e-9
def tree(i, t, path, depth):
    node = {"i": i, "t": t, "c": []}
    if depth < 48:
        for j, ct in sorted(children.get(i, []), key=lambda x: -x[1]):
            if j not in path and ct >= total * 0.002:
                node["c"].append(tree(j, min(ct, t), path | {j}, depth + 1))
    return node
flame = tree(root, rows[root][6], {root}, 0) if root is not None else None
out = os.path.join(tempfile.mkdtemp(prefix="pytechie-prof-"), "profile.json")
with open(out, "w") as fh:
    json.dump({"total": st.total_tt, "rows": rows, "edges": edges, "flame": flame}, fh)
print("@@PYTECHIE_PROFILE@@" + out, flush=True)
`

// plugin-local styles (removed with the tool window)
const CSS = `
.callgraph { display: grid; grid-template-columns: 1fr minmax(220px, 1fr) 1fr; gap: 14px; padding: 10px 12px; align-items: start; }
.callgraph-col.center { position: sticky; top: 10px; }
.callgraph-node { border: 1px solid var(--border); border-radius: 8px; padding: 6px 9px; margin-bottom: 6px; cursor: pointer; background: var(--panel); }
.callgraph-node:hover { border-color: var(--accent); }
.callgraph-node.focus { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent) inset; }
.callgraph-bar { height: 3px; background: var(--hover); border-radius: 2px; margin-top: 4px; }
.callgraph-bar > div { height: 100%; background: var(--accent); border-radius: 2px; }
.flame { position: relative; margin: 2px 10px 10px; }
.flame-bar { position: absolute; height: 19px; box-sizing: border-box; padding: 0 4px; font: 11px/19px var(--mono, monospace); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; border-radius: 3px; border: 1px solid var(--panel); background: color-mix(in srgb, #e9a23b 75%, var(--panel)); color: #1b1300; }
.flame-bar.lib { background: color-mix(in srgb, #8b7cf6 55%, var(--panel)); color: var(--text); }
.flame-bar:hover { filter: brightness(1.15); }
`

const COLS = [['Function', 0], ['Calls', 3], ['Own (s)', 5], ['Total (s)', 6], ['Own %', 7]]
const fmt = (s) => (s >= 1 ? `${s.toFixed(2)} s` : `${(s * 1000).toFixed(1)} ms`)

pytechie.registerToolWindow({
  id: 'results',
  title: 'Profiler',
  icon: 'Gauge',
  side: 'bottom',
  render(el) {
    let data = null
    let view = 'stats'
    let sortCol = 6
    let hideLib = true
    let focus = null // call graph: selected row index
    let zoom = null // flame graph: node shown at full width
    const body = h('div', { className: 'grow', style: { overflow: 'auto', position: 'relative' } })
    const status = h('span', { className: 'faint', style: { fontSize: '12px' } })
    const tabs = h('div', { className: 'subtabs' })
    const log = h('pre', { className: 'output', style: { margin: '0', maxHeight: '110px', overflow: 'auto', borderTop: '1px solid var(--border)', display: 'none' } })
    const root = () => pytechie.workspace.root() || ''
    const isLib = (file) => file.includes('site-packages') || file.startsWith('~') || file.startsWith('<') || !file.startsWith(root())
    const where = (r) => (r[1].startsWith('~') ? 'built-in' : `${r[1].replace(root() + '/', '')}:${r[2]}`)
    const open = (r) => r[2] && !r[1].startsWith('<') && !r[1].startsWith('~') && pytechie.workspace.openFile(r[1], r[2])

    const drawStats = () => {
      const rows = data.rows.map((r, i) => [...r, data.total ? (r[5] / data.total) * 100 : 0, i]).filter((r) => !hideLib || !isLib(r[1]))
      rows.sort((a, b) => (sortCol === 0 ? String(a[0]).localeCompare(String(b[0])) : b[sortCol] - a[sortCol]))
      body.replaceChildren(h('table', { className: 'datagrid', style: { width: '100%' } },
        h('thead', null, h('tr', null, COLS.map(([label, i]) => h('th', { style: { cursor: 'pointer' }, onClick: () => { sortCol = i; draw() } }, label + (sortCol === i ? ' ▼' : ''))), h('th', null, 'Location'))),
        h('tbody', null, rows.slice(0, 400).map((r) => h('tr', {
          style: { cursor: 'pointer' },
          title: 'Click: open source · Double-click: show in call graph',
          onClick: () => open(r),
          onDblclick: () => { focus = r[8]; view = 'graph'; draw() }
        },
          h('td', { className: 'mono' }, r[0]), h('td', { className: 'num' }, String(r[3])), h('td', { className: 'num' }, r[5].toFixed(4)), h('td', { className: 'num' }, r[6].toFixed(4)),
          h('td', { className: 'num' }, `${r[7].toFixed(1)}%`), h('td', { className: 'faint ellipsis', title: r[1] }, where(r)))))))
    }

    // Call graph: who calls the selected function and what it calls, with the time on each edge.
    const drawGraph = () => {
      if (focus === null) focus = data.flame ? data.flame.i : 0
      const me = data.rows[focus]
      const callers = data.edges.filter((e) => e[1] === focus).sort((a, b) => b[2] - a[2])
      const callees = data.edges.filter((e) => e[0] === focus).sort((a, b) => b[2] - a[2])
      const max = Math.max(1e-9, ...callers.map((e) => e[2]), ...callees.map((e) => e[2]))
      const node = (i, e, side) => {
        const r = data.rows[i]
        return h('div', { className: 'callgraph-node', title: `${where(r)}\nClick to center the graph on ${r[0]}`, onClick: () => { focus = i; draw() } },
          h('div', { className: 'row', style: { gap: '6px' } }, side === 'in' ? null : h('span', { className: 'faint' }, '→'), h('span', { className: 'mono grow ellipsis' }, r[0]), side === 'in' ? h('span', { className: 'faint' }, '→') : null),
          h('div', { className: 'faint', style: { fontSize: '11px' } }, `${fmt(e[2])} · ${e[3]} call${e[3] === 1 ? '' : 's'}`),
          h('div', { className: 'callgraph-bar' }, h('div', { style: { width: `${(e[2] / max) * 100}%` } })))
      }
      body.replaceChildren(h('div', { className: 'callgraph' },
        h('div', { className: 'callgraph-col' }, h('div', { className: 'section-title' }, `Callers (${callers.length})`), ...(callers.length ? callers.map((e) => node(e[0], e, 'in')) : [h('div', { className: 'faint', style: { padding: '4px 8px' } }, 'Entry point')])),
        h('div', { className: 'callgraph-col center' },
          h('div', { className: 'callgraph-node focus', onClick: () => open(me), title: 'Open source' },
            h('div', { className: 'mono', style: { fontWeight: '600' } }, me[0]),
            h('div', { className: 'faint', style: { fontSize: '11px' } }, where(me)),
            h('div', { style: { fontSize: '12px', marginTop: '4px' } }, `total ${fmt(me[6])} · own ${fmt(me[5])} · ${me[3]} calls`))),
        h('div', { className: 'callgraph-col' }, h('div', { className: 'section-title' }, `Callees (${callees.length})`), ...(callees.length ? callees.map((e) => node(e[1], e, 'out')) : [h('div', { className: 'faint', style: { padding: '4px 8px' } }, 'Leaf function')]))))
    }

    // Flame graph: rows are call depth (top = entry point), width = time; click to zoom, double-click to open.
    const drawFlame = () => {
      if (!data.flame) return body.replaceChildren(h('div', { className: 'empty' }, 'No call tree was recorded.'))
      const top = zoom ?? data.flame
      const ROW = 20
      const bars = []
      let depthMax = 0
      const walk = (n, left, depth) => {
        depthMax = Math.max(depthMax, depth)
        const r = data.rows[n.i]
        const w = (n.t / top.t) * 100
        if (w < 0.15) return
        bars.push(h('div', {
          className: `flame-bar${isLib(r[1]) ? ' lib' : ''}`,
          style: { left: `${left}%`, width: `${w}%`, top: `${depth * ROW}px` },
          title: `${r[0]} — ${fmt(n.t)} (${((n.t / data.flame.t) * 100).toFixed(1)}%)\n${where(r)}`,
          onClick: () => { zoom = n; draw() },
          onContextmenu: (e) => { e.preventDefault(); open(r) }
        }, w > 3 ? r[0] : ''))
        let x = left
        for (const c of n.c) {
          walk(c, x, depth + 1)
          x += (c.t / top.t) * 100
        }
      }
      walk(top, 0, 0)
      body.replaceChildren(
        h('div', { className: 'row', style: { padding: '4px 10px', gap: '8px', fontSize: '12px' } },
          h('span', { className: 'faint' }, zoom ? `Zoomed into ${data.rows[zoom.i][0]}` : 'Click a frame to zoom, right-click to open its source'),
          zoom ? h('button', { className: 'btn small', onClick: () => { zoom = null; draw() } }, 'Reset zoom') : null),
        h('div', { className: 'flame', style: { height: `${(depthMax + 1) * ROW + 4}px` } }, ...bars))
    }

    const draw = () => {
      tabs.replaceChildren(...[['stats', 'Statistics'], ['graph', 'Call Graph'], ['flame', 'Flame Graph']].map(([id, label]) =>
        h('span', { className: `subtab${view === id ? ' on' : ''}`, onClick: () => { view = id; draw() } }, label)))
      if (!data) return
      if (view === 'graph') drawGraph()
      else if (view === 'flame') drawFlame()
      else drawStats()
    }

    const profile = () => {
      const py = pytechie.python.interpreter()
      const f = pytechie.workspace.currentFile()
      if (!py) return pytechie.ui.notify('warning', 'Profiler', 'Configure a Python interpreter first.')
      if (!f || !f.endsWith('.py')) return pytechie.ui.notify('info', 'Open the Python script to profile')
      status.textContent = `Profiling ${basename(f)}…`
      log.style.display = 'block'
      log.textContent = ''
      let out = ''
      const t0 = Date.now()
      const proc = pytechie.process.spawn(py, ['-c', WRAPPER, f])
      proc.onOutput((s) => {
        const m = /@@PYTECHIE_PROFILE@@(.+)/.exec(s)
        if (m) out = m[1].trim()
        log.textContent = (log.textContent + s.replace(/@@PYTECHIE_PROFILE@@.+\n?/, '')).slice(-6000)
      })
      proc.onExit(async () => {
        try {
          data = JSON.parse(await pytechie.workspace.readFile(out))
          focus = null
          zoom = null
          status.textContent = `${basename(f)} · ${data.total.toFixed(3)} s CPU · wall ${((Date.now() - t0) / 1000).toFixed(1)} s`
          draw()
        } catch {
          status.textContent = 'No profile was produced — see the output below.'
        }
      })
    }
    const libToggle = h('input', { type: 'checkbox', checked: hideLib, onChange: (e) => { hideLib = e.target.checked; draw() } })
    el.append(h('style', null, CSS), h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head', style: { gap: '8px' } }, h('span', { className: 'title' }, 'Profiler'), tabs, status, h('span', { className: 'spacer' }),
        h('label', { className: 'check', style: { fontSize: '12px' } }, libToggle, 'Only project code'),
        h('button', { className: 'btn small primary', onClick: profile }, 'Profile current file')),
      body, log))
    draw()
    body.replaceChildren(h('div', { className: 'empty' }, 'Open a script and press “Profile current file” to see where the time goes.'))
  }
})

pytechie.registerCommand('open', 'Profiler: Open Profiler', () => pytechie.showToolWindow('results'))
