// Pull Requests — GitHub PRs through the gh CLI (uses the user's existing gh login; no tokens stored here).
// List → details: overview (description, conversation, comment, review, merge / ready / close),
// changed files with line comments, and checks. New pull requests from a branch.
const { h } = pytechie.lib
const gh = (args) => pytechie.exec('gh', args, { timeout: 90000 })
const errText = (r) => (r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).slice(-2).join('\n') || `gh exited with code ${r.code}`
async function ghJson(args) {
  const r = await gh(args)
  if (r.code !== 0) throw new Error(errText(r))
  return JSON.parse(r.stdout || 'null')
}
const md = (text) => {
  const d = h('div', { className: 'markdown pr-md' })
  d.innerHTML = pytechie.lib.sanitize(pytechie.lib.marked(text || ''))
  return d
}
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
const STATE = { OPEN: 'ok', MERGED: 'accent', CLOSED: 'danger' }
const REVIEW = { APPROVED: ['ok', 'approved'], CHANGES_REQUESTED: ['danger', 'requested changes'], COMMENTED: ['', 'reviewed'], DISMISSED: ['', 'review dismissed'], PENDING: ['warn', 'pending review'] }

const CSS = `
.pr-head { padding: 10px 12px; border-bottom: 1px solid var(--border); }
.pr-title { font-size: 14px; font-weight: 600; }
.pr-md { font-size: 12.5px; overflow-wrap: anywhere; }
.pr-md p { margin: 4px 0; }
.pr-item { padding: 8px 12px; border-bottom: 1px solid var(--border); }
.pr-box { padding: 8px 12px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px; }
.pr-error { color: var(--danger); font-size: 12px; white-space: pre-wrap; }
.pr-file-head { position: sticky; top: 0; background: var(--panel); padding: 5px 10px; border-bottom: 1px solid var(--border); display: flex; gap: 8px; align-items: center; font-size: 12px; z-index: 1; }
.pr-patch { font: 11.5px/17px var(--mono, monospace); }
.pr-line { display: flex; white-space: pre; cursor: pointer; }
.pr-line:hover { background: var(--hover); }
.pr-line .no { width: 38px; flex-shrink: 0; text-align: right; padding-right: 8px; color: var(--text-faint); user-select: none; }
.pr-line.add { background: color-mix(in srgb, var(--ok) 12%, transparent); }
.pr-line.del { background: color-mix(in srgb, var(--danger) 12%, transparent); cursor: default; }
.pr-line.hunk { color: var(--info); cursor: default; }
.pr-review-comment, .pr-inline-form { margin: 4px 10px 6px 46px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--panel); font-family: var(--ui-font, sans-serif); white-space: normal; }
`

