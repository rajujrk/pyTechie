/** Editor-side completion helpers: Complete Current Statement, cyclic word expansion, f-string format
 *  specs and requirement-file lines. Pure functions, so they are easy to test. */

const BLOCK = /^(async\s+def|async\s+for|async\s+with|def|class|if|elif|else|for|while|with|try|except|finally|match|case)\b/
const NO_HEAD = /^(else|try|finally)$/

/** Splits a Python line into code and a trailing comment, and reports what is left open in the code. */
function scan(line: string): { code: string; comment: string; quote: string | null; open: string[] } {
  const open: string[] = []
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\') i++
      else if (line.startsWith(quote, i)) {
        i += quote.length - 1
        quote = null
      }
    } else if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      quote = line.slice(i, i + 3)
      i += 2
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#') return { code: line.slice(0, i), comment: line.slice(i), quote, open }
    else if ('([{'.includes(ch)) open.push(ch)
    else if (')]}'.includes(ch) && open.length) open.pop()
  }
  return { code: line, comment: '', quote, open }
}

const CLOSE: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

/** Complete Current Statement: closes what is open on the line, adds the block colon (and `()` after a
 *  bare `def name`), and gives the indentation of the line that follows. */
export function completeStatement(line: string, unit: string): { line: string; nextIndent: string } {
  const indent = line.slice(0, line.length - line.trimStart().length)
  const s = scan(line)
  let code = s.code.trimEnd()
  if (s.quote && s.quote.length === 1) code += s.quote
  code += s.open.reverse().map((o) => CLOSE[o]).join('')
  const head = code.trim()
  if (BLOCK.test(head) || NO_HEAD.test(head)) {
    if (/^(async\s+)?def\s+\w+$/.test(head)) code += '()'
    if (!code.trimEnd().endsWith(':')) code += ':'
  }
  const comment = s.comment ? `  ${s.comment.trim()}` : ''
  return { line: code + comment, nextIndent: indent + (code.trimEnd().endsWith(':') ? unit : '') }
}

/** Words that complete `prefix`, nearest to `offset` first (backwards, then forwards), then from `others`. */
export function expansions(text: string, offset: number, prefix: string, others: string[] = []): string[] {
  const out: string[] = []
  const seen = new Set<string>([prefix])
  const words = (t: string): Array<{ w: string; at: number }> => [...t.matchAll(/[A-Za-z_]\w*/g)].map((m) => ({ w: m[0], at: m.index ?? 0 }))
  const take = (w: string): void => {
    if (w.length > prefix.length && w.startsWith(prefix) && !seen.has(w)) {
      seen.add(w)
      out.push(w)
    }
  }
  const here = words(text)
  here.filter((x) => x.at < offset - prefix.length).reverse().forEach((x) => take(x.w))
  here.filter((x) => x.at > offset).forEach((x) => take(x.w))
  for (const t of others) words(t).forEach((x) => take(x.w))
  return out
}

/** True when the caret is in the format spec of an f-string field, like f"{price:<caret>". */
export function inFormatSpec(before: string): boolean {
  const m = /(?:^|[^\w])[rRbB]?[fF][rRbB]?("""|'''|"|')/.exec(before)
  if (!m) return false
  const body = before.slice(m.index + m[0].length)
  let depth = 0
  let spec = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '{') {
      if (depth === 0 && body[i + 1] === '{') {
        i++
        continue
      }
      depth++
      spec = false
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
      spec = false
    } else if (ch === ':' && depth === 1 && body[i + 1] !== '=') spec = true
    else if (ch === m[1][0] && depth === 0) return false
  }
  return depth === 1 && spec
}

export const FORMAT_SPECS: Array<[string, string]> = [
  ['.2f', 'fixed point, 2 decimals'],
  [',.2f', 'thousands separator, 2 decimals'],
  [',', 'thousands separator'],
  ['_', 'underscore separator'],
  ['.1%', 'percentage'],
  ['>10', 'right-aligned in 10'],
  ['<10', 'left-aligned in 10'],
  ['^10', 'centred in 10'],
  ['08.3f', 'zero-padded, 3 decimals'],
  ['e', 'scientific notation'],
  ['x', 'hexadecimal'],
  ['b', 'binary'],
  ['%Y-%m-%d', 'date'],
  ['%H:%M:%S', 'time']
]

/** What a requirements-file line wants completed: a package name, or a version of a package. */
export function requirementAt(before: string): { kind: 'name'; prefix: string } | { kind: 'version'; name: string; prefix: string } | null {
  if (/^\s*(#|-)/.test(before)) return null
  const v = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(?:==|>=|<=|~=|!=|>|<)\s*([\w.]*)$/.exec(before)
  if (v) return { kind: 'version', name: v[1], prefix: v[2] }
  const n = /^\s*([A-Za-z0-9._-]*)$/.exec(before)
  return n ? { kind: 'name', prefix: n[1] } : null
}
