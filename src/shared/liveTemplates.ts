/** Live templates, postfix templates and Surround With for Python (Monaco snippet syntax). */

export type TemplateContext = 'any' | 'top' | 'class' | 'function'

export interface LiveTemplate {
  abbr: string
  description: string
  /** Monaco snippet: ${1:name} placeholders, $0 final caret, \t one indent level */
  body: string
  context: TemplateContext
  enabled?: boolean
}

export const DEFAULT_LIVE_TEMPLATES: LiveTemplate[] = [
  { abbr: 'main', description: 'if __name__ == "__main__"', body: 'if __name__ == "__main__":\n\t${1:main()}$0', context: 'top' },
  { abbr: 'iter', description: 'for … in …', body: 'for ${1:item} in ${2:iterable}:\n\t${0:pass}', context: 'any' },
  { abbr: 'itere', description: 'for … in enumerate(…)', body: 'for ${1:i}, ${2:item} in enumerate(${3:iterable}):\n\t${0:pass}', context: 'any' },
  { abbr: 'compl', description: 'list comprehension', body: '[${3:x} for ${1:x} in ${2:iterable}]$0', context: 'any' },
  { abbr: 'compli', description: 'list comprehension with if', body: '[${3:x} for ${1:x} in ${2:iterable} if ${4:condition}]$0', context: 'any' },
  { abbr: 'compd', description: 'dict comprehension', body: '{${3:key}: ${4:value} for ${1:x} in ${2:iterable}}$0', context: 'any' },
  { abbr: 'comps', description: 'set comprehension', body: '{${3:x} for ${1:x} in ${2:iterable}}$0', context: 'any' },
  { abbr: 'compg', description: 'generator expression', body: '(${3:x} for ${1:x} in ${2:iterable})$0', context: 'any' },
  { abbr: 'tryexc', description: 'try / except', body: 'try:\n\t${1:pass}\nexcept ${2:Exception} as ${3:exc}:\n\t${0:raise}', context: 'any' },
  { abbr: 'wopen', description: 'with open(…) as f', body: 'with open(${1:path}, encoding="utf-8") as ${2:f}:\n\t${0:pass}', context: 'any' },
  { abbr: 'prop', description: 'read-only property', body: '@property\ndef ${1:name}(self):\n\treturn self._${1:name}$0', context: 'class' },
  { abbr: 'props', description: 'property with setter', body: '@property\ndef ${1:name}(self):\n\treturn self._${1:name}\n\n@${1:name}.setter\ndef ${1:name}(self, value):\n\tself._${1:name} = value$0', context: 'class' },
  { abbr: 'super', description: 'super().method(…)', body: 'super().${1:__init__}(${2})$0', context: 'function' },
  { abbr: 'dcls', description: '@dataclass class', body: '@dataclass\nclass ${1:Name}:\n\t${2:field}: ${3:int}$0', context: 'top' },
  { abbr: 'test', description: 'pytest test function', body: 'def test_${1:name}():\n\t${0:assert True}', context: 'top' },
  { abbr: 'logger', description: 'module logger', body: 'logger = logging.getLogger(__name__)$0', context: 'top' }
]

const indentOf = (s: string): number => s.length - s.trimStart().length

/** Where a line is: at module level, and inside which block (the nearest enclosing class or def). */
export function codeContext(line: (i: number) => string, row: number): { top: boolean; block: 'class' | 'function' | null } {
  const cur = line(row)
  let level = indentOf(cur)
  if (!cur.trim()) {
    // an empty line belongs where the code above it continues
    level = 0
    for (let i = row - 1; i >= 0; i--) {
      if (!line(i).trim()) continue
      level = indentOf(line(i)) + (/:\s*(#.*)?$/.test(line(i)) ? 1 : 0)
      break
    }
    level = Math.max(level, indentOf(cur))
  }
  const top = level === 0
  for (let i = row - 1; i >= 0 && level > 0; i--) {
    const s = line(i)
    if (!s.trim() || s.trimStart().startsWith('#')) continue
    const li = indentOf(s)
    if (li >= level) continue
    const t = s.trimStart()
    if (/^(async\s+)?def\s/.test(t)) return { top, block: 'function' }
    if (/^class\s/.test(t)) return { top, block: 'class' }
    level = li
  }
  return { top, block: null }
}

export function fits(t: LiveTemplate, ctx: { top: boolean; block: 'class' | 'function' | null }): boolean {
  if (t.context === 'top') return ctx.top
  if (t.context === 'class') return ctx.block === 'class'
  if (t.context === 'function') return ctx.block === 'function'
  return true
}

/** Escapes code so a snippet inserts it literally. */
export const escapeSnippet = (text: string): string => text.replace(/[\\$}]/g, (c) => '\\' + c)

/** Snippet text as it reads once inserted (placeholders show their defaults). */
export function snippetPreview(body: string): string {
  return body
    .replace(/\$\{\d+:([^}]*)\}/g, '$1')
    .replace(/\$\{\d+\}|\$\d+/g, '')
    .replace(/\t/g, '    ')
}

const KEYWORDS = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '))

