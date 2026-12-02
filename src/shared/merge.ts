/** A conflict left in a working file by git merge / rebase / cherry-pick / stash apply. */
export interface ConflictBlock {
  /** 1-based lines of the `<<<<<<<` and `>>>>>>>` markers */
  startLine: number
  endLine: number
  ours: string
  /** the common ancestor (diff3 / zdiff3 conflict style), when present */
  base: string | null
  theirs: string
  oursLabel: string
  theirsLabel: string
}

export type ConflictChoice = 'ours' | 'theirs' | 'both' | 'base'

/** Conflict blocks in marker order; an unterminated block is ignored. */
export function parseConflicts(text: string): ConflictBlock[] {
  const lines = text.split('\n')
  const out: ConflictBlock[] = []
  let i = 0
  while (i < lines.length) {
    if (!lines[i].startsWith('<<<<<<<')) {
      i++
      continue
    }
    const start = i
    const ours: string[] = []
    const base: string[] = []
    const theirs: string[] = []
    let part: 'ours' | 'base' | 'theirs' = 'ours'
    let hasBase = false
    let end = -1
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]
      if (l.startsWith('|||||||') && part === 'ours') {
        part = 'base'
        hasBase = true
      } else if (l.startsWith('=======') && part !== 'theirs') part = 'theirs'
      else if (l.startsWith('>>>>>>>') && part === 'theirs') {
        end = j
        break
      } else if (l.startsWith('<<<<<<<')) break // a new block started before this one ended
      else (part === 'ours' ? ours : part === 'base' ? base : theirs).push(l)
    }
    if (end < 0) {
      i = start + 1
      continue
    }
    out.push({
      startLine: start + 1,
      endLine: end + 1,
      ours: ours.join('\n'),
      base: hasBase ? base.join('\n') : null,
      theirs: theirs.join('\n'),
      oursLabel: lines[start].slice(7).trim(),
      theirsLabel: lines[end].slice(7).trim()
    })
    i = end + 1
  }
  return out
}

/** The text with conflict `index` replaced by the chosen side(s); an empty side removes the lines. */
export function resolveConflict(text: string, index: number, choice: ConflictChoice): string {
  const block = parseConflicts(text)[index]
  if (!block) return text
  const parts = { ours: [block.ours], theirs: [block.theirs], both: [block.ours, block.theirs], base: [block.base ?? ''] }[choice].filter((p) => p !== '')
  const lines = text.split('\n')
  lines.splice(block.startLine - 1, block.endLine - block.startLine + 1, ...parts.flatMap((p) => p.split('\n')))
  return lines.join('\n')
}

/** Resolves every conflict the same way. */
export function resolveAll(text: string, choice: ConflictChoice): string {
  let t = text
  for (let n = parseConflicts(t).length; n > 0; n--) t = resolveConflict(t, 0, choice)
  return t
}

/** The single replacement that turns `before` into `after`: offsets into `before` plus the new text.
 *  Applying only the changed middle keeps the caret, folds and markers of an open editor in place. */
export function minimalEdit(before: string, after: string): { start: number; end: number; text: string } {
  let start = 0
  const max = Math.min(before.length, after.length)
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++
  let tail = 0
  while (tail < max - start && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++
  // never split a surrogate pair
  if (start > 0 && /[\uD800-\uDBFF]/.test(before[start - 1])) start--
  if (tail > 0 && /[\uDC00-\uDFFF]/.test(before[before.length - tail])) tail--
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) }
}
