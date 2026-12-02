// PyTechie Docs behaviour: icons, keycaps, the module atlas, the catalogue, lightbox, search, reference tables,
// copy buttons, tutorial progress and on-page contents. Plain script so the site works from file:// too.
;(() => {
  'use strict'
  const $ = (s, el = document) => el.querySelector(s)
  const $$ = (s, el = document) => [...el.querySelectorAll(s)]
  const AREAS = window.PT_AREAS || []
  const MODULES = window.PT_MODULES || []
  const REF = window.PT_REF || { commands: [], mcp: { tools: [], versions: [] }, plugins: [] }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const pad = (n) => String(n).padStart(2, '0')
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pytechie-docs:' + k); return v == null ? d : JSON.parse(v) } catch { return d } },
    set(k, v) { try { localStorage.setItem('pytechie-docs:' + k, JSON.stringify(v)) } catch { /* private mode: progress is not kept */ } }
  }

  // ------------------------------------------------------------------ icons (one stroke family, drawn inline)
  const ICONS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    tip: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/>',
    warn: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17h.01"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    play: '<path d="M7 4v16l13-8L7 4z"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z"/><path d="M4 19a2 2 0 0 1 2-2h13"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 13 9 5 9-5"/>',
    plug: '<path d="M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0V8zM12 17v5"/>',
    bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 14h.01M15 14h.01M2 13v3M22 13v3"/>',
    save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3M7 21v-7h10v7"/>',
    tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    code: '<path d="m8 8-5 4 5 4M16 8l5 4-5 4M14 4l-4 16"/>',
    git: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="9" r="2.5"/><path d="M6 8.5v7M18 11.5c0 3-3 4-9.5 5"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'
  }
  const icon = (n, cls = 'icon') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[n] || ''}</svg>`
  const hydrateIcons = (root = document) => $$('i[data-icon]', root).forEach((el) => { el.outerHTML = icon(el.dataset.icon, ['icon', el.className].filter(Boolean).join(' ')) })

  // ------------------------------------------------------------------ keycaps: "Cmd+Shift+A" → ⇧ ⌘ A (macOS order)
  const KEY = { Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Backspace: '⌫' }
  // the macOS modifier symbols are drawn: neither text face has them, and a fallback font renders them tiny
  const MOD = {
    Cmd: ['Command', '<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>'],
    Shift: ['Shift', '<path d="M9 19v-6H5l7-8 7 8h-4v6H9z"/>'],
    Alt: ['Option', '<path d="M3 5h6l6 14h6M14 5h7"/>'],
    Ctrl: ['Control', '<path d="m6 15 6-6 6 6"/>'],
    Enter: ['Return', '<path d="M20 5v6a4 4 0 0 1-4 4H5"/><path d="m9 10-5 5 5 5"/>']
  }
  const GLYPH_KEY = { '⌘': 'Cmd', '⇧': 'Shift', '⌥': 'Alt', '⌃': 'Ctrl', '⏎': 'Enter' }
  const kbd = (k) => MOD[k] ? `<kbd class="mod" title="${MOD[k][0]}"><svg class="kg" viewBox="0 0 24 24" aria-hidden="true">${MOD[k][1]}</svg><span class="sr-only">${MOD[k][0]}</span></kbd>` : `<kbd>${esc(KEY[k] ?? k)}</kbd>`
  const glyphKeys = (root = document) => $$('kbd:not(.mod)', root).forEach((el) => { const k = GLYPH_KEY[el.textContent.trim()]; if (k) el.outerHTML = kbd(k) })
  const ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd']
  // Windows and Linux keys are written out (Ctrl, Alt, Shift), the way those systems label them
  const TEXT_KEY = { Enter: 'Enter', Escape: 'Esc', Backspace: 'Backspace' }
  const textKbd = (k) => `<kbd>${esc(TEXT_KEY[k] ?? KEY[k] ?? k)}</kbd>`
  function keysHtml(spec, other = false) {
    if (!spec) return ''
    const label = spec.replace(/\+(?=.)/g, ' ')
    const cap = other ? textKbd : kbd
    if (spec === 'Shift+Shift') return `<span class="keys" title="Shift twice">${cap('Shift')}${cap('Shift')}</span>`
    const parts = spec.split(/\+(?=.)/)
    const key = parts.pop()
    parts.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))
    return `<span class="keys" title="${esc(label)}">${[...parts, key].map(cap).join('')}</span>`
  }
  // data-keys: macOS keys; data-keys-other: Windows/Linux keys; data-keys-auto: the reader's system, for shortcuts that
  // only swap Cmd for Ctrl (never one of the overridden commands in keymap.ts)
  const hydrateKeys = (root = document) => $$('[data-keys], [data-keys-other], [data-keys-auto]', root).forEach((el) => {
    const auto = el.dataset.keysAuto != null
    const other = el.dataset.keysOther != null || (auto && readerOS() !== 'mac')
    const spec = auto ? (other ? el.dataset.keysAuto.replace(/\bCmd\b/g, 'Ctrl') : el.dataset.keysAuto) : other ? el.dataset.keysOther : el.dataset.keys
    el.outerHTML = spec.split(' ').map((k) => keysHtml(k, other)).join('')
  })

  // ------------------------------------------------------------------ the reader's system: build tabs and shortcut keys
  const detectOS = () => {
    const p = `${navigator.userAgentData?.platform || ''} ${navigator.platform || ''} ${navigator.userAgent}`
    return /Mac|iPhone|iPad/.test(p) ? 'mac' : /Win/.test(p) ? 'win' : /Linux|X11|CrOS/.test(p) ? 'linux' : 'mac'
  }
  const readerOS = () => store.get('os', detectOS())
  function osTabs() {
    const list = $('[data-os-tabs]')
    if (!list) return
    const tabs = $$('[role="tab"]', list)
    const pick = (os, focus = false) => {
      tabs.forEach((t) => { const on = t.dataset.os === os; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus() })
      $$('[data-os-panel]').forEach((p) => { p.hidden = p.dataset.osPanel !== os })
      store.set('os', os)
    }
    list.addEventListener('click', (e) => { const t = e.target.closest('[role="tab"]'); if (t) pick(t.dataset.os) })
    list.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(document.activeElement)
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
      if (i < 0 || !step) return
      e.preventDefault()
      pick(tabs[(i + step + tabs.length) % tabs.length].dataset.os, true)
    })
    const fromHash = /^#(mac|win|linux)$/.exec(location.hash)?.[1]
    pick(fromHash || readerOS())
    if (fromHash) list.scrollIntoView()
  }

  // ------------------------------------------------------------------ chrome: active nav, mobile menus
  function chrome() {
    const page = document.body.dataset.page
    $$('.nav a').forEach((a) => { if (a.dataset.page === page) a.setAttribute('aria-current', 'page') })
    const menu = $('.menu-btn'), nav = $('.nav')
    menu?.addEventListener('click', () => { const open = nav.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)) })
    const side = $('.sidebar'), toggle = $('.sidebar-toggle')
    toggle?.addEventListener('click', () => { const open = side.classList.toggle('open'); toggle.setAttribute('aria-expanded', String(open)) })
    $$('.sidebar nav a').forEach((a) => a.addEventListener('click', () => { if (side.classList.contains('open')) { side.classList.remove('open'); toggle?.setAttribute('aria-expanded', 'false') } }))
  }

  // ------------------------------------------------------------------ lightbox
  let lb = null
  function lightbox({ title, no, shots, index = 0 }) {
    if (!lb) {
      lb = document.createElement('dialog')
      lb.className = 'lightbox'
      lb.setAttribute('aria-label', 'Screenshot viewer')
      lb.innerHTML = `<div class="lightbox-frame"><div class="lightbox-bar"><span class="plate-no"></span><b></b>
        <button class="icon-btn prev" type="button" aria-label="Previous screenshot">${icon('left')}</button>
        <button class="icon-btn next" type="button" aria-label="Next screenshot">${icon('right')}</button>
        <button class="icon-btn close" type="button" aria-label="Close">${icon('close')}</button></div>
        <div class="lightbox-img"><img alt=""></div><div class="lightbox-thumbs"></div></div>`
      document.body.append(lb)
      lb.addEventListener('click', (e) => { if (e.target === lb) lb.close() })
      $('.close', lb).addEventListener('click', () => lb.close())
      $('.prev', lb).addEventListener('click', () => lb.show(lb.i - 1))
      $('.next', lb).addEventListener('click', () => lb.show(lb.i + 1))
      lb.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') lb.show(lb.i - 1); if (e.key === 'ArrowRight') lb.show(lb.i + 1) })
      lb.show = (i) => {
        if (i < 0 || i >= lb.shots.length) return
        lb.i = i
        const img = $('.lightbox-img img', lb)
        img.src = `assets/shots/${lb.shots[i]}.webp`
        img.alt = `${lb.title}: screenshot ${i + 1} of ${lb.shots.length}`
        $('.prev', lb).disabled = i === 0
        $('.next', lb).disabled = i === lb.shots.length - 1
        $$('.lightbox-thumbs button', lb).forEach((b, j) => b.setAttribute('aria-current', String(j === i)))
      }
    }
    lb.title = title
    lb.shots = shots
    $('.plate-no', lb).textContent = no || ''
    $('.lightbox-bar b', lb).textContent = title
    const thumbs = $('.lightbox-thumbs', lb)
    thumbs.hidden = shots.length < 2
    thumbs.innerHTML = shots.map((s, j) => `<button type="button" aria-label="Screenshot ${j + 1}"><img src="assets/shots/${s}.webp" alt="" loading="lazy"></button>`).join('')
    $$('button', thumbs).forEach((b, j) => b.addEventListener('click', () => lb.show(j)))
    $$('.prev, .next', lb).forEach((b) => { b.hidden = shots.length < 2 })
    lb.showModal()
    lb.show(index)
  }
  const byId = Object.fromEntries(MODULES.map((m) => [m.id, m]))
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-lightbox], [data-shot]')
    if (!t) return
    if (t.dataset.lightbox) {
      const m = byId[t.dataset.lightbox]
      if (m?.shots.length) lightbox({ title: m.title, no: `PL. ${pad(m.n)}`, shots: m.shots, index: Number(t.dataset.index || 0) })
    } else lightbox({ title: t.dataset.title || t.querySelector('img')?.alt || 'Screenshot', no: t.dataset.no || '', shots: t.dataset.shot.split(' ') })
  })

  // ------------------------------------------------------------------ the atlas (home)
  const GLYPH = { project: 'tasks', extend: 'plug' }
  const NOSHOT = { contexts: 'tasks', filetools: 'sliders', autosave: 'save', plugins: 'plug', mcp: 'bot' }
  function plate(m) {
    const href = m.link || `features.html#${m.id}`
    const f = window.PT_FOCUS?.[m.id]
    const focus = f ? ` style="--fx:${Math.min(100, (f[0] / (1 - f[2])) * 100).toFixed(1)}%;--fy:${Math.min(100, (f[1] / (1 - f[2])) * 100).toFixed(1)}%;--fs:${(1 / f[2]).toFixed(2)}"` : ''
    const media = m.shots.length
      ? `<button class="plate-shot" type="button"${focus} data-lightbox="${m.id}" aria-label="View ${m.shots.length > 1 ? `${m.shots.length} screenshots` : 'the screenshot'} of ${esc(m.title)}"><img src="assets/shots/${m.shots[0]}.webp" alt="" loading="lazy" decoding="async" width="1500" height="940">${m.shots.length > 1 ? `<span class="count">${m.shots.length} shots</span>` : ''}</button>`
      : `<div class="plate-noshot">${icon(NOSHOT[m.id] || GLYPH[m.area] || 'layers', 'icon glyph')}<span>${esc(m.open)}</span></div>`
    return `<article class="plate" id="plate-${m.id}" style="view-transition-name: plate-${m.id}">${media}
      <div class="plate-body"><div class="plate-title"><h4><a href="${href}">${esc(m.title)}</a></h4><span class="plate-no" title="Plate ${m.n}">PL. ${pad(m.n)}</span></div><p>${esc(m.summary)}</p>
      <div class="plate-foot"><span>${keysHtml(m.keys?.[0])}</span><a class="more" href="${href}" aria-label="${esc(m.title)} details">Details ${icon('arrow')}</a></div></div></article>`
  }
  function atlas() {
    const root = $('#atlas')
    if (!root) return
    const chips = $('#area-chips')
    chips.innerHTML = [`<button class="chip" type="button" data-area="all" aria-pressed="true">All<span class="c">${MODULES.length}</span></button>`, ...AREAS.map((a) => `<button class="chip" type="button" data-area="${a.id}" aria-pressed="false" title="${esc(a.title)}">${esc(a.chip || a.title)}<span class="c">${MODULES.filter((m) => m.area === a.id).length}</span></button>`)].join('')
    root.innerHTML = AREAS.map((a) => {
      const mods = MODULES.filter((m) => m.area === a.id)
      return `<section class="area" id="area-${a.id}" data-area="${a.id}" aria-labelledby="h-${a.id}"><div class="area-head"><h3 id="h-${a.id}">${esc(a.title)}</h3><p>${esc(a.intro)}</p></div>
        <div class="plates">${mods.map((m) => plate(m)).join('')}</div></section>`
    }).join('')
    const apply = (area) => {
      $$('.chip', chips).forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.area === area)))
      $$('.area', root).forEach((s) => { s.hidden = area !== 'all' && s.dataset.area !== area })
    }
    const pick = (area, push = true) => {
      if (push) history.replaceState(null, '', area === 'all' ? location.pathname : `#area=${area}`)
      if (document.startViewTransition && !reduced) document.startViewTransition(() => apply(area))
      else apply(area)
    }
    chips.addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) pick(c.dataset.area) })
    // every row full: per area, the plates that span two columns are chosen from the live column count, and all
    // screenshots in a row share the narrow plates' height
    const fit = () => {
      const grid = $('.area:not([hidden]) .plates', root)
      if (!grid) return
      const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length
      const colW = (grid.clientWidth - (cols - 1) * parseFloat(getComputedStyle(grid).columnGap || '20')) / cols
      root.style.setProperty('--shot-h', `${Math.round((colW * 940) / 1500)}px`)
      $$('.plates', root).forEach((g) => {
        const plates = $$('.plate', g)
        let wide = cols > 1 ? (cols - (plates.length % cols)) % cols : 0
        let room = cols
        plates.forEach((p) => {
          const span = wide > 0 && room >= 2 && cols > 1
          p.classList.toggle('wide', span)
          if (span) wide--
          room -= span ? 2 : 1
          if (room <= 0) room = cols
        })
      })
    }
    fit()
    if ('ResizeObserver' in window) new ResizeObserver(() => fit()).observe(root)
    const fromHash = /^#area=([\w-]+)$/.exec(location.hash)?.[1]
    if (fromHash && AREAS.some((a) => a.id === fromHash)) apply(fromHash)
  }

  // ------------------------------------------------------------------ the catalogue (features page)
  function catalogue() {
    const root = $('#catalogue')
    if (!root) return
    root.innerHTML = AREAS.map((a) => {
      const mods = MODULES.filter((m) => m.area === a.id)
      return `<h2 class="area-title" id="area-${a.id}">${esc(a.title)}</h2><p class="area-intro">${esc(a.intro)}</p>` + mods.map((m) => `
        <section class="module" id="${m.id}" aria-labelledby="t-${m.id}">
          <div class="module-head"><h3 id="t-${m.id}">${esc(m.title)}</h3><span class="plate-no">PL. ${pad(m.n)}</span></div>
          <p class="sum">${esc(m.summary)}</p>
          <ul>${m.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
          <p class="how"><b>Open it:</b> ${esc(m.open)}${m.keys?.length ? ` &nbsp;${m.keys.map(keysHtml).join('')}` : ''}${m.link ? ` &nbsp;<a href="${m.link}">Full reference →</a>` : ''}</p>
          ${m.shots.length ? `<div class="gallery${m.shots.length === 1 ? ' one' : ''}">${m.shots.map((s, i) => `<button type="button" data-lightbox="${m.id}" data-index="${i}" aria-label="${esc(m.title)} screenshot ${i + 1}"><img src="assets/shots/${s}.webp" alt="${esc(m.title)} in PyTechie" loading="lazy" decoding="async" width="1500" height="940"></button>`).join('')}</div>` : ''}
        </section>`).join('')
    }).join('')
    const nav = $('#catalogue-nav')
    if (nav) nav.innerHTML = '<h2>Areas</h2>' + AREAS.map((a) => `<a href="#area-${a.id}" data-spy="area-${a.id}"><span class="n">${MODULES.filter((m) => m.area === a.id).length}</span>${esc(a.title)}</a>`).join('')
    if (location.hash) requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView())
  }

  // ------------------------------------------------------------------ product page: the download desk and the module index
  function downloadDesk() {
    const desk = $('[data-desk]')
    if (!desk) return
    const os = readerOS()
    $$('.os-island', desk).forEach((el) => el.classList.toggle('on', el.dataset.dlOs === os))
    // served over HTTP, each installer is checked: size and date when it is there, "Coming soon" when it is not uploaded
    // yet. From file:// nothing is requested and every link stays as written.
    if (!/^https?:$/.test(location.protocol)) return
    const size = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`)
    const day = (s) => { const d = new Date(s || ''); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) }
    $$('a[data-dl]', desk).forEach(async (a) => {
      const meta = $('[data-meta]', a) || a.nextElementSibling
      try {
        const r = await fetch(a.getAttribute('href'), { method: 'HEAD', cache: 'no-store' })
        if (r.status === 404 && a.closest('.alt')) { a.closest('.alt').hidden = true; return } // a second format not uploaded
        const island = a.closest('.os-island')
        if (r.status === 404 && island.classList.contains('on')) {
          // the visitor's own installer is not up yet: their island offers building it rather than a dead button
          a.href = `build.html#${island.dataset.dlOs}`
          a.removeAttribute('download')
          $('span', a).textContent = 'Build it from source'
          $('code', a).textContent = 'build.html'
          $('p', island).append(' The installer is coming soon.')
          return
        }
        if (r.status === 404) {
          a.removeAttribute('href'); a.removeAttribute('download'); a.setAttribute('aria-disabled', 'true'); a.classList.add('missing')
          $('span', a).textContent = 'Coming soon'
          return
        }
        if (!r.ok) return
        const n = Number(r.headers.get('content-length')), d = day(r.headers.get('last-modified'))
        meta.textContent = [n > 0 ? size(n) : '', d].filter(Boolean).join(' · ')
      } catch { /* offline or blocked: the link stays as written */ }
    })
  }
  function everything() {
    const root = $('#everything-rows')
    if (!root) return
    root.innerHTML = AREAS.map((a) => {
      const mods = MODULES.filter((m) => m.area === a.id)
      return `<div class="index-row"><h3>${esc(a.title)}<span class="c">${mods.length}</span></h3><p>${mods.map((m) => `<a href="features.html#${m.id}">${esc(m.title)}</a>`).join(', ')}</p></div>`
    }).join('')
  }

  // ------------------------------------------------------------------ reference tables
  function shortcuts() {
    const body = $('#shortcut-rows')
    if (!body) return
    const cats = [...new Set(REF.commands.map((c) => c.category))].sort()
    const chips = $('#shortcut-cats')
    chips.innerHTML = ['All', ...cats].map((c, i) => `<button class="chip" type="button" data-cat="${esc(c)}" aria-pressed="${i === 0}">${esc(c)}</button>`).join('')
    const input = $('#shortcut-filter'), only = $('#shortcut-only'), count = $('#shortcut-count'), osChips = $('#shortcut-os')
    let cat = 'All'
    let other = readerOS() !== 'mac'
    const keysOf = (c) => (other ? c.keysOther ?? c.keys : c.keys)
    const draw = () => {
      const q = input.value.trim().toLowerCase()
      const rows = REF.commands
        .filter((c) => (cat === 'All' || c.category === cat) && (!only.checked || keysOf(c)) && (!q || `${c.title} ${c.category} ${c.id} ${keysOf(c)}`.toLowerCase().includes(q)))
        .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title))
      body.innerHTML = rows.length ? rows.map((c) => `<tr id="cmd-${esc(c.id)}"><td>${esc(c.title)}</td><td>${keysHtml(keysOf(c), other) || '<span class="faint" title="No default shortcut: run it from Find Action">—</span>'}</td><td>${esc(c.category)}</td><td><code>${esc(c.id)}</code></td></tr>`).join('') : `<tr><td colspan="4"><div class="empty">No command matches “${esc(input.value)}”.</div></td></tr>`
      count.textContent = `${rows.length} of ${REF.commands.length} commands · ${REF.commands.filter((c) => keysOf(c)).length} have a default shortcut on ${other ? 'Windows and Linux' : 'macOS'}`
      $$('.chip', osChips).forEach((x) => x.setAttribute('aria-pressed', String((x.dataset.os !== 'mac') === other)))
      $$('[data-legend]').forEach((n) => { n.hidden = (n.dataset.legend !== 'mac') !== other })
    }
    osChips?.addEventListener('click', (e) => {
      const c = e.target.closest('.chip')
      if (!c) return
      other = c.dataset.os !== 'mac'
      store.set('os', other ? (readerOS() === 'linux' ? 'linux' : 'win') : 'mac')
      draw()
    })
    chips.addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (!c) return; cat = c.dataset.cat; $$('.chip', chips).forEach((x) => x.setAttribute('aria-pressed', String(x === c))); draw() })
    input.addEventListener('input', draw)
    only.addEventListener('change', draw)
    draw()
    const target = location.hash.startsWith('#cmd-') && document.getElementById(location.hash.slice(1))
    if (target) { target.scrollIntoView({ block: 'center' }); target.querySelectorAll('td').forEach((td) => { td.style.background = 'var(--teal-tint)' }) }
  }
  function mcpTools() {
    const root = $('#mcp-tools')
    if (root) root.innerHTML = REF.mcp.tools.map((t) => {
      const props = Object.entries(t.inputSchema?.properties || {})
      const req = new Set(t.inputSchema?.required || [])
      return `<article class="tool-card" id="tool-${esc(t.name)}"><h3>${esc(t.name)}</h3><p>${esc(t.description)}</p>${props.length ? `<div class="table-wrap"><table><thead><tr><th>Argument</th><th>Type</th><th>Description</th></tr></thead><tbody>${props.map(([k, v]) => `<tr><td><code>${esc(k)}</code> ${req.has(k) ? '<span class="pill req">required</span>' : ''}</td><td>${esc(v.type)}</td><td>${esc(v.description || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p><span class="pill">no arguments</span></p>'}</article>`
    }).join('')
    const v = $('#mcp-versions')
    if (v) v.innerHTML = REF.mcp.versions.map((x) => `<code>${esc(x)}</code>`).join(', ')
  }
  function bundledPlugins() {
    const body = $('#plugin-rows')
    if (body) body.innerHTML = REF.plugins.map((p) => `<tr><td><b>${esc(p.name)}</b><br><code>${esc(p.id)}</code></td><td>${esc(p.description)}</td><td><code>plugins/${esc(p.folder)}</code></td></tr>`).join('')
    $$('[data-plugin-count]').forEach((el) => { el.textContent = String(REF.plugins.length) })
  }
  const fillCounts = () => {
    $$('[data-count="modules"]').forEach((el) => { el.textContent = String(MODULES.length) })
    $$('[data-count="commands"]').forEach((el) => { el.textContent = String(REF.commands.length) })
    $$('[data-count="mcp"]').forEach((el) => { el.textContent = String(REF.mcp.tools.length) })
    $$('[data-count="version"]').forEach((el) => { el.textContent = REF.version || '' })
  }

  // ------------------------------------------------------------------ code blocks: copy
  function copyButtons() {
    $$('pre').forEach((pre) => {
      if (pre.parentElement.classList.contains('code')) return
      const wrap = document.createElement('div')
      wrap.className = 'code'
      pre.replaceWith(wrap)
      wrap.append(pre)
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'copy'
      b.innerHTML = `${icon('copy')}<span>Copy</span>`
      b.addEventListener('click', async () => {
        const clone = pre.cloneNode(true)
        $$('.p, .c-out', clone).forEach((n) => n.remove())
        try {
          await navigator.clipboard.writeText(clone.textContent.replace(/\n$/, ''))
          b.classList.add('ok'); b.innerHTML = `${icon('check')}<span>Copied</span>`
        } catch { b.innerHTML = `${icon('warn')}<span>Select and copy</span>` }
        setTimeout(() => { b.classList.remove('ok'); b.innerHTML = `${icon('copy')}<span>Copy</span>` }, 1600)
      })
      wrap.append(b)
    })
  }

  // ------------------------------------------------------------------ tutorial progress (this browser only)
  function progress() {
    const done = new Set(store.get('trail', []))
    const total = $$('[data-step-toggle]').length || 7
    const paint = () => {
      $$('[data-step-toggle]').forEach((b) => {
        const on = done.has(b.dataset.stepToggle)
        b.setAttribute('aria-pressed', String(on))
        $('.label', b).textContent = on ? 'Done' : 'Mark this step done'
      })
      $$('[data-step]').forEach((a) => a.classList.toggle('done', done.has(a.dataset.step)))
      const bar = $('.progress-bar i')
      if (bar) bar.style.width = `${Math.round((done.size / total) * 100)}%`
      const txt = $('.progress p')
      if (txt) txt.textContent = done.size === total ? 'Trail complete. Explore the atlas next.' : `${done.size} of ${total} steps done`
    }
    $$('[data-step-toggle]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.stepToggle
      done.has(id) ? done.delete(id) : done.add(id)
      store.set('trail', [...done])
      paint()
    }))
    paint()
  }

  // ------------------------------------------------------------------ on-page contents + scroll spy
  function contents() {
    const toc = $('.toc nav')
    const heads = $$('.prose h2[id], .prose h3[id]').filter((h) => !h.closest('.tool-card') && !h.closest('.module'))
    if (toc) toc.innerHTML = '<h2>On this page</h2>' + heads.map((h) => `<a href="#${h.id}" class="${h.tagName === 'H3' ? 'sub' : ''}" data-spy="${h.id}">${esc(h.textContent)}</a>`).join('')
    const targets = $$('[data-spy]').map((a) => document.getElementById(a.dataset.spy)).filter(Boolean)
    if (!targets.length || !('IntersectionObserver' in window)) return
    const seen = new Map()
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => seen.set(en.target.id, en.isIntersecting ? en.boundingClientRect.top : null))
      const visible = targets.filter((t) => seen.get(t.id) != null)
      const current = visible[0] || targets.filter((t) => t.getBoundingClientRect().top < 120).pop()
      if (!current) return
      $$('[data-spy]').forEach((a) => a.classList.toggle('active', a.dataset.spy === current.id))
    }, { rootMargin: '-70px 0px -65% 0px' })
    targets.forEach((t) => io.observe(t))
  }

  // ------------------------------------------------------------------ search: modules, commands, plugin API, MCP tools, pages
  const API = [
    ['registerCommand(id, title, run, keys?)', 'Adds an action to Find Action and the keymap', 'api-commands'],
    ['registerToolWindow({id, title, icon, side, render})', 'Adds a tool window', 'api-ui'],
    ['showToolWindow(id)', 'Opens one of the plugin’s tool windows', 'api-ui'],
    ['registerFileViewer({id, extensions, render})', 'Opens files with these extensions in a custom viewer', 'api-ui'],
    ['registerStatusBarItem({id, text, tooltip?, onClick?})', 'Adds a status bar item; returns update()', 'api-ui'],
    ['registerTheme(theme)', 'Adds a UI and editor theme', 'api-ui'],
    ['onDispose(fn)', 'Runs when the plugin is disabled or uninstalled', 'api-lifecycle'],
    ['workspace.root() / currentFile() / currentText() / selectedText()', 'Project and editor state', 'api-workspace'],
    ['workspace.textOf(path)', 'The text of a file open in an editor, unsaved edits included', 'api-workspace'],
    ['workspace.openFile(path, line?) / openAsText(path, line?)', 'Open files, bypassing custom viewers with openAsText', 'api-workspace'],
    ['workspace.readFile / readBase64 / writeFile / listFiles', 'File access', 'api-workspace'],
    ['workspace.insertText(text)', 'Insert at the caret of the active editor', 'api-workspace'],
    ['workspace.onDidSave(cb)', 'Called after each save with the path and content', 'api-workspace'],
    ['workspace.scratchDir()', 'The Scratches folder', 'api-workspace'],
    ['python.interpreter() / install(pkgs) / run(code, args?, input?)', 'Use the project interpreter', 'api-python'],
    ['console.run(code)', 'Execute code in the Python Console', 'api-python'],
    ['terminal.run(command)', 'Run a command in the integrated terminal', 'api-python'],
    ['exec(cmd, args, opts?)', 'Run a process to completion', 'api-process'],
    ['process.spawn(cmd, args, opts?)', 'A long-running process with output and exit callbacks', 'api-process'],
    ['http(url, init?)', 'HTTP from the main process, without CORS', 'api-process'],
    ['ai.ask(prompt)', 'Send a prompt to the AI Assistant', 'api-process'],
    ['ui.notify / ui.confirm / ui.openExternal', 'Notifications, dialogs and links', 'api-ui'],
    ['storage.get(key, fallback) / storage.set(key, value)', 'Per-plugin persisted settings', 'api-lifecycle'],
    ['lib.h / lib.marked / lib.sanitize / lib.renderDiagrams', 'DOM builder, Markdown, sanitizing and Mermaid', 'api-lib']
  ]
  const PAGES = [
    ['Tutorial: install PyTechie', 'tutorial.html#build'], ['Download PyTechie for Windows, macOS or Linux', 'index.html#download'], ['Install PyTechie: first launch', 'index.html#install'], ['Tutorial: open or create a project', 'tutorial.html#project'], ['Tutorial: write code', 'tutorial.html#write'],
    ['Build for macOS', 'build.html#mac'], ['Build for Windows: Setup installer and zip', 'build.html#win'], ['Build for Linux: AppImage, deb and tar.gz', 'build.html#linux'],
    ['Build: other processors and formats (arm64, x64, universal)', 'build.html#arch'], ['Build all systems with GitHub Actions (CI)', 'build.html#ci'],
    ['Put installers on the download page (npm run downloads)', 'build.html#publish'], ['What differs on Windows and Linux', 'build.html#differences'], ['Build troubleshooting', 'build.html#trouble'],
    ['Tutorial: run and give input', 'tutorial.html#run'], ['Tutorial: debug', 'tutorial.html#debug'], ['Tutorial: test and coverage', 'tutorial.html#test'], ['Tutorial: commit and push', 'tutorial.html#commit'],
    ['All features', 'features.html'], ['Plugin API: write a plugin', 'plugins.html#start'], ['Plugin API: manifest', 'plugins.html#manifest'], ['Plugin API: bundled plugins', 'plugins.html#bundled'],
    ['MCP server: turn it on', 'mcp.html#enable'], ['MCP server: connect Claude Code', 'mcp.html#connect'], ['MCP server: security', 'mcp.html#security'], ['MCP server: tools', 'mcp.html#tools'],
    ['Keyboard shortcuts', 'shortcuts.html'], ['Settings pages', 'settings.html#pages'], ['The .pml project file', 'settings.html#pml'], ['Per-user workspace state', 'settings.html#workspace'],
    ['Export and import settings', 'settings.html#export'], ['Where PyTechie keeps its files', 'settings.html#files'], ['Auto save', 'settings.html#saving']
  ]
  const INDEX = [
    ...MODULES.map((m) => ({ kind: 'module', label: 'Module', title: m.title, sub: m.summary, href: m.link || `features.html#${m.id}`, keys: m.keys?.[0], hay: `${m.title} ${m.summary} ${m.points.join(' ')} ${m.open}` })),
    ...REF.commands.map((c) => ({ kind: 'command', label: 'Command', title: c.title, sub: `${c.category} · ${c.id}`, href: `shortcuts.html#cmd-${c.id}`, keys: c.keys, hay: `${c.title} ${c.category} ${c.id}` })),
    ...API.map(([sig, d, anchor]) => ({ kind: 'api', label: 'Plugin API', title: sig, sub: d, href: `plugins.html#${anchor}`, hay: `${sig} ${d}` })),
    ...REF.mcp.tools.map((t) => ({ kind: 'mcp', label: 'MCP tool', title: t.name, sub: t.description, href: `mcp.html#tool-${t.name}`, hay: `${t.name.replace(/_/g, ' ')} ${t.name} ${t.description}` })),
    ...PAGES.map(([t, href]) => ({ kind: 'page', label: 'Page', title: t, sub: href.replace(/#.*/, ''), href, hay: t }))
  ].map((x) => ({ ...x, low: x.hay.toLowerCase(), tlow: x.title.toLowerCase() }))
  const TABS = [['all', 'All'], ['module', 'Modules'], ['command', 'Commands'], ['api', 'Plugin API'], ['mcp', 'MCP'], ['page', 'Pages']]
  let sd = null
  function searchDialog() {
    if (sd) return sd
    sd = document.createElement('dialog')
    sd.className = 'search'
    sd.setAttribute('aria-label', 'Search the docs')
    sd.innerHTML = `<div class="search-panel"><label class="search-field">${icon('search')}<span class="sr-only">Search</span>
      <input type="search" placeholder="Search features, commands, plugin API, MCP tools…" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="search-results"></label>
      <div class="search-tabs" role="group" aria-label="Filter results"></div><ul class="search-results" id="search-results" role="listbox"></ul>
      <div class="search-foot"><span>${keysHtml('ArrowUp')} ${keysHtml('ArrowDown')} to move</span><span>${keysHtml('Enter')} to open</span><span>${keysHtml('Escape')} to close</span></div></div>`
    document.body.append(sd)
    const input = $('input', sd), list = $('.search-results', sd), tabs = $('.search-tabs', sd)
    let tab = 'all', sel = 0, hits = []
    const mark = (s, q) => { if (!q) return esc(s); const i = s.toLowerCase().indexOf(q); return i < 0 ? esc(s) : `${esc(s.slice(0, i))}<mark>${esc(s.slice(i, i + q.length))}</mark>${esc(s.slice(i + q.length))}` }
    const run = () => {
      const q = input.value.trim().toLowerCase()
      const words = q.split(/\s+/).filter(Boolean)
      const scored = (q ? INDEX.filter((x) => words.every((w) => x.low.includes(w))) : INDEX.filter((x) => x.kind === 'module' || x.kind === 'page'))
        .map((x) => ({ x, s: !q ? 0 : (x.tlow === q ? 100 : x.tlow.startsWith(q) ? 60 : x.tlow.includes(q) ? 40 : 0) + (x.kind === 'module' ? 8 : x.kind === 'page' ? 6 : 0) }))
        .sort((a, b) => b.s - a.s)
        .map((r) => r.x)
      const counts = Object.fromEntries(TABS.map(([k]) => [k, k === 'all' ? scored.length : scored.filter((x) => x.kind === k).length]))
      tabs.innerHTML = TABS.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${k === tab}">${l} ${counts[k]}</button>`).join('')
      hits = (tab === 'all' ? scored : scored.filter((x) => x.kind === tab)).slice(0, 60)
      sel = 0
      list.innerHTML = hits.length ? hits.map((x, i) => `<li role="none"><a role="option" href="${x.href}" aria-selected="${i === 0}" id="sr-${i}"><span class="kind k-${x.kind}">${x.label}</span><span><b>${mark(x.title, q)}</b><small>${esc(x.sub)}</small></span>${x.keys ? keysHtml(x.keys) : ''}</a></li>`).join('') : `<li class="search-empty">Nothing found for “${esc(input.value)}”. Try a feature (“debug”), a command (“rename”) or a key (“F8”).</li>`
      input.setAttribute('aria-activedescendant', hits.length ? 'sr-0' : '')
    }
    const move = (d) => {
      const opts = $$('[role="option"]', list)
      if (!opts.length) return
      opts[sel]?.setAttribute('aria-selected', 'false')
      sel = (sel + d + opts.length) % opts.length
      opts[sel].setAttribute('aria-selected', 'true')
      opts[sel].scrollIntoView({ block: 'nearest' })
      input.setAttribute('aria-activedescendant', opts[sel].id)
    }
    input.addEventListener('input', run)
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); sd.close() } else if (e.key === 'ArrowDown') { e.preventDefault(); move(1) } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) } else if (e.key === 'Enter') { const a = $$('[role="option"]', list)[sel]; if (a) { e.preventDefault(); sd.close(); location.href = a.getAttribute('href') } }
    })
    tabs.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.tab; run(); input.focus() })
    list.addEventListener('mousemove', (e) => { const a = e.target.closest('[role="option"]'); if (!a) return; const opts = $$('[role="option"]', list); const i = opts.indexOf(a); if (i !== sel) { opts[sel]?.setAttribute('aria-selected', 'false'); sel = i; a.setAttribute('aria-selected', 'true') } })
    list.addEventListener('click', (e) => { if (e.target.closest('a')) sd.close() })
    sd.addEventListener('click', (e) => { if (e.target === sd) sd.close() })
    sd.open_ = () => { if (sd.open) return; sd.showModal(); input.select(); run() }
    return sd
  }
  const openSearch = () => searchDialog().open_()
  function searchKeys() {
    $$('.search-btn').forEach((b) => b.addEventListener('click', openSearch))
    let lastShift = 0, other = false
    document.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return }
      if (e.key === '/' && !typing) { e.preventDefault(); openSearch(); return }
      if (e.key !== 'Shift') other = true
    })
    document.addEventListener('keyup', (e) => {
      if (e.key !== 'Shift') return
      const now = performance.now()
      if (!other && now - lastShift < 380) { lastShift = 0; openSearch() } else lastShift = now
      other = false
    })
  }

  // ------------------------------------------------------------------ go
  hydrateIcons()
  chrome()
  atlas()
  catalogue()
  downloadDesk()
  everything()
  osTabs()
  shortcuts()
  mcpTools()
  bundledPlugins()
  fillCounts()
  hydrateKeys()
  glyphKeys()
  hydrateIcons()
  copyButtons()
  progress()
  contents()
  searchKeys()
})()
