/** Spelling: the words of a file that are checked. Python: comments, prose in strings and docstrings, and names
 *  where they are defined (split at snake_case / camelCase); Markdown and text: the prose, without code and URLs. */

export interface SpellWord {
  word: string
  line: number // 1-based
  column: number // 1-based, of the word itself
  kind: 'comment' | 'string' | 'identifier' | 'text'
}

/** Programming words a general dictionary does not know. */
export const CODE_WORDS = new Set(
  `api apis args async attr attrs auth backend bool boolean booleans builtin builtins bytecode cfg changelog charset cli
  codec config configs coroutine coroutines csv cwd dataclass dataclasses dataframe dataframes datetime dedupe deps
  deserialize dict dicts dir dirs docstring docstrings dotenv dtype dtypes enum enums env envs eof fixme frontend func
  funcs getter getters gzip hostname html http https iterable iterables iterator iterators init json jsonl jwt kwarg
  kwargs lambda len linter localhost lookup lookups metadata middleware mixin mixins mutex namespace namespaces noqa
  num nums numpy oauth param params pathlib pid pids plugin plugins postgres pre preprocess prepend pydantic pytest
  queryset readme regex regexes repo repos runtime runtimes schema serializer setter setters sqlite src stderr stdin
  stdlib stdout str subclass subclasses submodule subprocess superclass symlink sync tmp todo toml tuple tuples
  typename unicode url urls utf uuid venv venvs walkthrough webhook websocket whitespace xml yaml yml`.split(/\s+/)
)

const URL = /\b(?:https?|ftp|file):\/\/\S+|\b[\w.+-]+@[\w-]+\.[\w.]+\b/g
const WORD = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g

function take(word: string, line: number, column: number, kind: SpellWord['kind'], out: SpellWord[]): void {
  if (word.length < 3) return
  if (/^[A-Z]+$/.test(word) && word.length <= 6) return // an acronym
  if (CODE_WORDS.has(word.toLowerCase())) return
  out.push({ word, line, column, kind })
}

