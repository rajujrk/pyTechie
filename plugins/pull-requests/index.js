// Pull Requests — GitHub PRs through the gh CLI (uses the user's existing gh login; no tokens stored here).
const { h } = pytechie.lib
const gh = (args) => pytechie.exec('gh', args, { timeout: 60000 })

pytechie.registerToolWindow({
  id: 'list',
  title: 'Pull Requests',
  icon: 'GitPullRequest',
  side: 'left',
  render(el) {
    let state = 'open'
    const body = h('div', { className: 'panel-body' })
    const diff = h('pre', { className: 'output', style: { margin: '0', maxHeight: '45%', overflow: 'auto', borderTop: '1px solid var(--border)', display: 'none' } })
    const tabs = h('div', { className: 'subtabs' })
    const drawTabs = () => tabs.replaceChildren(...['open', 'merged', 'closed'].map((s) => h('span', { className: `subtab${s === state ? ' on' : ''}`, onClick: () => { state = s; drawTabs(); load() } }, s)))
    const load = async () => {
      body.replaceChildren(h('div', { className: 'empty' }, 'Loading…'))
      const r = await gh(['pr', 'list', '--state', state, '--limit', '50', '--json', 'number,title,author,headRefName,isDraft,updatedAt,url'])
      if (r.code !== 0) {
        const msg = r.code === -1 || /not found|ENOENT/.test(r.stderr) ? 'The GitHub CLI (gh) is not installed. Install it with: brew install gh' : r.stderr.includes('auth') ? 'gh is not logged in. Run “gh auth login” in the terminal.' : r.stderr.trim() || 'This project has no GitHub remote.'
        return body.replaceChildren(h('div', { className: 'empty' }, msg, msg.includes('auth login') ? h('button', { className: 'btn small', onClick: () => pytechie.terminal.run('gh auth login') }, 'Log in…') : null))
      }
      const prs = JSON.parse(r.stdout || '[]')
      if (!prs.length) return body.replaceChildren(h('div', { className: 'empty' }, `No ${state} pull requests.`))
      body.replaceChildren(...prs.map((p) => h('div', { style: { padding: '8px 12px', borderBottom: '1px solid var(--border)' } },
        h('div', { className: 'row' }, h('span', { className: 'faint mono' }, `#${p.number}`), h('b', { className: 'grow ellipsis', title: p.title }, p.title), p.isDraft ? h('span', { className: 'badge' }, 'draft') : null),
        h('div', { className: 'faint', style: { fontSize: '12px', margin: '2px 0 6px' } }, `${p.author?.login ?? ''} · ${p.headRefName} · ${new Date(p.updatedAt).toLocaleDateString()}`),
        h('div', { className: 'row' },
          h('button', { className: 'btn small', onClick: async () => { diff.style.display = 'block'; diff.textContent = 'Loading diff…'; const d = await gh(['pr', 'diff', String(p.number), '--color', 'never']); diff.textContent = d.code === 0 ? d.stdout : d.stderr } }, 'Diff'),
          h('button', { className: 'btn small', onClick: async () => { const c = await gh(['pr', 'checkout', String(p.number)]); pytechie.ui.notify(c.code === 0 ? 'success' : 'error', c.code === 0 ? `Checked out #${p.number}` : 'Checkout failed', c.code === 0 ? p.headRefName : c.stderr) } }, 'Checkout'),
          h('button', { className: 'btn small', onClick: () => pytechie.ui.openExternal(p.url) }, 'Open')))))
    }
    drawTabs()
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } },
      h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Pull Requests'), tabs, h('span', { className: 'spacer' }), h('button', { className: 'btn small', onClick: load }, 'Refresh')),
      body, diff))
    load()
  }
})
