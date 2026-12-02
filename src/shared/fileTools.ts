/** Copyright headers and File Watcher commands (project settings in the .pml). */

/** The header comment for Python files from a copyright text: $year and $project filled in, each line a # comment. */
export function copyrightComment(text: string, vars: { year: number; project: string }): string {
  const filled = text.trim().replace(/\$\{?year\}?/g, String(vars.year)).replace(/\$\{?project\}?/g, vars.project)
  return filled.split('\n').map((l) => (l.trim() ? `# ${l.trimEnd()}` : '#')).join('\n') + '\n'
}

const COPYRIGHT = /copyright|\(c\)|©/i

/** The source with the header at its top: after a shebang / encoding line, replacing an earlier copyright comment. */
export function withCopyright(source: string, header: string): string {
  const lines = source.split('\n')
  let i = 0
  while (i < lines.length && i < 2 && (/^#!/.test(lines[i]) || /^#.*coding[:=]/.test(lines[i]))) i++
  const keep = lines.slice(0, i)
  let j = i
  while (j < lines.length && lines[j].startsWith('#')) j++
  const block = lines.slice(i, j).join('\n')
  let rest = COPYRIGHT.test(block) ? lines.slice(j) : lines.slice(i)
  while (rest.length && !rest[0].trim()) rest = rest.slice(1)
  const top = keep.length ? keep.join('\n') + '\n' : ''
  return top + header + (rest.length ? '\n' + rest.join('\n') : '')
}

const quote = (v: string): string => `'${v.replace(/'/g, `'\\''`)}'`
// cmd.exe: double quotes (a quote inside doubled) and Windows separators
const quoteWin = (v: string): string => `"${v.replace(/\//g, '\\').replace(/"/g, '""')}"`

/** A File Watcher command with $FilePath$, $FileDir$, $FileName$, $FileNameWithoutExtension$, $FileRelativePath$ and
 *  $ProjectRoot$ replaced by shell-quoted values. */
export function watcherCommand(command: string, file: string, root: string, win = false): string {
  const name = file.slice(file.lastIndexOf('/') + 1)
  const values: Record<string, string> = {
    FilePath: file,
    FileDir: file.slice(0, file.lastIndexOf('/')) || '/',
    FileName: name,
    FileNameWithoutExtension: name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name,
    FileRelativePath: file.startsWith(root + '/') ? file.slice(root.length + 1) : file,
    ProjectRoot: root
  }
  return command.replace(/\$(\w+)\$/g, (m, k: string) => (k in values ? (win ? quoteWin : quote)(values[k]) : m))
}