/** Start of the expression that ends at `end` in `text`: names, attribute and call chains, subscripts, literals. */
export function expressionStart(text: string, end: number): number {
  let i = end - 1
  let depth = 0
  while (i >= 0) {
    const ch = text[i]
    if (')]}'.includes(ch)) depth++
    else if ('([{'.includes(ch)) {
      if (depth === 0) break
      depth--
    } else if (depth === 0 && (ch === '"' || ch === "'")) {
      const open = text.lastIndexOf(ch, i - 1)
      if (open < 0) break
      i = open - 1
      while (i >= 0 && /[rbfuRBFU]/.test(text[i])) i--
      continue
    } else if (depth === 0 && !/[\w.]/.test(ch)) break
    i--
  }
  return i + 1
}

function insideStringOrComment(before: string): boolean {
  let quote: string | null = null
  for (let i = 0; i < before.length; i++) {
    const ch = before[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#') return true
  }
  return quote !== null
}

/** `expr.key` right before the caret: the expression, the (partial) postfix key and where it starts. */
export function postfixAt(before: string): { start: number; expr: string; key: string; statementStart: boolean } | null {
  const m = /\.([A-Za-z]*)$/.exec(before)
  if (!m) return null
  const dot = before.length - m[0].length
  const start = expressionStart(before, dot)
  const expr = before.slice(start, dot)
  if (!expr || /^[\d.]/.test(expr) || KEYWORDS.has(expr) || insideStringOrComment(before.slice(0, start))) return null
  return { start, expr, key: m[1], statementStart: !before.slice(0, start).trim() }
}

export interface PostfixTemplate {
  key: string
  description: string
  /** only where the expression is the whole statement */
  statement: boolean
  body: (expr: string) => string
}

export const POSTFIX: PostfixTemplate[] = [
  { key: 'if', description: 'if expr:', statement: true, body: (e) => `if ${e}:\n\t\${0:pass}` },
  { key: 'ifn', description: 'if expr is None:', statement: true, body: (e) => `if ${e} is None:\n\t\${0:pass}` },
  { key: 'ifnn', description: 'if expr is not None:', statement: true, body: (e) => `if ${e} is not None:\n\t\${0:pass}` },
  { key: 'while', description: 'while expr:', statement: true, body: (e) => `while ${e}:\n\t\${0:pass}` },
  { key: 'for', description: 'for item in expr:', statement: true, body: (e) => `for \${1:item} in ${e}:\n\t\${0:pass}` },
  { key: 'enum', description: 'for i, item in enumerate(expr):', statement: true, body: (e) => `for \${1:i}, \${2:item} in enumerate(${e}):\n\t\${0:pass}` },
  { key: 'with', description: 'with expr as name:', statement: true, body: (e) => `with ${e} as \${1:name}:\n\t\${0:pass}` },
  { key: 'return', description: 'return expr', statement: true, body: (e) => `return ${e}$0` },
  { key: 'assert', description: 'assert expr', statement: true, body: (e) => `assert ${e}$0` },
  { key: 'var', description: 'name = expr', statement: true, body: (e) => `\${1:name} = ${e}$0` },
  { key: 'not', description: 'not expr', statement: false, body: (e) => `not ${e}$0` },
  { key: 'par', description: '(expr)', statement: false, body: (e) => `(${e})$0` },
  { key: 'print', description: 'print(expr)', statement: false, body: (e) => `print(${e})$0` },
  { key: 'len', description: 'len(expr)', statement: false, body: (e) => `len(${e})$0` },
  { key: 'str', description: 'str(expr)', statement: false, body: (e) => `str(${e})$0` },
  { key: 'list', description: 'list(expr)', statement: false, body: (e) => `list(${e})$0` }
]

export type SurroundKind = 'if' | 'ifelse' | 'while' | 'for' | 'tryexcept' | 'tryfinally' | 'with'

export const SURROUNDERS: Array<[SurroundKind, string]> = [
  ['if', 'if'],
  ['ifelse', 'if / else'],
  ['while', 'while'],
  ['for', 'for'],
  ['tryexcept', 'try / except'],
  ['tryfinally', 'try / finally'],
  ['with', 'with']
]

/** A snippet that wraps whole lines in a block. Indentation is absolute: insert it without adjusting. */
export function surroundSnippet(kind: SurroundKind, lines: string[], unit: string): string {
  const code = lines.filter((l) => l.trim())
  const b = (code[0] ?? '').slice(0, code.length ? Math.min(...code.map(indentOf)) : 0)
  const body = lines.map((l) => (l.trim() ? b + unit + escapeSnippet(l.slice(b.length)) : ''))
  const head: Record<SurroundKind, string> = {
    if: 'if ${1:condition}:',
    ifelse: 'if ${1:condition}:',
    while: 'while ${1:condition}:',
    for: 'for ${1:item} in ${2:iterable}:',
    tryexcept: 'try:',
    tryfinally: 'try:',
    with: 'with ${1:expr} as ${2:target}:'
  }
  const tail: Partial<Record<SurroundKind, string[]>> = {
    ifelse: [`${b}else:`, `${b}${unit}\${0:pass}`],
    tryexcept: [`${b}except \${1:Exception} as \${2:exc}:`, `${b}${unit}\${0:raise}`],
    tryfinally: [`${b}finally:`, `${b}${unit}\${0:pass}`]
  }
  return [`${b}${head[kind]}`, ...body, ...(tail[kind] ?? [])].join('\n') + (tail[kind] ? '' : '$0')
}
