// Hugging Face Hub browser — public Hub API search with code insertion.
const { h } = pytechie.lib
const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n ?? 0))

function snippet(kind, item) {
  if (kind === 'datasets') return `from datasets import load_dataset\n\nds = load_dataset(${JSON.stringify(item.id)})\nprint(ds)\n`
  const task = item.pipeline_tag || 'text-generation'
  return `from transformers import pipeline\n\npipe = pipeline(${JSON.stringify(task)}, model=${JSON.stringify(item.id)})\nprint(pipe("Hello from PyTechie!"))\n`
}

pytechie.registerToolWindow({
  id: 'hub',
  title: 'Hugging Face Hub',
  icon: 'Smile',
  side: 'right',
  render(el) {
    let kind = 'models'
    const list = h('div', { className: 'panel-body' })
    const input = h('input', { className: 'input grow', placeholder: 'Search the Hub (e.g. llama, whisper, sentiment)', style: { height: '26px' } })
    const tabs = h('div', { className: 'subtabs' })
    const drawTabs = () => tabs.replaceChildren(...['models', 'datasets'].map((k) => h('span', { className: `subtab${k === kind ? ' on' : ''}`, onClick: () => { kind = k; drawTabs(); search() } }, k[0].toUpperCase() + k.slice(1))))
    let seq = 0
    const search = async () => {
      const q = input.value.trim()
      const my = ++seq
      list.replaceChildren(h('div', { className: 'empty' }, 'Searching…'))
      try {
        const res = await pytechie.http(`https://huggingface.co/api/${kind}?search=${encodeURIComponent(q)}&sort=downloads&direction=-1&limit=40`)
        if (my !== seq) return
        if (res.status !== 200) throw new Error(`Hub returned ${res.status}`)
        const items = JSON.parse(res.body)
        if (!items.length) return list.replaceChildren(h('div', { className: 'empty' }, 'No results'))
        list.replaceChildren(...items.map((it) => h('div', { style: { padding: '8px 12px', borderBottom: '1px solid var(--border)' } },
          h('div', { className: 'row' }, h('b', { className: 'ellipsis grow' }, it.id), it.pipeline_tag ? h('span', { className: 'badge accent' }, it.pipeline_tag) : null),
          h('div', { className: 'row faint', style: { fontSize: '12px', margin: '3px 0 6px' } }, `↓ ${fmt(it.downloads)}`, `♥ ${fmt(it.likes)}`, it.library_name ? `· ${it.library_name}` : ''),
          h('div', { className: 'row' },
            h('button', { className: 'btn small', onClick: () => pytechie.workspace.insertText(snippet(kind, it)) }, 'Insert code'),
            h('button', { className: 'btn small', onClick: () => navigator.clipboard.writeText(it.id).then(() => pytechie.ui.notify('success', `Copied ${it.id}`)) }, 'Copy ID'),
            h('button', { className: 'btn small', onClick: () => pytechie.ui.openExternal(`https://huggingface.co/${kind === 'datasets' ? 'datasets/' : ''}${it.id}`) }, 'Open')))))
      } catch (e) {
        if (my === seq) list.replaceChildren(h('div', { className: 'empty' }, `Search failed: ${e.message}`))
      }
    }
    let t
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 400) })
    drawTabs()
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Hugging Face Hub'), tabs),
      h('div', { className: 'row', style: { padding: '8px 10px', borderBottom: '1px solid var(--border)' } }, input,
        h('button', { className: 'btn small', title: 'Install transformers + datasets', onClick: () => pytechie.python.install(['transformers', 'datasets', 'huggingface_hub']) }, 'Install libs')),
      list))
    search()
  }
})

pytechie.registerCommand('open', 'Hugging Face: Search the Hub', () => pytechie.showToolWindow('hub'))
