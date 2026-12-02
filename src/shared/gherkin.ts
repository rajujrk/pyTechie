/** Gherkin feature files: their steps, and which Python step definition (python/pytechie_bdd.py) matches each. */

export interface StepDef {
  keyword: 'given' | 'when' | 'then' | 'step'
  text: string
  pattern: string // a Python regular expression for the whole step text
  kind: string
  framework: 'behave' | 'pytest-bdd'
  path: string
  line: number
  function: string
}

export interface FeatureStep {
  line: number // 1-based
  column: number // 1-based, where the step text starts
  keyword: string // as written: Given, And, *, …
  type: 'given' | 'when' | 'then'
  text: string
  /** the text with a Scenario Outline's <placeholders> filled from each Examples row (or just the text) */
  variants: string[]
}

const STEP = /^(\s*)(Given|When|Then|And|But|\*)(\s+)(.*?)\s*$/
const BLOCK = /^\s*(Feature|Rule|Background|Scenario Outline|Scenario Template|Scenario|Example|Examples|Scenarios)\s*:/

/** The steps of a feature file, And / But / * taking the type of the step before them. */
export function featureSteps(source: string): FeatureStep[] {
  const out: FeatureStep[] = []
  let type: FeatureStep['type'] = 'given'
  let docString: string | null = null
  let outline: FeatureStep[] | null = null // the steps of the current Scenario Outline
  let header: string[] | null = null
  let examples = false
  const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
  for (const [i, text] of source.split('\n').entries()) {
    const t = text.trim()
    if (docString) {
      if (t.startsWith(docString)) docString = null
      continue
    }
    if (t.startsWith('"""') || t.startsWith('```')) {
      docString = t.slice(0, 3)
      continue
    }
    const block = BLOCK.exec(text)
    if (block) {
      examples = block[1] === 'Examples' || block[1] === 'Scenarios'
      header = null
      if (!examples) {
        type = 'given'
        outline = block[1] === 'Scenario Outline' || block[1] === 'Scenario Template' ? [] : null
      }
      continue
    }
    if (examples && t.startsWith('|') && outline) {
      if (!header) header = cells(t)
      else {
        const row = cells(t)
        for (const s of outline) {
          const filled = s.text.replace(/<([^>]+)>/g, (m, name: string) => row[header!.indexOf(name)] ?? m)
          if (s.variants.length === 1 && s.variants[0] === s.text) s.variants = [filled]
          else s.variants.push(filled)
        }
      }
      continue
    }
    const m = STEP.exec(text)
    if (!m || !m[4]) continue
    const kw = m[2]
    if (kw === 'Given' || kw === 'When' || kw === 'Then') type = kw.toLowerCase() as FeatureStep['type']
    const step: FeatureStep = { line: i + 1, column: m[1].length + kw.length + m[3].length + 1, keyword: kw, type, text: m[4], variants: [m[4]] }
    out.push(step)
    outline?.push(step)
  }
  return out
}

/** A Python step pattern as a JavaScript regular expression for the whole text, or null when it cannot be one. */
export function stepRegex(pattern: string): RegExp | null {
  let flags = ''
  let p = pattern
  if (p.startsWith('(?i)')) {
    flags = 'i'
    p = p.slice(4)
  }
  p = p.replace(/\(\?P<(\w+)>/g, '(?<$1>').replace(/\(\?P=(\w+)\)/g, '\\k<$1>').replace(/\\Z$/, '')
  try {
    return new RegExp(`^(?:${p.replace(/^\^/, '').replace(/\$$/, '')})$`, flags)
  } catch {
    return null
  }
}

const compiled = new Map<string, RegExp | null>()

/** The definition a step uses: the same keyword (or a generic @step), matching every variant of its text. */
export function findDefinition(step: FeatureStep, defs: StepDef[]): StepDef | null {
  for (const d of defs) {
    if (d.keyword !== step.type && d.keyword !== 'step') continue
    if (!compiled.has(d.pattern)) compiled.set(d.pattern, stepRegex(d.pattern))
    const re = compiled.get(d.pattern)
    if (re && step.variants.every((v) => re.test(v))) return d
  }
  return null
}
