// Markdown Preview — renders the active .md file live in a side tool window.
const { h, marked, basename } = pytechie.lib

pytechie.registerToolWindow({
  id: 'preview',
  title: 'Markdown Preview',
  icon: 'BookOpenText',
  side: 'right',
  render(el) {
    const name = h('span', { className: 'faint', style: { fontSize: '12px' } })
    const body = h('div', { className: 'md-render', style: { padding: '14px 18px', userSelect: 'text' } })
    el.append(h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Markdown Preview'), name), h('div', { className: 'panel-body' }, body))
    let last = null
    const tick = () => {
      const file = pytechie.workspace.currentFile()
      if (!file || !/\.(md|markdown)$/i.test(file)) {
        if (last !== '') {
          body.replaceChildren(h('div', { className: 'empty' }, 'Open a Markdown file to see its preview here.'))
          name.textContent = ''
          last = ''
        }
        return
      }
      const text = pytechie.workspace.currentText() ?? ''
      const key = file + '\u0000' + text
      if (key === last) return
      last = key
      name.textContent = basename(file)
      body.innerHTML = marked(text) // host renders with marked and sanitizes with DOMPurify
    }
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }
})

pytechie.registerCommand('open', 'Markdown: Open Preview', () => pytechie.showToolWindow('preview'))