/** The words of a piece of prose at (line, column); URLs, e-mail addresses and code-like tokens left out. */
function proseWords(text: string, line: number, column: number, kind: SpellWord['kind'], out: SpellWord[]): void {
  const masked = text.replace(URL, (m) => ' '.repeat(m.length))
  for (const m of masked.matchAll(/[A-Za-z0-9_]+(?:'[A-Za-z]+)?/g)) {
    // a token with digits or underscores, or a camelCase one, is code mentioned in prose: not a word
    if (/[\d_]/.test(m[0]) || /[a-z][A-Z]/.test(m[0])) continue
    take(m[0].replace(/'[A-Za-z]+$/, ''), line, column + (m.index ?? 0), kind, out)
  }
}

/** A name split into its words: snake_case, camelCase, PascalCase, HTTPServer → HTTP + Server. */
export function splitIdentifier(name: string): Array<{ part: string; offset: number }> {
  return [...name.matchAll(WORD)].map((m) => ({ part: m[0], offset: m.index ?? 0 }))
}

const SKIP_NAMES = new Set(['self', 'cls', 'args', 'kwargs', 'True', 'False', 'None', '_'])
const DEFINITIONS: RegExp[] = [/\bdef\s+([A-Za-z_]\w*)/g, /\bclass\s+([A-Za-z_]\w*)/g, /\bas\s+([A-Za-z_]\w*)/g, /\bfor\s+([A-Za-z_][\w\s,]*?)\s+in\b/g, /^\s*([A-Za-z_][\w\s,]*?)\s*(?::[^=]*)?=(?!=)/g]

/** Names defined on a line of code (its strings and comments blanked out). */
function definedNames(code: string, line: number, out: SpellWord[]): void {
  const seen = new Set<number>()
  const add = (name: string, at: number): void => {
    if (seen.has(at) || SKIP_NAMES.has(name)) return
    seen.add(at)
    for (const p of splitIdentifier(name)) take(p.part, line, at + p.offset + 1, 'identifier', out)
  }
  for (const re of DEFINITIONS)
    for (const m of code.matchAll(re)) {
      const start = (m.index ?? 0) + m[0].indexOf(m[1])
      for (const n of m[1].matchAll(/[A-Za-z_]\w*/g)) add(n[0], start + (n.index ?? 0))
    }
  const def = /\bdef\s+\w+\s*\(([^)]*)/.exec(code) // the parameters of a def
  if (def) {
    const start = def.index + def[0].indexOf('(') + 1
    for (const p of def[1].matchAll(/(?:^|,)\s*\**([A-Za-z_]\w*)/g)) add(p[1], start + (p.index ?? 0) + p[0].indexOf(p[1]))
  }
}

/** Python: comments, docstrings and strings with spaces in them (a one-word string is a key, a path, a format), and
 *  names where they are defined. f-string {placeholders} and bytes are not prose. */
function pythonWords(source: string): SpellWord[] {
  const out: SpellWord[] = []
  let triple: { quote: string; bytes: boolean } | null = null
  source.split('\n').forEach((text, i) => {
    let code = ''
    let j = 0
    while (j < text.length) {
      if (triple) {
        const end = text.indexOf(triple.quote, j)
        const body = end < 0 ? text.slice(j) : text.slice(j, end)
        if (!triple.bytes) proseWords(body, i + 1, j + 1, 'string', out)
        code += ' '.repeat(body.length + (end < 0 ? 0 : 3))
        j = end < 0 ? text.length : end + 3
        if (end >= 0) triple = null
        continue
      }
      if (text[j] === '#') {
        proseWords(text.slice(j + 1), i + 1, j + 2, 'comment', out)
        break
      }
      const lit = /^([rRbBfFuU]{0,2})('''|"""|'|")/.exec(text.slice(j))
      if (lit && (!lit[1] || j === 0 || !/\w/.test(text[j - 1]))) {
        const prefix = lit[1].toLowerCase()
        const bytes = prefix.includes('b')
        code += ' '.repeat(lit[0].length)
        j += lit[0].length
        if (lit[2].length === 3) {
          triple = { quote: lit[2], bytes }
          continue
        }
        let k = j
        while (k < text.length && text[k] !== lit[2]) k += text[k] === '\\' ? 2 : 1
        let body = text.slice(j, k)
        if (prefix.includes('f')) body = body.replace(/\{[^}]*\}/g, (m) => ' '.repeat(m.length))
        if (!bytes && /\s/.test(body.trim())) proseWords(body, i + 1, j + 1, 'string', out)
        code += ' '.repeat(k - j + 1)
        j = k + 1
        continue
      }
      code += text[j]
      j++
    }
    definedNames(code, i + 1, out)
  })
  return out
}

/** Markdown and text: the prose, without fenced or indented code, `code spans`, link targets and tags. */
function textWords(source: string, markdown: boolean): SpellWord[] {
  const out: SpellWord[] = []
  let fenced = false
  source.split('\n').forEach((text, i) => {
    if (markdown && /^\s*(```|~~~)/.test(text)) {
      fenced = !fenced
      return
    }
    if (markdown && (fenced || /^( {4}|\t)/.test(text))) return
    const prose = markdown ? text.replace(/`[^`]*`|\]\([^)]*\)|<[^>]+>/g, (m) => ' '.repeat(m.length)) : text
    proseWords(prose, i + 1, 1, 'text', out)
  })
  return out
}

/** The words to check in a file of the given Monaco language, in document order. */
export function spellWords(source: string, language: string): SpellWord[] {
  const found = language === 'python' ? pythonWords(source) : language === 'markdown' ? textWords(source, true) : language === 'plaintext' ? textWords(source, false) : []
  return found.sort((a, b) => a.line - b.line || a.column - b.column)
}
