// Markdown Preview — Markdown files open rendered (the default viewer for .md), and a side tool window previews the
// Markdown source you are editing, live.
const { h, marked, basename } = pytechie.lib
let viewing = null // the Markdown file shown in the viewer tab, for the side preview

const dirOf = (p) => p.replace(/\/[^/]*$/, '') || '/'
function resolvePath(base, rel) {
  const out = []
  for (const seg of (rel.startsWith('/') ? rel : `${base}/${rel}`).split('/')) {
    if (seg === '..') out.pop()
    else if (seg && seg !== '.') out.push(seg)
  }
  return '/' + out.join('/')
}
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp' }
const slug = (t) => t.trim().toLowerCase().replace(/[^\w\- ]+/g, '').replace(/ /g, '-')

/** Rendered Markdown with working links, anchors, relative images and Mermaid diagrams. */
function renderInto(body, text, path) {
  body.innerHTML = text.trim() ? marked(text) : '<p class="faint">This Markdown file is empty. Click <b>Edit</b> to write it.</p>'
  for (const hd of body.querySelectorAll('h1, h2, h3, h4, h5, h6')) if (!hd.id) hd.id = slug(hd.textContent || '')
  for (const img of body.querySelectorAll('img')) {
    const src = img.getAttribute('src') || ''
    if (!src || /^(https?:|data:)/i.test(src)) continue
    const abs = resolvePath(dirOf(path), decodeURI(src.split(/[?#]/)[0]))
    const type = MIME[(abs.split('.').pop() || '').toLowerCase()]
    if (type) void pytechie.workspace.readBase64(abs).then((b64) => { img.src = `data:${type};base64,${b64}` }, () => { img.alt = `${img.alt || src} (not found)` })
  }
  void pytechie.lib.renderDiagrams?.(body)
}

function followLink(e, body, path) {
  const a = e.target.closest('a')
  if (!a) return
  e.preventDefault() // never navigate the IDE window itself
  const href = a.getAttribute('href') || ''
  if (href.startsWith('#')) return body.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)?.scrollIntoView({ behavior: 'smooth' })
  if (/^https?:/i.test(href)) return void pytechie.ui.openExternal(href)
  if (/^[a-z][\w+.-]*:/i.test(href)) return // mailto: and other schemes are not opened from here
  const target = resolvePath(dirOf(path), decodeURI(href.split('#')[0]))
  if (target) pytechie.workspace.openFile(target)
}

pytechie.registerFileViewer({
  id: 'viewer',
  extensions: ['md', 'markdown'],
  render(el, { path }) {
    const body = h('article', { className: 'md-render md-doc' })
    const toolbar = h('div', { className: 'diff-head' },
      h('span', { className: 'mono', style: { fontWeight: 600 } }, basename(path)),
      h('span', { className: 'faint' }, 'Markdown preview'),
      h('span', { className: 'spacer' }),
      h('button', { className: 'btn small', title: 'Open the Markdown source with the live preview beside it', onClick: () => { pytechie.workspace.openAsText(path); pytechie.showToolWindow('preview') } }, 'Edit with Preview'),
      h('button', { className: 'btn small primary', title: 'Open the Markdown source in the editor', onClick: () => pytechie.workspace.openAsText(path) }, 'Edit'))
    el.replaceChildren(h('div', { className: 'col', style: { gap: '0', height: '100%' } }, toolbar, h('div', { className: 'grow', style: { overflow: 'auto' } }, body)))
    body.addEventListener('click', (e) => followLink(e, body, path))
    let disk = null
    let readAt = 0
    let shown = null
    const tick = async () => {
      if (el.offsetParent) viewing = path
      // the source open in an editor (unsaved edits included), else the file on disk (re-read while visible)
      let text = pytechie.workspace.textOf(path)
      if (text === null) {
        if (disk === null || (el.offsetParent && Date.now() - readAt > 2000)) {
          readAt = Date.now()
          disk = await pytechie.workspace.readFile(path).catch(() => '')
        }
        text = disk
      }
      if (text === shown) return
      shown = text
      renderInto(body, text, path)
    }
    const offSave = pytechie.workspace.onDidSave((p, content) => { if (p === path) disk = content })
    void tick()
    const timer = setInterval(() => void tick(), 600)
    return () => {
      clearInterval(timer)
      offSave?.()
      if (viewing === path) viewing = null
    }
  }
})

pytechie.registerToolWindow({
  id: 'preview',
  title: 'Markdown Preview',
  icon: 'BookOpenText',
  side: 'right',
  render(el) {
    const name = h('span', { className: 'faint', style: { fontSize: '12px' } })
    const body = h('div', { className: 'md-render', style: { padding: '14px 18px', userSelect: 'text' } })
    body.addEventListener('click', (e) => followLink(e, body, pytechie.workspace.currentFile() ?? viewing ?? ''))
    el.append(h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Markdown Preview'), name), h('div', { className: 'panel-body' }, body))
    let last = null
    const disk = new Map()
    const tick = () => {
      const file = pytechie.workspace.currentFile() ?? viewing
      if (!file || !/\.(md|markdown)$/i.test(file)) {
        if (last !== '') {
          body.replaceChildren(h('div', { className: 'empty' }, 'Open a Markdown file to see its preview here.'))
          name.textContent = ''
          last = ''
        }
        return
      }
      // the open editor's text (unsaved edits included); a file shown in the Markdown viewer is read from disk
      const text = pytechie.workspace.currentText() ?? disk.get(file)
      if (text === undefined) {
        void pytechie.workspace.readFile(file).then((t) => disk.set(file, t), () => disk.set(file, ''))
        return
      }
      const key = file + '\u0000' + text
      if (key === last) return
      last = key
      name.textContent = basename(file)
      renderInto(body, text, file) // host renders with marked and sanitizes with DOMPurify
    }
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }
})

pytechie.registerCommand('open', 'Markdown: Open Preview', () => pytechie.showToolWindow('preview'))
