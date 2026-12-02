/** EditorConfig (https://editorconfig.org): .editorconfig files, their globs, and the properties of a file. */

export interface EditorConfigFile {
  root: boolean
  sections: Array<{ glob: string; props: Record<string, string> }>
}

/** An .editorconfig file: `root = true` at the top, then [glob] sections of `key = value` (keys lower case). */
export function parseEditorConfig(text: string): EditorConfigFile {
  const out: EditorConfigFile = { root: false, sections: [] }
  let section: EditorConfigFile['sections'][number] | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const head = /^\[(.*)\]$/.exec(line)
    if (head) {
      section = { glob: head[1], props: {} }
      out.sections.push(section)
      continue
    }
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim().toLowerCase()
    const value = line.slice(eq + 1).trim().replace(/\s+[#;].*$/, '')
    if (!section) {
      if (key === 'root') out.root = value.toLowerCase() === 'true'
    } else section.props[key] = /^(true|false|unset|lf|crlf|cr|tab|space|utf-8|utf-8-bom|latin1|utf-16be|utf-16le)$/i.test(value) ? value.toLowerCase() : value
  }
  return out
}

const esc = (s: string): string => s.replace(/[.+^$()|\\/]/g, '\\$&')

/** An EditorConfig glob as a regular expression for a path relative to the .editorconfig's folder. A glob without
 *  a slash matches the file name at any depth. */
export function globToRegExp(glob: string): RegExp {
  let g = glob
  if (!g.includes('/')) g = `**/${g}`
  else if (g.startsWith('/')) g = g.slice(1)
  let re = ''
  let i = 0
  let braces = 0
  while (i < g.length) {
    const c = g[i]
    if (c === '\\' && i + 1 < g.length) {
      re += esc(g[i + 1])
      i += 2
      continue
    }
    if (c === '*') {
      if (g[i + 1] === '*') {
        // **/ matches any folders (none too); ** elsewhere any characters
        if (g[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 3
        } else {
          re += '.*'
          i += 2
        }
      } else {
        re += '[^/]*'
        i++
      }
      continue
    }
    if (c === '?') re += '[^/]'
    else if (c === '[') {
      const end = g.indexOf(']', i + 1)
      if (end < 0) re += '\\['
      else {
        const body = g.slice(i + 1, end)
        re += `[${body.startsWith('!') ? '^' + body.slice(1) : body}]`
        i = end
      }
    } else if (c === '{') {
      const end = g.indexOf('}', i)
      const range = end > 0 ? /^(-?\d+)\.\.(-?\d+)$/.exec(g.slice(i + 1, end)) : null
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])].sort((x, y) => x - y)
        re += b - a <= 1000 ? `(?:${Array.from({ length: b - a + 1 }, (_, k) => a + k).join('|')})` : '-?\\d+'
        i = end
      } else if (end > 0 && g.slice(i + 1, end).includes(',')) {
        re += '(?:'
        braces++
      } else re += '\\{'
    } else if (c === ',' && braces > 0) re += '|'
    else if (c === '}' && braces > 0) {
      re += ')'
      braces--
    } else re += esc(c)
    i++
  }
  return new RegExp(`^${re}$`)
}

/** The properties for a file: .editorconfig files from the nearest folder upward (stopping at one with root =
 *  true), applied from the top down so nearer files and later sections win. */
export function resolveEditorConfig(files: Array<{ dir: string; text: string }>, path: string): Record<string, string> {
  const chain: Array<{ dir: string; config: EditorConfigFile }> = []
  for (const f of files) {
    const config = parseEditorConfig(f.text)
    chain.push({ dir: f.dir, config })
    if (config.root) break
  }
  const props: Record<string, string> = {}
  for (const { dir, config } of chain.reverse()) {
    const base = dir.replace(/\/$/, '')
    if (!path.startsWith(base + '/')) continue
    const rel = path.slice(base.length + 1)
    for (const s of config.sections) if (globToRegExp(s.glob).test(rel)) Object.assign(props, s.props)
  }
  for (const [k, v] of Object.entries(props)) if (v === 'unset') delete props[k]
  // indent_size = tab means the tab width; tab_width defaults to indent_size
  if (props.indent_size === 'tab' && props.tab_width) props.indent_size = props.tab_width
  if (props.indent_size && !props.tab_width && props.indent_size !== 'tab') props.tab_width = props.indent_size
  return props
}

/** The text as saved under the properties: trailing whitespace trimmed, the final newline added or removed. */
export function editorConfigSave(text: string, props: Record<string, string>): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let out = text
  if (props.trim_trailing_whitespace === 'true') out = out.split(eol).map((l) => l.replace(/[ \t]+$/, '')).join(eol)
  if (props.insert_final_newline === 'true' && out && !out.endsWith(eol)) out += eol
  if (props.insert_final_newline === 'false') out = out.replace(/(\r?\n)+$/, '')
  return out
}
