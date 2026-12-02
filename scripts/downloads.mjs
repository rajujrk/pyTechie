// Puts the latest installers where the product page (web/index.html) links to them, under fixed names so the links
// never change: web/windows/PyTechie-Setup.exe, web/mac/PyTechie.dmg, web/linux/PyTechie.AppImage, web/linux/PyTechie.deb.
// Each copy replaces what was there, and other installers of that type in the folder are removed: only the latest
// version is offered.
//   npm run downloads                  from dist/ (what this machine built)
//   npm run downloads -- <folder>...   from other folders, e.g. the unzipped GitHub Actions artifacts
// Then upload web/ (or its windows/, mac/ and linux/ folders) to the site. Copying a file there by hand under the same
// name works just as well.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const TARGETS = [
  { dir: 'windows', name: 'PyTechie-Setup.exe', match: /^PyTechie-Setup-.*\.exe$/i, ext: /\.exe$/i, prefer: /x64/ },
  { dir: 'mac', name: 'PyTechie.dmg', match: /\.dmg$/i, ext: /\.dmg$/i, prefer: /arm64/ },
  { dir: 'linux', name: 'PyTechie.AppImage', match: /\.AppImage$/, ext: /\.AppImage$/, prefer: /x86_64|x64|amd64/ },
  { dir: 'linux', name: 'PyTechie.deb', match: /\.deb$/i, ext: /\.deb$/i, prefer: /x86_64|x64|amd64/ }
]

const version = (file) => (/(\d+)\.(\d+)\.(\d+)/.exec(basename(file)) || [0, 0, 0, 0]).slice(1).map(Number)
const newer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0 }

/** The installer to publish for a target: the architecture the page offers, then the highest version, then the newest file. */
export function pickLatest(files, target) {
  const mine = files.filter((f) => target.match.test(basename(f.path)))
  const pool = mine.some((f) => target.prefer.test(basename(f.path))) ? mine.filter((f) => target.prefer.test(basename(f.path))) : mine
  return pool.sort((a, b) => newer(version(b.path), version(a.path)) || b.mtime - a.mtime)[0]
}

/** Installers in a folder and one level of subfolders (an unzipped artifact per system); the unpacked apps are skipped. */
function installers(dir, depth = 0) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return depth < 1 && !/-unpacked$|^mac(-|$)/.test(e.name) ? installers(p, depth + 1) : []
    return TARGETS.some((t) => t.match.test(e.name)) ? [{ path: p, mtime: statSync(p).mtimeMs }] : []
  })
}

function main() {
  const sources = process.argv.length > 2 ? process.argv.slice(2) : ['dist']
  const found = sources.flatMap((s) => installers(s))
  let copied = 0
  for (const t of TARGETS) {
    const pick = pickLatest(found, t)
    if (!pick) { console.log(`  -  web/${t.dir}/${t.name}: no installer in ${sources.join(', ')} (left as it is)`); continue }
    const dir = join('web', t.dir)
    mkdirSync(dir, { recursive: true })
    for (const old of readdirSync(dir)) if (t.ext.test(old)) rmSync(join(dir, old), { force: true })
    copyFileSync(pick.path, join(dir, t.name))
    copied++
    console.log(`  ✓  web/${t.dir}/${t.name}  ←  ${pick.path}  (${Math.round(statSync(pick.path).size / 1e6)} MB)`)
  }
  if (!copied) {
    console.error(`No installers found in ${sources.join(', ')}. Build them first (npm run dist) or pass the folders that hold them.`)
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
