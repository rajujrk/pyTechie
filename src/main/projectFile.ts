import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parse, stringify } from 'yaml'

/**
 * `<project>/<folder name>.pml` — the YAML project file. It holds every project setting (interpreter,
 * package index, run configurations, source/test/excluded roots, breakpoints, bookmarks, project data
 * sources); opening it in PyTechie (Finder, Open…, command line) opens its folder as the project.
 */
export const PML_EXT = '.pml'
const HEADER = '# PyTechie project file. Open it with PyTechie to open this project.\n'

export function pmlPath(root: string): string {
  const own = join(root, `${basename(root)}${PML_EXT}`)
  if (existsSync(own)) return own
  try {
    const other = readdirSync(root).find((f) => f.endsWith(PML_EXT))
    if (other) return join(root, other)
  } catch {
    /* unreadable folder: fall back to the default name */
  }
  return own
}

/** A .pml file opens its folder; anything else is returned unchanged. */
export function projectRootOf(path: string): string {
  return path.endsWith(PML_EXT) && existsSync(path) && statSync(path).isFile() ? dirname(path) : path
}

export type PmlDoc = Record<string, unknown>

/** Reads the project file; `error` is set when the file exists but is not valid YAML. */
export function readPml(root: string): { doc: PmlDoc; exists: boolean; error?: string } {
  const file = pmlPath(root)
  if (!existsSync(file)) return { doc: {}, exists: false }
  try {
    const v = parse(readFileSync(file, 'utf8')) as unknown
    return { doc: v && typeof v === 'object' && !Array.isArray(v) ? (v as PmlDoc) : {}, exists: true }
  } catch (e) {
    return { doc: {}, exists: true, error: `${basename(file)} is not valid YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` }
  }
}

/** Rewrites the project file with `doc`; a file that fails to parse is kept as `<name>.pml.bak` first. */
export function writePml(root: string, doc: PmlDoc): void {
  const file = pmlPath(root)
  if (existsSync(file) && readPml(root).error) copyFileSync(file, `${file}.bak`)
  const { pytechie: _v, name: _n, ...rest } = doc
  const text = HEADER + stringify({ pytechie: 1, name: basename(file, PML_EXT), ...rest }, { lineWidth: 0 })
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return // unchanged: keep mtime, no watcher event
  // write-then-rename so a crash mid-write never leaves a truncated project file
  writeFileSync(`${file}.tmp`, text)
  renameSync(`${file}.tmp`, file)
}

/** Read-modify-write of some top-level keys (others, e.g. data sources, are kept). */
export function updatePml(root: string, patch: PmlDoc): void {
  const { doc, error } = readPml(root)
  writePml(root, error ? patch : { ...doc, ...patch })
}
