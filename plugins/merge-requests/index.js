// Merge Requests — GitLab MRs through the glab CLI (uses the user's existing glab login; no tokens stored here).
// List → details: overview (description, comments, approvals; comment, approve / revoke, merge, ready, checkout,
// close / reopen), changes with line comments, and the latest pipeline's jobs. New merge requests from a branch.
// glab's documented subcommands are used where they exist; notes, discussions, approvals and pipelines go through
// `glab api` (the GitLab REST API; :id is the project of the current repository).
const { h } = pytechie.lib
const glab = (args, input) => pytechie.exec('glab', args, { timeout: 90000, ...(input !== undefined ? { input } : {}) })
const errText = (r) => (r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).slice(-2).join('\n') || `glab exited with code ${r.code}`
async function json(args, input) {
  const r = await glab(args, input)
  if (r.code !== 0) throw new Error(errText(r))
  return JSON.parse(r.stdout || 'null')
}
const api = (path, ...rest) => json(['api', `projects/:id/merge_requests/${path}`, ...rest])
const md = (text) => {
  const d = h('div', { className: 'markdown mr-md' })
  d.innerHTML = pytechie.lib.sanitize(pytechie.lib.marked(text || ''))
  return d
}
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
const STATE = { opened: 'ok', merged: 'accent', closed: 'danger', locked: '' }
const JOB = { success: 'var(--ok)', failed: 'var(--danger)', running: 'var(--info)', pending: 'var(--warn)', canceled: 'var(--text-faint)', skipped: 'var(--text-faint)', manual: 'var(--text-dim)' }

const CSS = `
.mr-head { padding: 10px 12px; border-bottom: 1px solid var(--border); }
.mr-title { font-size: 14px; font-weight: 600; }
.mr-md { font-size: 12.5px; overflow-wrap: anywhere; }
.mr-md p { margin: 4px 0; }
.mr-item { padding: 8px 12px; border-bottom: 1px solid var(--border); }
.mr-box { padding: 8px 12px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px; }
.mr-error { color: var(--danger); font-size: 12px; white-space: pre-wrap; }
.mr-file-head { position: sticky; top: 0; background: var(--panel); padding: 5px 10px; border-bottom: 1px solid var(--border); display: flex; gap: 8px; align-items: center; font-size: 12px; z-index: 1; }
.mr-patch { font: 11.5px/17px var(--mono, monospace); }
.mr-line { display: flex; white-space: pre; cursor: pointer; }
.mr-line:hover { background: var(--hover); }
.mr-line .no { width: 38px; flex-shrink: 0; text-align: right; padding-right: 8px; color: var(--text-faint); user-select: none; }
.mr-line.add { background: color-mix(in srgb, var(--ok) 12%, transparent); }
.mr-line.del { background: color-mix(in srgb, var(--danger) 12%, transparent); cursor: default; }
.mr-line.hunk { color: var(--info); cursor: default; }
.mr-comment, .mr-inline-form { margin: 4px 10px 6px 46px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--panel); font-family: var(--ui-font, sans-serif); white-space: normal; }
`