pytechie.registerToolWindow({
  id: 'list',
  title: 'Pull Requests',
  icon: 'GitPullRequest',
  side: 'left',
  render(el) {
    let state = 'open'
    const root = h('div', { className: 'col', style: { gap: '0', height: '100%' } })

    // ------------------------------------------------------------------ list
    const showList = async () => {
      const body = h('div', { className: 'panel-body' }, h('div', { className: 'empty' }, 'Loading…'))
      const tabs = h('div', { className: 'subtabs' }, ...['open', 'merged', 'closed'].map((s) => h('span', { className: `subtab${s === state ? ' on' : ''}`, onClick: () => { state = s; showList() } }, s)))
      root.replaceChildren(
        h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Pull Requests'), tabs, h('span', { className: 'spacer' }),
          h('button', { className: 'btn small', title: 'Create a pull request from a branch', onClick: showCreate }, 'New'),
          h('button', { className: 'btn small', onClick: showList }, 'Refresh')),
        body)
      const r = await gh(['pr', 'list', '--state', state, '--limit', '50', '--json', 'number,title,author,headRefName,isDraft,updatedAt,url,reviewDecision'])
      if (r.code !== 0) {
        const msg = r.code === -1 || /not found|ENOENT/.test(r.stderr) ? 'The GitHub CLI (gh) is not installed. Install it with: brew install gh' : /auth login|not logged/.test(r.stderr) ? 'gh is not logged in. Run “gh auth login” in the terminal.' : errText(r) || 'This project has no GitHub remote.'
        return body.replaceChildren(h('div', { className: 'empty' }, msg, msg.includes('auth login') ? h('button', { className: 'btn small', onClick: () => pytechie.terminal.run('gh auth login') }, 'Log in…') : null))
      }
      const prs = JSON.parse(r.stdout || '[]')
      if (!prs.length) return body.replaceChildren(h('div', { className: 'empty' }, `No ${state} pull requests.`))
      body.replaceChildren(...prs.map((p) => h('div', { className: 'pr-item pr-row', style: { cursor: 'pointer' }, onClick: () => showDetail(p.number) },
        h('div', { className: 'row' }, h('span', { className: 'faint mono' }, `#${p.number}`), h('b', { className: 'grow ellipsis', title: p.title }, p.title), p.isDraft ? h('span', { className: 'badge' }, 'draft') : null,
          REVIEW[p.reviewDecision] ? h('span', { className: `badge ${REVIEW[p.reviewDecision][0]}` }, REVIEW[p.reviewDecision][1]) : null),
        h('div', { className: 'faint', style: { fontSize: '12px', marginTop: '2px' } }, `${p.author?.login ?? ''} · ${p.headRefName} · ${new Date(p.updatedAt).toLocaleDateString()}`))))
    }

    // ------------------------------------------------------------------ create
    const showCreate = async () => {
      const title = h('input', { className: 'input', placeholder: 'Title' })
      const body = h('textarea', { className: 'input', rows: 6, placeholder: 'Description (Markdown)' })
      const base = h('input', { className: 'input', placeholder: 'Base branch' })
      const head = h('input', { className: 'input', placeholder: 'Head branch (pushed to GitHub)' })
      const draft = h('input', { type: 'checkbox' })
      const error = h('div', { className: 'pr-error' })
      const create = async () => {
        error.textContent = ''
        if (!title.value.trim() || !head.value.trim()) return (error.textContent = 'Enter a title and the head branch.')
        const r = await gh(['pr', 'create', '--title', title.value.trim(), '--body', body.value, '--head', head.value.trim(), ...(base.value.trim() ? ['--base', base.value.trim()] : []), ...(draft.checked ? ['--draft'] : [])])
        if (r.code !== 0) return (error.textContent = errText(r))
        const n = /\/pull\/(\d+)/.exec(r.stdout)
        pytechie.ui.notify('success', 'Pull request created', r.stdout.trim())
        if (n) showDetail(Number(n[1]))
        else showList()
      }
      root.replaceChildren(
        h('div', { className: 'panel-head' }, h('button', { className: 'btn small', onClick: showList }, '← Back'), h('span', { className: 'title' }, 'New Pull Request')),
        h('div', { className: 'panel-body' }, h('div', { className: 'pr-box' },
          h('label', { className: 'faint', style: { fontSize: '12px' } }, 'Title'), title,
          h('label', { className: 'faint', style: { fontSize: '12px' } }, 'Head branch → base branch'), head, base,
          h('label', { className: 'faint', style: { fontSize: '12px' } }, 'Description'), body,
          h('label', { className: 'check', style: { fontSize: '12px' } }, draft, 'Create as draft'),
          h('div', { className: 'row' }, h('button', { className: 'btn small primary', onClick: create }, 'Create Pull Request')),
          error)))
      // defaults: the repository's default branch as base, the current local branch as head
      const [repo, cur] = await Promise.all([ghJson(['repo', 'view', '--json', 'defaultBranchRef']).catch(() => null), pytechie.exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'])])
      if (repo?.defaultBranchRef?.name && !base.value) base.value = repo.defaultBranchRef.name
      if (cur.code === 0 && !head.value) head.value = cur.stdout.trim()
    }

    // ------------------------------------------------------------------ details
    const showDetail = async (n, tab = 'overview') => {
      const content = h('div', { className: 'panel-body' }, h('div', { className: 'empty' }, `Loading #${n}…`))
      const tabsEl = h('div', { className: 'subtabs' })
      root.replaceChildren(
        h('div', { className: 'panel-head' }, h('button', { className: 'btn small', onClick: showList }, '← Back'), tabsEl, h('span', { className: 'spacer' }),
          h('button', { className: 'btn small', onClick: () => showDetail(n, tab) }, 'Refresh')),
        content)
      let pr
      try {
        pr = await ghJson(['pr', 'view', String(n), '--json', 'number,title,body,author,state,isDraft,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,reviewDecision,labels,comments,reviews,url,additions,deletions,changedFiles,createdAt'])
      } catch (e) {
        return content.replaceChildren(h('div', { className: 'empty pr-error' }, e.message))
      }
      const setTab = (t) => showDetail(n, t)
      tabsEl.replaceChildren(...[['overview', 'Overview'], ['files', `Files (${pr.changedFiles})`], ['checks', 'Checks']].map(([id, label]) =>
        h('span', { className: `subtab${tab === id ? ' on' : ''}`, onClick: () => setTab(id) }, label)))
      const head = h('div', { className: 'pr-head' },
        h('div', { className: 'row' }, h('span', { className: `badge ${STATE[pr.state] ?? ''} pr-state` }, pr.isDraft && pr.state === 'OPEN' ? 'DRAFT' : pr.state), h('span', { className: 'faint mono' }, `#${pr.number}`), h('span', { className: 'spacer' }),
          h('button', { className: 'btn small', onClick: () => pytechie.ui.openExternal(pr.url) }, 'Open on GitHub')),
        h('div', { className: 'pr-title', style: { margin: '6px 0 2px' } }, pr.title),
        h('div', { className: 'faint', style: { fontSize: '12px' } }, `${pr.author?.login ?? ''} wants to merge ${pr.headRefName} into ${pr.baseRefName} · +${pr.additions} −${pr.deletions}`),
        pr.labels?.length ? h('div', { className: 'row', style: { marginTop: '4px', flexWrap: 'wrap', gap: '4px' } }, pr.labels.map((l) => h('span', { className: 'badge' }, l.name))) : null)
      if (tab === 'files') return showFiles(pr, content, head)
      if (tab === 'checks') return showChecks(pr, content, head)

      // conversation: issue comments and reviews in time order
      const items = [
        ...pr.comments.map((c) => ({ at: c.createdAt, who: c.author?.login, body: c.body, kind: 'comment' })),
        ...pr.reviews.map((r) => ({ at: r.submittedAt, who: r.author?.login, body: r.body, kind: 'review', state: r.state }))
      ].sort((a, b) => String(a.at).localeCompare(String(b.at)))
      const error = h('div', { className: 'pr-error' })
      const text = h('textarea', { className: 'input', rows: 4, placeholder: 'Leave a comment (Markdown)' })
      const act = async (args, done) => {
        error.textContent = ''
        const r = await gh(args)
        if (r.code !== 0) return (error.textContent = errText(r))
        pytechie.ui.notify('success', done)
        showDetail(n, 'overview')
      }
      const method = h('select', { className: 'input', title: 'Merge method' }, h('option', { value: 'merge' }, 'Create a merge commit'), h('option', { value: 'squash' }, 'Squash and merge'), h('option', { value: 'rebase' }, 'Rebase and merge'))
      const delBranch = h('input', { type: 'checkbox', checked: true })
      const open = pr.state === 'OPEN'
      // h() skips null children; replaceChildren would print them, so the optional box is filtered
      content.replaceChildren(...[head,
        h('div', { className: 'pr-item' }, pr.body ? md(pr.body) : h('span', { className: 'faint' }, 'No description.')),
        ...items.map((i) => h('div', { className: `pr-item pr-${i.kind}` },
          h('div', { className: 'row', style: { fontSize: '12px' } }, h('b', null, i.who ?? ''), i.kind === 'review' && REVIEW[i.state] ? h('span', { className: `badge ${REVIEW[i.state][0]}` }, REVIEW[i.state][1]) : h('span', { className: 'faint' }, 'commented'), h('span', { className: 'spacer' }), h('span', { className: 'faint' }, when(i.at))),
          i.body ? md(i.body) : null)),
        h('div', { className: 'pr-box' }, text,
          h('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } },
            h('button', { className: 'btn small primary', onClick: () => text.value.trim() && act(['pr', 'comment', String(n), '--body', text.value], 'Comment added') }, 'Comment'),
            h('span', { className: 'spacer' }),
            h('button', { className: 'btn small', title: 'Submit a review with this text', disabled: !open, onClick: () => text.value.trim() ? act(['pr', 'review', String(n), '--comment', '--body', text.value], 'Review submitted') : (error.textContent = 'A comment review needs text.') }, 'Review'),
            h('button', { className: 'btn small', disabled: !open, onClick: () => act(['pr', 'review', String(n), '--approve', ...(text.value.trim() ? ['--body', text.value] : [])], 'Approved') }, 'Approve'),
            h('button', { className: 'btn small danger', disabled: !open, onClick: () => text.value.trim() ? act(['pr', 'review', String(n), '--request-changes', '--body', text.value], 'Changes requested') : (error.textContent = 'Say what should change.') }, 'Request Changes')),
          error),
        open
          ? h('div', { className: 'pr-box' },
              h('div', { className: 'faint', style: { fontSize: '12px' } }, `Mergeable: ${String(pr.mergeable).toLowerCase()} · ${String(pr.mergeStateStatus).toLowerCase()}${REVIEW[pr.reviewDecision] ? ` · ${REVIEW[pr.reviewDecision][1]}` : ''}`),
              pr.isDraft
                ? h('div', { className: 'row' }, h('button', { className: 'btn small primary', onClick: () => act(['pr', 'ready', String(n)], 'Marked ready for review') }, 'Ready for Review'))
                : h('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } }, method, h('label', { className: 'check', style: { fontSize: '12px' } }, delBranch, 'Delete branch'),
                    h('button', { className: 'btn small primary', onClick: () => act(['pr', 'merge', String(n), `--${method.value}`, ...(delBranch.checked ? ['--delete-branch'] : [])], `Merged #${n}`) }, 'Merge')),
              h('div', { className: 'row' }, h('button', { className: 'btn small', onClick: () => act(['pr', 'checkout', String(n)], `Checked out #${n}`) }, 'Checkout'), h('button', { className: 'btn small danger', onClick: () => act(['pr', 'close', String(n)], `Closed #${n}`) }, 'Close')))
          : pr.state === 'CLOSED' ? h('div', { className: 'pr-box' }, h('div', { className: 'row' }, h('button', { className: 'btn small', onClick: () => act(['pr', 'reopen', String(n)], `Reopened #${n}`) }, 'Reopen'))) : null].filter(Boolean))
    }

    // changed files: the patch per file; click a line (new side) to comment on it
    const showFiles = async (pr, content, head) => {
      content.replaceChildren(head, h('div', { className: 'empty' }, 'Loading files…'))
      let files, comments
      try {
        ;[files, comments] = await Promise.all([
          ghJson(['api', '--paginate', `repos/{owner}/{repo}/pulls/${pr.number}/files`]),
          ghJson(['api', '--paginate', `repos/{owner}/{repo}/pulls/${pr.number}/comments`])
        ])
      } catch (e) {
        return content.replaceChildren(head, h('div', { className: 'empty pr-error' }, e.message))
      }
      const blocks = files.map((f) => {
        const patch = h('div', { className: 'pr-patch' })
        const lines = (f.patch ?? '').split('\n')
        let newNo = 0
        for (const l of lines) {
          const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l)
          if (hunk) {
            newNo = Number(hunk[1])
            patch.append(h('div', { className: 'pr-line hunk' }, h('span', { className: 'no' }, ''), l))
            continue
          }
          const kind = l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx'
          const no = kind === 'del' ? null : newNo++
          const row = h('div', { className: `pr-line ${kind}`, title: no ? 'Click to comment on this line' : '' }, h('span', { className: 'no' }, no ? String(no) : ''), l)
          patch.append(row)
          for (const c of comments.filter((x) => x.path === f.filename && x.line === no && no)) patch.append(h('div', { className: 'pr-review-comment' }, h('div', { className: 'row', style: { fontSize: '11.5px' } }, h('b', null, c.user?.login ?? ''), h('span', { className: 'faint' }, when(c.created_at))), md(c.body)))
          if (no)
            row.addEventListener('click', () => {
              if (row.nextSibling?.classList?.contains('pr-inline-form')) return
              const box = h('textarea', { className: 'input', rows: 3, placeholder: `Comment on ${f.filename}:${no}` })
              const err = h('div', { className: 'pr-error' })
              const form = h('div', { className: 'pr-inline-form' }, box, h('div', { className: 'row', style: { marginTop: '4px', gap: '6px' } },
                h('button', { className: 'btn small primary', onClick: async () => {
                  if (!box.value.trim()) return
                  const r = await gh(['api', '-X', 'POST', `repos/{owner}/{repo}/pulls/${pr.number}/comments`, '-f', `body=${box.value}`, '-f', `commit_id=${pr.headRefOid}`, '-f', `path=${f.filename}`, '-F', `line=${no}`, '-f', 'side=RIGHT'])
                  if (r.code !== 0) return (err.textContent = errText(r))
                  showFiles(pr, content, head)
                } }, 'Add Comment'),
                h('button', { className: 'btn small', onClick: () => form.remove() }, 'Cancel')), err)
              row.after(form)
              box.focus()
            })
        }
        return h('div', { className: 'pr-file' },
          h('div', { className: 'pr-file-head' }, h('span', { className: 'badge' }, f.status), h('span', { className: 'mono grow ellipsis' }, f.filename), h('span', { style: { color: 'var(--ok)' } }, `+${f.additions}`), h('span', { style: { color: 'var(--danger)' } }, `−${f.deletions}`)),
          f.patch ? patch : h('div', { className: 'faint', style: { padding: '6px 12px' } }, 'No text diff (binary or too large).'))
      })
      content.replaceChildren(head, ...(blocks.length ? blocks : [h('div', { className: 'empty' }, 'No changed files.')]))
    }

    const showChecks = async (pr, content, head) => {
      content.replaceChildren(head, h('div', { className: 'empty' }, 'Loading checks…'))
      const r = await gh(['pr', 'checks', String(pr.number), '--json', 'name,state,bucket,link,workflow'])
      let checks = []
      try {
        checks = JSON.parse(r.stdout || '[]')
      } catch {
        /* gh prints a message instead of JSON when nothing is reported */
      }
      if (!checks.length) return content.replaceChildren(head, h('div', { className: 'empty' }, r.code === 0 || /no checks/i.test(r.stderr) ? 'No checks reported for this pull request.' : errText(r)))
      const color = { pass: 'var(--ok)', fail: 'var(--danger)', pending: 'var(--warn)', skipping: 'var(--text-faint)', cancel: 'var(--text-faint)' }
      content.replaceChildren(head, ...checks.map((c) => h('div', { className: 'list-row', onClick: () => c.link && pytechie.ui.openExternal(c.link) },
        h('span', { style: { color: color[c.bucket] ?? 'var(--text-dim)' } }, '●'), h('span', { className: 'grow ellipsis' }, `${c.workflow ? `${c.workflow} / ` : ''}${c.name}`), h('span', { className: 'faint', style: { fontSize: '11.5px' } }, String(c.state).toLowerCase()))))
    }

    el.append(h('style', null, CSS), root)
    showList()
  }
})