pytechie.registerToolWindow({
  id: 'list',
  title: 'Merge Requests',
  icon: 'GitMerge',
  side: 'left',
  render(el) {
    let state = 'open'
    const root = h('div', { className: 'col', style: { gap: '0', height: '100%' } })

    // ------------------------------------------------------------------ list
    const showList = async () => {
      const body = h('div', { className: 'panel-body' }, h('div', { className: 'empty' }, 'Loading…'))
      const tabs = h('div', { className: 'subtabs' }, ...['open', 'merged', 'closed'].map((s) => h('span', { className: `subtab${s === state ? ' on' : ''}`, onClick: () => { state = s; showList() } }, s)))
      root.replaceChildren(
        h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'Merge Requests'), tabs, h('span', { className: 'spacer' }),
          h('button', { className: 'btn small', title: 'Create a merge request from a branch', onClick: showCreate }, 'New'),
          h('button', { className: 'btn small', onClick: showList }, 'Refresh')),
        body)
      const r = await glab(['mr', 'list', ...(state === 'merged' ? ['--merged'] : state === 'closed' ? ['--closed'] : []), '--per-page', '50', '--output', 'json'])
      if (r.code !== 0) {
        const missing = r.code === -1 || /not found|ENOENT/.test(r.stderr)
        const auth = /auth login|not logged|401|unauthorized/i.test(r.stderr)
        const msg = missing ? 'The GitLab CLI (glab) is not installed. Install it with: brew install glab' : auth ? 'glab is not logged in. Run “glab auth login” in the terminal.' : errText(r) || 'This project has no GitLab remote.'
        return body.replaceChildren(h('div', { className: 'empty mr-message' }, msg, auth ? h('button', { className: 'btn small', onClick: () => pytechie.terminal.run('glab auth login') }, 'Log in…') : null))
      }
      const mrs = JSON.parse(r.stdout || '[]')
      if (!mrs.length) return body.replaceChildren(h('div', { className: 'empty' }, `No ${state} merge requests.`))
      body.replaceChildren(...mrs.map((m) => h('div', { className: 'mr-item mr-row', style: { cursor: 'pointer' }, onClick: () => showDetail(m.iid) },
        h('div', { className: 'row' }, h('span', { className: 'faint mono' }, `!${m.iid}`), h('b', { className: 'grow ellipsis', title: m.title }, m.title), m.draft ? h('span', { className: 'badge' }, 'draft') : null),
        h('div', { className: 'faint', style: { fontSize: '12px', marginTop: '2px' } }, `${m.author?.username ?? ''} · ${m.source_branch} → ${m.target_branch} · ${new Date(m.updated_at).toLocaleDateString()}`))))
    }

    // ------------------------------------------------------------------ create
    const showCreate = async () => {
      const title = h('input', { className: 'input', placeholder: 'Title' })
      const body = h('textarea', { className: 'input', rows: 6, placeholder: 'Description (Markdown)' })
      const target = h('input', { className: 'input', placeholder: 'Target branch' })
      const source = h('input', { className: 'input', placeholder: 'Source branch (pushed to GitLab)' })
      const draft = h('input', { type: 'checkbox' })
      const error = h('div', { className: 'mr-error' })
      const create = async () => {
        error.textContent = ''
        if (!title.value.trim() || !source.value.trim()) return (error.textContent = 'Enter a title and the source branch.')
        const r = await glab(['mr', 'create', '--title', title.value.trim(), '--description', body.value, '--source-branch', source.value.trim(),
          ...(target.value.trim() ? ['--target-branch', target.value.trim()] : []), ...(draft.checked ? ['--draft'] : []), '--yes'])
        if (r.code !== 0) return (error.textContent = errText(r))
        const n = /merge_requests\/(\d+)/.exec(r.stdout)
        pytechie.ui.notify('success', 'Merge request created', r.stdout.trim().split('\n').pop())
        if (n) showDetail(Number(n[1]))
        else showList()
      }
      root.replaceChildren(
        h('div', { className: 'panel-head' }, h('button', { className: 'btn small', onClick: showList }, '← Back'), h('span', { className: 'title' }, 'New Merge Request')),
        h('div', { className: 'panel-body' }, h('div', { className: 'mr-box' },
          h('label', { className: 'faint', style: { fontSize: '12px' } }, 'Title'), title,
          h('label', { className: 'faint', style: { fontSize: '12px' } }, 'Source branch → target branch'), source, target,
          h('label', { className: 'faint', style: { fontSize: '12px' } }, 'Description'), body,
          h('label', { className: 'check', style: { fontSize: '12px' } }, draft, 'Create as draft'),
          h('div', { className: 'row' }, h('button', { className: 'btn small primary', onClick: create }, 'Create Merge Request')),
          error)))
      const cur = await pytechie.exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
      if (cur.code === 0 && !source.value) source.value = cur.stdout.trim()
    }

    // ------------------------------------------------------------------ details
    const showDetail = async (iid, tab = 'overview') => {
      const content = h('div', { className: 'panel-body' }, h('div', { className: 'empty' }, `Loading !${iid}…`))
      const tabsEl = h('div', { className: 'subtabs' })
      root.replaceChildren(
        h('div', { className: 'panel-head' }, h('button', { className: 'btn small', onClick: showList }, '← Back'), tabsEl, h('span', { className: 'spacer' }),
          h('button', { className: 'btn small', onClick: () => showDetail(iid, tab) }, 'Refresh')),
        content)
      let mr
      try {
        mr = await json(['mr', 'view', String(iid), '--output', 'json'])
      } catch (e) {
        return content.replaceChildren(h('div', { className: 'empty mr-error' }, e.message))
      }
      tabsEl.replaceChildren(...[['overview', 'Overview'], ['changes', 'Changes'], ['pipeline', 'Pipeline']].map(([id, label]) =>
        h('span', { className: `subtab${tab === id ? ' on' : ''}`, onClick: () => showDetail(iid, id) }, label)))
      const head = h('div', { className: 'mr-head' },
        h('div', { className: 'row' }, h('span', { className: `badge ${STATE[mr.state] ?? ''} mr-state` }, mr.draft && mr.state === 'opened' ? 'draft' : mr.state), h('span', { className: 'faint mono' }, `!${mr.iid}`), h('span', { className: 'spacer' }),
          h('button', { className: 'btn small', onClick: () => pytechie.ui.openExternal(mr.web_url) }, 'Open on GitLab')),
        h('div', { className: 'mr-title', style: { margin: '6px 0 2px' } }, mr.title),
        h('div', { className: 'faint', style: { fontSize: '12px' } }, `${mr.author?.username ?? ''} wants to merge ${mr.source_branch} into ${mr.target_branch}`),
        mr.labels?.length ? h('div', { className: 'row', style: { marginTop: '4px', flexWrap: 'wrap', gap: '4px' } }, mr.labels.map((l) => h('span', { className: 'badge' }, typeof l === 'string' ? l : l.name))) : null)
      if (tab === 'changes') return showChanges(mr, content, head)
      if (tab === 'pipeline') return showPipeline(mr, content, head)

      const [notes, approvals] = await Promise.all([
        api(`${iid}/notes?sort=asc&order_by=created_at&per_page=100`).catch(() => []),
        api(`${iid}/approvals`).catch(() => null)
      ])
      const error = h('div', { className: 'mr-error' })
      const text = h('textarea', { className: 'input', rows: 4, placeholder: 'Leave a comment (Markdown)' })
      const act = async (args, done, input) => {
        error.textContent = ''
        const r = await glab(args, input)
        if (r.code !== 0) return (error.textContent = errText(r))
        pytechie.ui.notify('success', done)
        showDetail(iid, 'overview')
      }
      const squash = h('input', { type: 'checkbox' })
      const rebase = h('input', { type: 'checkbox' })
      const removeSource = h('input', { type: 'checkbox', checked: true })
      const open = mr.state === 'opened'
      const approved = approvals?.approved_by?.map((a) => a.user?.username).filter(Boolean) ?? []
      content.replaceChildren(...[head,
        h('div', { className: 'mr-item' }, mr.description ? md(mr.description) : h('span', { className: 'faint' }, 'No description.')),
        approved.length ? h('div', { className: 'mr-item faint', style: { fontSize: '12px' } }, `Approved by ${approved.join(', ')}`) : null,
        ...notes.filter((n) => !n.system).map((n) => h('div', { className: 'mr-item mr-note' },
          h('div', { className: 'row', style: { fontSize: '12px' } }, h('b', null, n.author?.username ?? ''), h('span', { className: 'faint' }, n.position ? `on ${n.position.new_path}:${n.position.new_line ?? ''}` : 'commented'), h('span', { className: 'spacer' }), h('span', { className: 'faint' }, when(n.created_at))),
          md(n.body))),
        h('div', { className: 'mr-box' }, text,
          h('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } },
            h('button', { className: 'btn small primary', onClick: () => text.value.trim() && act(['api', `projects/:id/merge_requests/${iid}/notes`, '--method', 'POST', '--raw-field', `body=${text.value}`], 'Comment added') }, 'Comment'),
            h('span', { className: 'spacer' }),
            h('button', { className: 'btn small', disabled: !open, onClick: () => act(['mr', 'approve', String(iid)], 'Approved') }, 'Approve'),
            h('button', { className: 'btn small', disabled: !open || !approved.length, title: 'Withdraw your approval', onClick: () => act(['api', `projects/:id/merge_requests/${iid}/unapprove`, '--method', 'POST'], 'Approval withdrawn') }, 'Revoke')),
          error),
        open
          ? h('div', { className: 'mr-box' },
              h('div', { className: 'faint', style: { fontSize: '12px' } }, `Merge status: ${String(mr.detailed_merge_status ?? mr.merge_status ?? 'unknown').replace(/_/g, ' ')}`),
              mr.draft
                ? h('div', { className: 'row' }, h('button', { className: 'btn small primary', onClick: () => act(['mr', 'update', String(iid), '--ready'], 'Marked ready') }, 'Mark as Ready'))
                : h('div', { className: 'row', style: { flexWrap: 'wrap', gap: '6px' } },
                    h('label', { className: 'check', style: { fontSize: '12px' } }, squash, 'Squash'), h('label', { className: 'check', style: { fontSize: '12px' } }, rebase, 'Rebase'),
                    h('label', { className: 'check', style: { fontSize: '12px' } }, removeSource, 'Delete source branch'),
                    h('button', { className: 'btn small primary', onClick: () => act(['mr', 'merge', String(iid), '--yes', ...(squash.checked ? ['--squash'] : []), ...(rebase.checked ? ['--rebase'] : []), ...(removeSource.checked ? ['--remove-source-branch'] : [])], `Merged !${iid}`) }, 'Merge')),
              h('div', { className: 'row' },
                h('button', { className: 'btn small', onClick: () => act(['mr', 'checkout', String(iid)], `Checked out !${iid}`) }, 'Checkout'),
                h('button', { className: 'btn small danger', onClick: () => act(['api', `projects/:id/merge_requests/${iid}`, '--method', 'PUT', '--raw-field', 'state_event=close'], `Closed !${iid}`) }, 'Close')))
          : mr.state === 'closed'
            ? h('div', { className: 'mr-box' }, h('div', { className: 'row' }, h('button', { className: 'btn small', onClick: () => act(['api', `projects/:id/merge_requests/${iid}`, '--method', 'PUT', '--raw-field', 'state_event=reopen'], `Reopened !${iid}`) }, 'Reopen')))
            : null].filter(Boolean))
    }

    // changes: the diff per file; click a line (new side) to start a discussion on it
    const showChanges = async (mr, content, head) => {
      content.replaceChildren(head, h('div', { className: 'empty' }, 'Loading changes…'))
      let diffs, notes
      try {
        ;[diffs, notes] = await Promise.all([api(`${mr.iid}/diffs?per_page=100`), api(`${mr.iid}/notes?sort=asc&per_page=100`).catch(() => [])])
      } catch (e) {
        return content.replaceChildren(head, h('div', { className: 'empty mr-error' }, e.message))
      }
      const lineNotes = notes.filter((n) => n.position?.new_line)
      const blocks = diffs.map((f) => {
        const patch = h('div', { className: 'mr-patch' })
        let newNo = 0
        for (const l of (f.diff ?? '').split('\n')) {
          const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l)
          if (hunk) {
            newNo = Number(hunk[1])
            patch.append(h('div', { className: 'mr-line hunk' }, h('span', { className: 'no' }, ''), l))
            continue
          }
          if (!l && newNo === 0) continue
          const kind = l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx'
          const no = kind === 'del' ? null : newNo++
          const row = h('div', { className: `mr-line ${kind}`, title: no ? 'Click to comment on this line' : '' }, h('span', { className: 'no' }, no ? String(no) : ''), l)
          patch.append(row)
          for (const n of lineNotes.filter((x) => x.position.new_path === f.new_path && x.position.new_line === no && no))
            patch.append(h('div', { className: 'mr-comment' }, h('div', { className: 'row', style: { fontSize: '11.5px' } }, h('b', null, n.author?.username ?? ''), h('span', { className: 'faint' }, when(n.created_at))), md(n.body)))
          if (no)
            row.addEventListener('click', () => {
              if (row.nextSibling?.classList?.contains('mr-inline-form')) return
              const box = h('textarea', { className: 'input', rows: 3, placeholder: `Comment on ${f.new_path}:${no}` })
              const err = h('div', { className: 'mr-error' })
              const form = h('div', { className: 'mr-inline-form' }, box, h('div', { className: 'row', style: { marginTop: '4px', gap: '6px' } },
                h('button', { className: 'btn small primary', onClick: async () => {
                  if (!box.value.trim()) return
                  const refs = mr.diff_refs ?? {}
                  // a discussion on a line of the new version (the position goes as a JSON body)
                  const body = JSON.stringify({ body: box.value, position: { position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, old_path: f.old_path, new_path: f.new_path, new_line: no } })
                  const r = await glab(['api', `projects/:id/merge_requests/${mr.iid}/discussions`, '--method', 'POST', '--header', 'Content-Type: application/json', '--input', '-'], body)
                  if (r.code !== 0) return (err.textContent = errText(r))
                  showChanges(mr, content, head)
                } }, 'Add Comment'),
                h('button', { className: 'btn small', onClick: () => form.remove() }, 'Cancel')), err)
              row.after(form)
              box.focus()
            })
        }
        const status = f.new_file ? 'added' : f.deleted_file ? 'deleted' : f.renamed_file ? 'renamed' : 'modified'
        return h('div', { className: 'mr-file' },
          h('div', { className: 'mr-file-head' }, h('span', { className: 'badge' }, status), h('span', { className: 'mono grow ellipsis' }, f.renamed_file ? `${f.old_path} → ${f.new_path}` : f.new_path)),
          f.diff ? patch : h('div', { className: 'faint', style: { padding: '6px 12px' } }, 'No text diff (binary or too large).'))
      })
      content.replaceChildren(head, ...(blocks.length ? blocks : [h('div', { className: 'empty' }, 'No changes.')]))
    }

    // pipeline: the jobs of the merge request's latest pipeline
    const showPipeline = async (mr, content, head) => {
      content.replaceChildren(head, h('div', { className: 'empty' }, 'Loading the pipeline…'))
      try {
        const pipelines = await api(`${mr.iid}/pipelines`)
        if (!pipelines?.length) return content.replaceChildren(head, h('div', { className: 'empty' }, 'No pipelines for this merge request.'))
        const p = pipelines[0]
        const jobs = await json(['api', `projects/:id/pipelines/${p.id}/jobs?per_page=100`])
        content.replaceChildren(head,
          h('div', { className: 'list-row', onClick: () => pytechie.ui.openExternal(p.web_url) }, h('span', { style: { color: JOB[p.status] ?? 'var(--text-dim)' } }, '●'), h('b', { className: 'grow' }, `Pipeline #${p.id}`), h('span', { className: 'faint' }, p.status)),
          ...jobs.map((j) => h('div', { className: 'list-row', style: { paddingLeft: '24px' }, onClick: () => j.web_url && pytechie.ui.openExternal(j.web_url) },
            h('span', { style: { color: JOB[j.status] ?? 'var(--text-dim)' } }, '●'), h('span', { className: 'grow ellipsis' }, `${j.stage} / ${j.name}`), h('span', { className: 'faint', style: { fontSize: '11.5px' } }, j.status))))
      } catch (e) {
        content.replaceChildren(head, h('div', { className: 'empty mr-error' }, e.message))
      }
    }

    el.append(h('style', null, CSS), root)
    showList()
  }
})
