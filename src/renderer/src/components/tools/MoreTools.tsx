import { Bug, CircleDot, Container as Container2, Folder, FolderUp, Pencil, Plus, Star, Trash2, Upload, Download as DownloadIcon, Eye, ShieldCheck, Database as DbIcon, FileDiff, FileText, HardDrive, History, Layers, Network as Network2, Play, RefreshCw, RotateCcw, RotateCw, Square, Terminal, Undo2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { DockerContainer } from '../../../../shared/parse'
import type { DeployServer } from '../../../../shared/types'
import { basename, invoke, relPath, uid } from '../../api'
import { applyFileText, openFile, openVirtualTab, reloadFromDisk } from '../../services/editor'
import { allKernels } from '../../services/kernel'
import { disconnect as dbDisconnect, useDb } from '../../services/db'
import * as runSvc from '../../services/run'
import { errorText, getState, notify, setState, showTool, updateProjectCfg, useStore } from '../../store'
import { Empty, PanelHead, showMenu, Twisty } from '../common'

const ago = (t: number): string => {
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

// ================================================================================ Local History
export function LocalHistoryView(): JSX.Element {
  const file = useStore((s) => s.tabs.find((t) => t.id === s.activeTab && t.kind === 'code')?.path)
  const root = useStore((s) => s.project?.root ?? '')
  const dirty = useStore((s) => (file ? s.dirty[file] : false))
  const [versions, setVersions] = useState<Array<{ id: string; time: number }>>([])
  const [dir, setDir] = useState<string | null>(null)
  const [dirItems, setDirItems] = useState<Array<{ path: string; id: string; time: number }>>([])
  useEffect(() => {
    const h = (e: Event): void => setDir((e as CustomEvent<string>).detail)
    window.addEventListener('pytechie:historyDir', h)
    return () => window.removeEventListener('pytechie:historyDir', h)
  }, [])
  useEffect(() => {
    if (dir) void invoke<Array<{ path: string; id: string; time: number }>>('history:listDir', dir).then(setDirItems)
  }, [dir])
  useEffect(() => {
    if (!file) return setVersions([])
    void invoke<Array<{ id: string; time: number }>>('history:list', file).then(setVersions)
  }, [file, dirty])
  const diff = async (id: string, time: number): Promise<void> => {
    const original = await invoke<string>('history:read', file!, id)
    openVirtualTab('diff', `${basename(file!)} (${ago(time)})`, { path: file!, original, label: `Local History ${new Date(time).toLocaleString()} ↔ current` }, `history:${file}:${id}`)
  }
  const revert = async (id: string): Promise<void> => {
    try {
      // applied as an undoable edit to the open buffer (⌘Z restores the current text)
      await applyFileText(file!, await invoke<string>('history:read', file!, id))
      notify('success', `Reverted ${basename(file!)}`, 'Press ⌘Z to undo, ⌘S to save.')
    } catch (e) {
      notify('error', 'Revert failed', errorText(e))
    }
  }
  if (dir)
    return (
      <>
        <PanelHead>
          <span className="faint ellipsis" style={{ fontSize: 12 }}>{relPath(root, dir) || basename(dir)}/</span>
          <button className="btn small" onClick={() => setDir(null)}>Current File</button>
        </PanelHead>
        <div className="panel-body">
          {!dirItems.length && <Empty title="No snapshots under this folder yet" />}
          {dirItems.map((v) => (
            <div key={v.path + v.id} className="list-row" title={v.path} onDoubleClick={() => void invoke<string>('history:read', v.path, v.id).then((original) => openVirtualTab('diff', `${basename(v.path)} (${ago(v.time)})`, { path: v.path, original, label: `Local History ${new Date(v.time).toLocaleString()} ↔ current` }, `history:${v.path}:${v.id}`))}>
              <History size={13} className="faint" />
              <span className="grow ellipsis">{relPath(root, v.path)}</span>
              <span className="faint" style={{ fontSize: 11.5 }}>{ago(v.time)}</span>
            </div>
          ))}
        </div>
      </>
    )
  if (!file) return (<><PanelHead /><Empty icon={<History size={22} />} title="Open a file to see its local history" /></>)
  return (
    <>
      <PanelHead>
        <span className="faint ellipsis" style={{ fontSize: 12 }}>{relPath(root, file)}</span>
      </PanelHead>
      <div className="panel-body">
        {versions.length === 0 && <Empty title="No snapshots yet">Snapshots are taken when a file is opened and every time it is saved.</Empty>}
        {versions.map((v, i) => (
          <div key={v.id} className="list-row" onDoubleClick={() => void diff(v.id, v.time)}>
            <History size={13} className="faint" />
            <span className="grow">{ago(v.time)}{i === 0 ? ' (latest)' : ''}</span>
            <span className="faint" style={{ fontSize: 11.5 }}>{new Date(v.time).toLocaleTimeString()}</span>
            <button className="icon-btn sm" title="Show diff with current text" onClick={() => void diff(v.id, v.time)}><FileDiff size={13} /></button>
            <button className="icon-btn sm" title="Revert to this version" onClick={() => void revert(v.id)}><Undo2 size={13} /></button>
          </div>
        ))}
      </div>
    </>
  )
}

// ===================================================================================== Services
type Container = DockerContainer
type Volume = { name: string; driver: string; anonymous: boolean; project?: string }
type Network = { id: string; name: string; driver: string; scope: string }
const BUILTIN_NETWORKS = new Set(['bridge', 'host', 'none'])
type Image = { id: string; repository: string; tag: string; size: string; created: string }
type DockerStatus = { cli: boolean; server?: string; error?: string }
const DONE = { start: 'Started', stop: 'Stopped', restart: 'Restarted', pause: 'Paused', unpause: 'Resumed', rm: 'Removed' } as const
/** single-quote a path for the shell */
const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
async function confirmDelete(title: string, message?: string): Promise<boolean> {
  const { askForm } = await import('../dialogs/Ask')
  return (await askForm({ title, message, okLabel: 'Delete' })) !== null
}

function useCollapsed(key: string): [Set<string>, (id: string) => void] {
  const [c, setC] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) || '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const toggle = (id: string): void =>
    setC((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      localStorage.setItem(key, JSON.stringify([...n]))
      return n
    })
  return [c, toggle]
}

export function ServicesView(): JSX.Element {
  const runs = useStore((s) => s.runs)
  const debug = useStore((s) => s.debug)
  const sources = useDb((s) => s.sources)
  const conn = useDb((s) => s.conn)
  const [, force] = useState(0)
  const [collapsed, toggle] = useCollapsed('pytechie.services.collapsed')
  const [byType, setByType] = useState(() => localStorage.getItem('pytechie.services.byType') === '1')
  const [dockerSt, setDockerSt] = useState<DockerStatus | null>(null)
  const [containers, setContainers] = useState<Container[]>([])
  const [images, setImages] = useState<Image[]>([])
  const [logs, setLogs] = useState<{ id: string; name: string; text: string; kind: 'Log' | 'Inspect' } | null>(null)
  const [extra, setExtra] = useState<{ volumes: boolean; networks: boolean }>({ volumes: false, networks: false })
  const [volumes, setVolumes] = useState<Volume[]>([])
  const [networks, setNetworks] = useState<Network[]>([])
  useEffect(() => {
    // kernels report status changes through their own listeners
    const offs = allKernels().map((k) => k.subscribe(() => force((n) => n + 1)))
    const t = setInterval(() => force((n) => n + 1), 2000) // durations and newly created kernels
    return () => {
      offs.forEach((o) => o())
      clearInterval(t)
    }
  }, [])
  const loadDocker = async (): Promise<void> => {
    const st: DockerStatus = await invoke<DockerStatus>('docker:status').catch((e) => ({ cli: true, error: errorText(e) }))
    setDockerSt(st)
    if (!st.server) return (setContainers([]), setImages([]))
    const [c, i] = await Promise.all([invoke<Container[]>('docker:containers').catch(() => []), invoke<Image[]>('docker:images').catch(() => [])])
    setContainers(c)
    setImages(i)
    // volumes and networks are listed only while their group is expanded
    if (extraRef.current.volumes) setVolumes(await invoke<Volume[]>('docker:volumes').catch(() => []))
    if (extraRef.current.networks) setNetworks(await invoke<Network[]>('docker:networks').catch(() => []))
  }
  const extraRef = useRef(extra)
  extraRef.current = extra
  useEffect(() => {
    if (extra.volumes || extra.networks) void loadDocker()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extra.volumes, extra.networks])
  useEffect(() => {
    if (collapsed.has('docker')) return
    void loadDocker()
    const t = setInterval(() => void loadDocker(), 10000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed.has('docker')])
  const dockerDo = async (c: Container, action: keyof typeof DONE): Promise<void> => {
    if (action === 'rm' && !(await confirmDelete(`Delete container ${c.name}?`, 'Its writable layer and anonymous volumes are lost.'))) return
    try {
      await invoke('docker:action', c.id, action)
      notify('success', `${DONE[action]} ${c.name}`)
    } catch (e) {
      notify('error', `docker ${action} ${c.name} failed`, errorText(e))
    }
    void loadDocker()
  }
  const showLogs = async (c: Pick<Container, 'id' | 'name'>): Promise<void> => {
    try {
      setLogs({ id: c.id, name: c.name, kind: 'Log', text: (await invoke<string>('docker:logs', c.id, 500)) || '(no output)' })
    } catch (e) {
      notify('error', `Logs of ${c.name}`, errorText(e))
    }
  }
  const inspect = async (c: Container): Promise<void> => {
    try {
      setLogs({ id: c.id, name: c.name, kind: 'Inspect', text: await invoke<string>('docker:inspect', c.id) })
    } catch (e) {
      notify('error', `Inspect ${c.name}`, errorText(e))
    }
  }
  const composeDo = async (project: string, action: 'start' | 'stop' | 'restart'): Promise<void> => {
    try {
      await invoke('docker:compose', project, action, containers.filter((c) => c.project === project).map((c) => c.id))
      notify('success', `${DONE[action]} compose project ${project}`)
    } catch (e) {
      notify('error', `docker compose ${action} ${project} failed`, errorText(e))
    }
    void loadDocker()
  }
  const removeOther = async (kind: 'Volume' | 'Network', ref: string, label: string): Promise<void> => {
    if (!(await confirmDelete(`Delete ${kind.toLowerCase()} ${label}?`, kind === 'Volume' ? 'The data stored in it is lost.' : undefined))) return
    await invoke(`docker:remove${kind}`, ref).catch((err) => notify('error', `Could not delete ${kind.toLowerCase()} ${label}`, errorText(err)))
    void loadDocker()
  }

  const removeImage = async (i: Image): Promise<void> => {
    const ref = i.repository === '<none>' ? i.id : `${i.repository}:${i.tag}`
    if (!(await confirmDelete(`Delete image ${ref}?`))) return
    await invoke('docker:removeImage', ref).catch((err) => notify('error', 'docker rmi failed', errorText(err)))
    void loadDocker()
  }
  const root = useStore((s) => s.project?.root ?? '')
  const buildImage = (): void => {
    const name = (root.split('/').pop() || 'app').toLowerCase().replace(/[^a-z0-9_.-]/g, '-')
    window.dispatchEvent(new CustomEvent('pytechie:terminalRun', { detail: `docker build -t ${name}:latest ${shq(root)}` }))
  }

  const kernels = allKernels()
  const dur = (ms?: number): string => (ms === undefined ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
  const dot = (color: string): JSX.Element => <CircleDot size={11} style={{ color, flexShrink: 0 }} />
  const section = (id: string, title: string, count: number, extra?: JSX.Element): JSX.Element => (
    <div className="section-title services-group" onClick={() => toggle(id)}>
      <Twisty open={!collapsed.has(id)} />
      <span className="grow">{title}</span>
      {extra}
      <span className="badge">{count}</span>
    </div>
  )
  const runRow = (r: (typeof runs)[number], indent = 12): JSX.Element => (
    <div key={r.id} className="list-row" style={{ paddingLeft: indent }} onClick={() => (setState({ activeRun: r.id }), showTool(r.debug ? 'debug' : 'run'))}>
      {dot(r.status === 'running' ? 'var(--ok)' : r.code === 0 ? 'var(--text-faint)' : 'var(--danger)')}
      {r.debug ? <Bug size={13} className="faint" /> : <Play size={13} className="faint" />}
      <span className="grow ellipsis">{r.name}</span>
      <span className="faint" style={{ fontSize: 11.5 }}>
        {r.status === 'running' ? (r.debug && debug.sessionId === r.id ? debug.status : 'running') : [`exit ${r.code ?? '?'}`, dur(r.duration)].filter(Boolean).join(' · ')}
      </span>
      <button className="icon-btn sm" title="Rerun" onClick={(e) => (e.stopPropagation(), void runSvc.rerun(r.id))}><RotateCw size={13} /></button>
      <button className="icon-btn sm" title="Stop" disabled={r.status !== 'running'} onClick={(e) => (e.stopPropagation(), void runSvc.stop(r.id))}><Square size={11} /></button>
    </div>
  )
  const TYPE_LABEL: Record<string, string> = { script: 'Python', module: 'Python Module', pytest: 'pytest', shell: 'Shell Script' }
  const runGroups = new Map<string, typeof runs>()
  for (const r of [...runs].reverse()) {
    const k = byType ? TYPE_LABEL[r.config.type] ?? r.config.type : r.status === 'running' ? 'Running' : 'Finished'
    runGroups.set(k, [...(runGroups.get(k) ?? []), r])
  }
  const live = sources.filter((s) => conn[s.id]?.status === 'connected' || conn[s.id]?.status === 'connecting')
  const composeGroups = new Map<string, Container[]>()
  for (const c of containers) composeGroups.set(c.project ?? '', [...(composeGroups.get(c.project ?? '') ?? []), c])
  const containerRow = (c: Container, indent: number): JSX.Element => {
    const running = c.state === 'running'
    return (
      <div
        key={c.id}
        className="list-row docker-container"
        style={{ paddingLeft: indent }}
        title={`${c.image}\n${c.status}${c.ports ? `\n${c.ports}` : ''}`}
        onDoubleClick={() => void showLogs(c)}
        onContextMenu={(e) =>
          showMenu(e, [
            running ? { label: 'Stop', run: () => void dockerDo(c, 'stop') } : { label: 'Start', run: () => void dockerDo(c, 'start') },
            { label: 'Restart', run: () => void dockerDo(c, 'restart') },
            c.state === 'paused' ? { label: 'Unpause', run: () => void dockerDo(c, 'unpause') } : { label: 'Pause', disabled: !running, run: () => void dockerDo(c, 'pause') },
            { label: 'Show Log', run: () => void showLogs(c) },
            { label: 'Inspect', run: () => void inspect(c) },
            { label: 'Open Terminal in Container', disabled: !running, run: () => void window.dispatchEvent(new CustomEvent('pytechie:terminalRun', { detail: `docker exec -it ${c.name} sh -c 'command -v bash >/dev/null && exec bash || exec sh'` })) },
            ...c.hostPorts.map((port) => ({ label: `Open http://localhost:${port}`, disabled: !running, run: () => void invoke('shell:openExternal', `http://localhost:${port}`) })),
            { label: 'Copy Container ID', run: () => void navigator.clipboard.writeText(c.id) },
            'sep',
            { label: 'Delete Container…', disabled: running, run: () => void dockerDo(c, 'rm') }
          ])
        }
      >
        {dot(running ? 'var(--ok)' : c.state === 'paused' ? 'var(--warn)' : 'var(--text-faint)')}
        <Container2 size={13} className="faint" />
        <span className="ellipsis" style={{ maxWidth: 160 }}>{c.name}</span>
        <span className="faint ellipsis grow" style={{ fontSize: 11.5 }}>{c.image}</span>
        {c.health && <span className={`badge ${c.health === 'healthy' ? 'ok' : c.health === 'unhealthy' ? 'danger' : 'warn'}`} title="Healthcheck">{c.health}</span>}
        {c.hostPorts.length > 0 && <span className="faint mono" style={{ fontSize: 11 }} title={c.ports}>:{c.hostPorts.join(', :')}</span>}
        <span className="faint" style={{ fontSize: 11.5 }}>{c.status.replace(/\s*\(.*\)$/, '')}</span>
        {running ? (
          <button className="icon-btn sm" title="Stop container" onClick={() => void dockerDo(c, 'stop')}><Square size={11} /></button>
        ) : (
          <button className="icon-btn sm" title="Start container" onClick={() => void dockerDo(c, 'start')}><Play size={12} /></button>
        )}
        <button className="icon-btn sm" title="Show log" onClick={() => void showLogs(c)}><FileText size={12} /></button>
      </div>
    )
  }
  return (
    <>
      <PanelHead>
        <button className={`icon-btn sm${byType ? ' active' : ''}`} title="Group runs by configuration type" onClick={() => { localStorage.setItem('pytechie.services.byType', byType ? '0' : '1'); setByType(!byType) }}><Layers size={13} /></button>
        <button className="icon-btn sm" title="Refresh Docker" onClick={() => void loadDocker()}><RefreshCw size={12} /></button>
        {dockerSt?.server && <button className="btn small" title="docker build -t <project>:latest <project root>" onClick={buildImage}>Build project image</button>}
      </PanelHead>
      <div className="panel-body" style={{ flex: logs ? '0 0 55%' : 1 }}>
        {section('runs', 'Run / Debug', runs.length)}
        {!collapsed.has('runs') && (
          <>
            {runs.length === 0 && <div className="faint" style={{ padding: '2px 30px', fontSize: 12 }}>Nothing has been run in this window.</div>}
            {[...runGroups.entries()].map(([g, list]) => (
              <div key={g}>
                <div className="list-row faint services-sub" style={{ paddingLeft: 28 }}>{g} <span className="badge">{list.length}</span></div>
                {list.map((r) => runRow(r, 40))}
              </div>
            ))}
          </>
        )}
        {section('kernels', 'Python Kernels', kernels.length)}
        {!collapsed.has('kernels') &&
          kernels.map((k) => (
            <div key={k.id} className="list-row" style={{ paddingLeft: 28 }}>
              {dot(k.status === 'busy' ? 'var(--warn)' : k.status === 'idle' ? 'var(--ok)' : 'var(--text-faint)')}
              <Terminal size={13} className="faint" />
              <span className="grow ellipsis">{k.label}</span>
              <span className="faint" style={{ fontSize: 11.5 }}>{k.status}{k.pythonVersion ? ` · Python ${k.pythonVersion}` : ''}</span>
              <button className="icon-btn sm" title="Interrupt" disabled={k.status !== 'busy'} onClick={() => void k.interrupt()}><Square size={11} /></button>
              <button className="icon-btn sm" title="Restart" disabled={k.status === 'stopped'} onClick={() => void k.restart().catch((e) => notify('error', 'Restart failed', errorText(e)))}><RotateCcw size={13} /></button>
              <button className="icon-btn sm" title="Stop" disabled={k.status === 'stopped'} onClick={() => void k.stop()}><Square size={11} fill="currentColor" /></button>
            </div>
          ))}
        {section('db', 'Database Connections', live.length)}
        {!collapsed.has('db') && (
          <>
            {!live.length && <div className="faint" style={{ padding: '2px 30px', fontSize: 12 }}>No open connections.</div>}
            {live.map((s) => (
              <div key={s.id} className="list-row" style={{ paddingLeft: 28 }} onClick={() => showTool('database')}>
                {dot(conn[s.id]?.status === 'connected' ? 'var(--ok)' : 'var(--warn)')}
                <DbIcon size={13} className="faint" />
                <span className="grow ellipsis">{s.name}</span>
                <span className="faint ellipsis" style={{ fontSize: 11.5, maxWidth: 140 }}>{conn[s.id]?.version ?? conn[s.id]?.status}</span>
                <button className="icon-btn sm" title="Disconnect" onClick={(e) => (e.stopPropagation(), void dbDisconnect(s.id))}><Square size={11} /></button>
              </div>
            ))}
          </>
        )}
        {section('docker', 'Docker', containers.length, dockerSt?.server ? <span className="faint" style={{ fontSize: 11, marginRight: 6 }}>Engine {dockerSt.server}</span> : undefined)}
        {!collapsed.has('docker') && (
          <>
            {dockerSt && !dockerSt.cli && <div className="faint docker-msg" style={{ padding: '2px 30px', fontSize: 12 }}>Docker CLI not found. Install Docker Desktop, OrbStack or Colima.</div>}
            {dockerSt?.error && <div className="faint docker-msg" style={{ padding: '2px 30px', fontSize: 12 }} title={dockerSt.error}>Docker engine is not running. Start Docker Desktop, OrbStack or Colima, then refresh.</div>}
            {dockerSt?.server && (
              <>
                <div className="list-row faint services-sub" style={{ paddingLeft: 28 }}>Containers <span className="badge">{containers.length}</span></div>
                {[...composeGroups.entries()].map(([proj, list]) =>
                  proj ? (
                    <div key={proj}>
                      <div
                        className="list-row services-sub compose-project"
                        style={{ paddingLeft: 40 }}
                        onContextMenu={(e) =>
                          showMenu(e, [
                            { label: `Start ${proj}`, run: () => void composeDo(proj, 'start') },
                            { label: `Stop ${proj}`, run: () => void composeDo(proj, 'stop') },
                            { label: `Restart ${proj}`, run: () => void composeDo(proj, 'restart') }
                          ])
                        }
                      >
                        <Layers size={12} className="faint" /> <span className="grow">{proj} <span className="faint">(compose)</span></span>
                        <span className="faint" style={{ fontSize: 11 }}>{list.filter((c) => c.state === 'running').length}/{list.length} running</span>
                        <button className="icon-btn sm" title={`Start compose project ${proj}`} onClick={() => void composeDo(proj, 'start')}><Play size={11} /></button>
                        <button className="icon-btn sm" title={`Stop compose project ${proj}`} onClick={() => void composeDo(proj, 'stop')}><Square size={10} /></button>
                      </div>
                      {list.map((c) => containerRow(c, 54))}
                    </div>
                  ) : (
                    list.map((c) => containerRow(c, 40))
                  )
                )}
                <div className="list-row faint services-sub" style={{ paddingLeft: 28 }}>Images <span className="badge">{images.length}</span></div>
                {images.map((i) => (
                  <div
                    key={i.id + i.tag}
                    className="list-row docker-image"
                    style={{ paddingLeft: 40 }}
                    onContextMenu={(e) =>
                      showMenu(e, [
                        { label: 'Run in Terminal', disabled: i.repository === '<none>', run: () => void window.dispatchEvent(new CustomEvent('pytechie:terminalRun', { detail: `docker run --rm -it ${i.repository}:${i.tag}` })) },
                        { label: 'Copy Image ID', run: () => void navigator.clipboard.writeText(i.id) },
                        'sep',
                        { label: 'Delete Image…', run: () => void removeImage(i) }
                      ])
                    }
                  >
                    <Layers size={12} className="faint" />
                    <span className="grow ellipsis">{i.repository}:{i.tag}</span>
                    <span className="faint" style={{ fontSize: 11.5 }}>{i.size}</span>
                  </div>
                ))}
                <div className="list-row faint services-sub docker-toggle" style={{ paddingLeft: 24 }} onClick={() => setExtra((x) => ({ ...x, volumes: !x.volumes }))}>
                  <Twisty open={extra.volumes} /> Volumes {extra.volumes && <span className="badge">{volumes.length}</span>}
                </div>
                {extra.volumes &&
                  volumes.map((v) => (
                    <div key={v.name} className="list-row docker-volume" style={{ paddingLeft: 40 }} title={v.name} onContextMenu={(e) => showMenu(e, [{ label: 'Copy Name', run: () => void navigator.clipboard.writeText(v.name) }, 'sep', { label: 'Delete Volume…', run: () => void removeOther('Volume', v.name, v.anonymous ? `${v.name.slice(0, 12)}…` : v.name) }])}>
                      <HardDrive size={12} className="faint" />
                      <span className="grow ellipsis">{v.anonymous ? <span className="faint">anonymous {v.name.slice(0, 12)}</span> : v.name}</span>
                      {v.project && <span className="faint" style={{ fontSize: 11 }}>{v.project}</span>}
                      <span className="faint" style={{ fontSize: 11 }}>{v.driver}</span>
                    </div>
                  ))}
                <div className="list-row faint services-sub docker-toggle" style={{ paddingLeft: 24 }} onClick={() => setExtra((x) => ({ ...x, networks: !x.networks }))}>
                  <Twisty open={extra.networks} /> Networks {extra.networks && <span className="badge">{networks.length}</span>}
                </div>
                {extra.networks &&
                  networks.map((n) => (
                    <div key={n.id} className="list-row docker-network" style={{ paddingLeft: 40 }} onContextMenu={(e) => showMenu(e, [{ label: 'Copy Network ID', run: () => void navigator.clipboard.writeText(n.id) }, 'sep', { label: 'Delete Network…', disabled: BUILTIN_NETWORKS.has(n.name), run: () => void removeOther('Network', n.id, n.name) }])}>
                      <Network2 size={12} className="faint" />
                      <span className="grow ellipsis">{n.name}</span>
                      <span className="faint" style={{ fontSize: 11 }}>{n.driver} · {n.scope}</span>
                    </div>
                  ))}
              </>
            )}
          </>
        )}
      </div>
      {logs && (
        <div className="col" style={{ borderTop: '1px solid var(--border)', minHeight: 0, flex: 1 }}>
          <div className="row" style={{ padding: '3px 10px', fontSize: 12 }}>
            <FileText size={12} className="faint" />
            <span className="grow">{logs.kind}: {logs.name}</span>
            {logs.kind === 'Log' && <button className="icon-btn sm" title="Refresh log" onClick={() => void showLogs(logs)}><RefreshCw size={12} /></button>}
            <button className="icon-btn sm" title="Close log" onClick={() => setLogs(null)}><X size={12} /></button>
          </div>
          <pre className="output docker-log" style={{ margin: 0, overflow: 'auto', flex: 1 }}>{logs.text}</pre>
        </div>
      )}
    </>
  )
}

// ===================================================================================== Coverage
const lineRanges = (lines: number[]): string => {
  const out: Array<[number, number]> = []
  for (const n of lines) {
    const last = out[out.length - 1]
    if (last && n === last[1] + 1) last[1] = n
    else out.push([n, n])
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ')
}
const covColor = (pct: number): string => (pct >= 80 ? 'var(--ok)' : pct >= 50 ? 'var(--warn)' : 'var(--danger)')

export function CoverageView(): JSX.Element {
  const cov = useStore((s) => s.coverage)
  const show = useStore((s) => s.showCoverage)
  const root = useStore((s) => s.project?.root ?? '')
  const files = cov ? Object.entries(cov.files).sort((a, b) => a[1].percent - b[1].percent || a[0].localeCompare(b[0])) : []
  return (
    <>
      <PanelHead>
        {cov && <span className={`badge ${cov.total >= 80 ? 'ok' : cov.total >= 50 ? 'warn' : 'danger'}`}>{Math.round(cov.total)}% total</span>}
        <button className="btn small primary" title="Run the selected configuration with coverage" onClick={() => void runSvc.run(undefined, false, 0, { coverage: true })}><ShieldCheck size={12} /> Run with Coverage</button>
        <button className={`icon-btn sm${show ? ' active' : ''}`} title="Show coverage in the editor" disabled={!cov} onClick={() => setState({ showCoverage: !show })}><Eye size={13} /></button>
        <button className="icon-btn sm" title="Clear coverage data" disabled={!cov} onClick={() => setState({ coverage: null })}><X size={13} /></button>
      </PanelHead>
      <div className="panel-body">
        {!cov ? (
          <Empty icon={<ShieldCheck size={22} />} title="No coverage data">
            <span className="faint">Run a configuration, a test file or the current file with coverage (coverage.py). Covered and missed lines are marked in the editor.</span>
          </Empty>
        ) : (
          <>
            <div className="faint" style={{ padding: '4px 12px', fontSize: 11.5 }}>{cov.name} · {new Date(cov.time).toLocaleTimeString()} · {files.length} files</div>
            {files.map(([p, f]) => (
              <div key={p} className="coverage-file" onClick={() => void openFile(p, { line: f.missing[0] ?? 1 })} title={p}>
                <div className="row">
                  <span className="grow ellipsis">{relPath(root, p)}</span>
                  <b style={{ color: covColor(f.percent) }}>{Math.round(f.percent)}%</b>
                </div>
                <div className="coverage-bar"><div style={{ width: `${f.percent}%`, background: covColor(f.percent) }} /></div>
                <div className="faint ellipsis" style={{ fontSize: 11.5 }}>{f.covered}/{f.statements} lines{f.missing.length ? ` · missed: ${lineRanges(f.missing)}` : ''}</div>
              </div>
            ))}
          </>
        )}
      </div>
    </>
  )
}

// ================================================================================= Remote Host
const servers = (): DeployServer[] => getState().cfg.deployment?.servers ?? []
export const defaultServer = (): DeployServer | undefined => {
  const d = getState().cfg.deployment
  return d?.servers.find((s) => s.id === d.defaultServer) ?? d?.servers[0]
}

/** Add or edit an SFTP server: the connection is tested before it is saved. */
export async function editServer(existing?: DeployServer): Promise<DeployServer | null> {
  const { askForm } = await import('../dialogs/Ask')
  const r = await askForm({
    title: existing ? `Edit ${existing.name}` : 'Add SFTP Server',
    message: 'The project folder maps to the remote folder: uploads and downloads keep their relative paths.',
    fields: [
      { key: 'name', label: 'Name', value: existing?.name ?? '', placeholder: 'staging' },
      { key: 'host', label: 'Host', value: existing?.host ?? '' },
      { key: 'port', label: 'Port', value: String(existing?.port ?? 22) },
      { key: 'user', label: 'User', value: existing?.user ?? '' },
      { key: 'auth', label: 'Authentication', type: 'select', value: existing?.auth ?? 'password', options: [{ value: 'password', label: 'Password' }, { value: 'key', label: 'Key file' }, { value: 'agent', label: 'ssh-agent' }] },
      { key: 'password', label: existing ? 'Password (empty keeps the saved one)' : 'Password (kept in the Keychain store)', type: 'password', value: '' },
      { key: 'keyPath', label: 'Key file (for key authentication)', value: existing?.keyPath ?? '~/.ssh/id_ed25519' },
      { key: 'root', label: 'Remote folder of this project', value: existing?.root ?? '', placeholder: '/var/www/app' }
    ],
    okLabel: 'Test and Save'
  })
  if (!r) return null
  const str = (k: string): string => String(r[k] ?? '').trim()
  const s: DeployServer = { id: existing?.id ?? uid(), name: str('name') || str('host'), host: str('host'), port: Number(str('port')) || 22, user: str('user'), auth: str('auth') as DeployServer['auth'], keyPath: str('keyPath') || undefined, root: str('root').replace(/\/+$/, '') || '/' }
  if (!s.host || !s.user) return (notify('warning', 'Enter the host and the user'), null)
  try {
    // trust on first use: the user confirms the host key before the password goes anywhere
    const key = await invoke<string>('remote:hostKey', s)
    const sameHost = existing && existing.host === s.host && existing.port === s.port
    if (sameHost && existing?.hostKey && existing.hostKey !== key) {
      if (!(await askForm({ title: `The host key of ${s.host} has CHANGED`, message: `Trusted: ${existing.hostKey}\nNow:     ${key}\n\nThe server may have been reinstalled — or someone may be intercepting the connection. Trust the new key only if you know why it changed.`, okLabel: 'Trust New Key' }))) return null
    } else if (!(sameHost && existing?.hostKey === key)) {
      if (!(await askForm({ title: `Trust ${s.host}?`, message: `The server presents this host key:\n${key}\n\nCompare it with the server's real key (ssh-keygen -lf /etc/ssh/ssh_host_*_key.pub on the server) before trusting it.`, okLabel: 'Trust and Connect' }))) return null
    }
    s.hostKey = key
    const real = await invoke<string>('remote:test', s, str('password'))
    notify('success', `Connected to ${s.name}`, `${s.user}@${s.host}:${real}`)
  } catch (e) {
    notify('error', `Could not connect to ${s.name}`, errorText(e))
    return null
  }
  const d = getState().cfg.deployment
  await updateProjectCfg({ deployment: { servers: [...(d?.servers ?? []).filter((x) => x.id !== s.id), s], defaultServer: d?.defaultServer ?? s.id } })
  return s
}

export async function uploadPaths(paths: string[], s = defaultServer()): Promise<void> {
  const root = getState().project?.root
  if (!s || !root) return void notify('info', 'No deployment server', 'Add one in the Remote Host tool window.')
  try {
    const { saveAll } = await import('../../services/editor')
    await saveAll()
    const n = await invoke<number>('remote:upload', s, root, paths)
    notify('success', `Uploaded ${n} file${n === 1 ? '' : 's'} to ${s.name}`)
    window.dispatchEvent(new Event('pytechie:remoteChanged'))
  } catch (e) {
    notify('error', `Upload to ${s.name} failed`, errorText(e))
  }
}

export async function downloadRemote(remote: string, s = defaultServer()): Promise<void> {
  const root = getState().project?.root
  if (!s || !root) return
  try {
    const n = await invoke<number>('remote:download', s, root, remote)
    const local = `${root}/${remote.slice(s.root.replace(/\/$/, '').length + 1)}`
    await reloadFromDisk([local], true)
    notify('success', `Downloaded ${n} file${n === 1 ? '' : 's'} from ${s.name}`)
  } catch (e) {
    notify('error', `Download from ${s.name} failed`, errorText(e))
  }
}

export async function compareDeployed(local: string, s = defaultServer()): Promise<void> {
  const root = getState().project?.root
  if (!s || !root) return
  try {
    const r = await invoke<{ remote: string; text: string } | null>('remote:readFor', s, root, local)
    if (!r) return void notify('info', `${basename(local)} is not on ${s.name}`)
    openVirtualTab('diff', `${basename(local)} (${s.name})`, { path: local, original: r.text, label: `${s.name}:${r.remote} ↔ local` }, `deploy:${s.id}:${local}`)
  } catch (e) {
    notify('error', `Compare with ${s.name} failed`, errorText(e))
  }
}

type RemoteEntry = { name: string; path: string; isDir: boolean; size: number; mtime: number }
const fmtSize = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

export function RemoteHostView(): JSX.Element {
  const deployment = useStore((s) => s.cfg.deployment)
  const list = deployment?.servers ?? []
  const [sid, setSid] = useState<string | null>(null)
  const server = list.find((s) => s.id === sid) ?? list.find((s) => s.id === deployment?.defaultServer) ?? list[0]
  const [path, setPath] = useState<string>('')
  const [entries, setEntries] = useState<RemoteEntry[] | null>(null)
  const [error, setError] = useState('')
  const cwd = path || server?.root || '/'
  const load = async (): Promise<void> => {
    if (!server) return
    setError('')
    try {
      setEntries(await invoke<RemoteEntry[]>('remote:list', server, cwd))
    } catch (e) {
      setEntries([])
      setError(errorText(e))
    }
  }
  useEffect(() => {
    void load()
    const h = (): void => void load()
    window.addEventListener('pytechie:remoteChanged', h)
    return () => window.removeEventListener('pytechie:remoteChanged', h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server?.id, cwd])
  const inMapping = (p: string): boolean => !!server && (p === server.root || p.startsWith(`${server.root.replace(/\/$/, '')}/`)) && p !== server.root
  const del = async (e: RemoteEntry): Promise<void> => {
    const { askForm } = await import('../dialogs/Ask')
    if (!(await askForm({ title: `Delete ${e.name} on ${server!.name}?`, message: e.isDir ? 'The folder and everything in it are deleted on the server.' : 'The file is deleted on the server.', okLabel: 'Delete' }))) return
    try {
      await invoke('remote:delete', server!, e.path)
      void load()
    } catch (err) {
      notify('error', `Could not delete ${e.name}`, errorText(err))
    }
  }
  const removeServer = async (): Promise<void> => {
    if (!server) return
    const { askForm } = await import('../dialogs/Ask')
    if (!(await askForm({ title: `Remove ${server.name}?`, message: 'The server is removed from this project and its saved password is forgotten. Nothing changes on the server.', okLabel: 'Remove' }))) return
    await invoke('remote:forget', server.id)
    const rest = list.filter((s) => s.id !== server.id)
    await updateProjectCfg({ deployment: rest.length ? { servers: rest, defaultServer: rest[0].id } : undefined })
    setSid(null)
    setPath('')
  }
  const parts = cwd.split('/').filter(Boolean)
  return (
    <>
      <PanelHead>
        {list.length > 0 && (
          <select className="input slim" title="Server" value={server?.id} onChange={(e) => { setSid(e.target.value); setPath('') }}>
            {list.map((s) => <option key={s.id} value={s.id}>{s.name}{s.id === deployment?.defaultServer ? ' (default)' : ''}</option>)}
          </select>
        )}
        <button className="icon-btn sm" title="Add SFTP Server…" onClick={() => void editServer().then((s) => s && setSid(s.id))}><Plus size={13} /></button>
        {server && (
          <>
            <button className="icon-btn sm" title="Edit Server…" onClick={() => void editServer(server)}><Pencil size={12} /></button>
            <button className={`icon-btn sm${server.id === deployment?.defaultServer ? ' active' : ''}`} title="Use as Default Server" onClick={() => void updateProjectCfg({ deployment: { servers: list, defaultServer: server.id } })}><Star size={12} /></button>
            <button className="icon-btn sm" title="Remove Server…" onClick={() => void removeServer()}><Trash2 size={12} /></button>
            <button className="icon-btn sm" title="Refresh" onClick={() => void load()}><RefreshCw size={12} /></button>
          </>
        )}
      </PanelHead>
      {!server ? (
        <Empty icon={<FolderUp size={22} />} title="No deployment server">
          <span className="faint">Add an SFTP server to browse it and to upload, download and compare project files.</span>
          <button className="btn small" onClick={() => void editServer().then((s) => s && setSid(s.id))}>Add SFTP Server…</button>
        </Empty>
      ) : (
        <div className="panel-body">
          <div className="remote-crumbs row">
            <span className="faint">{server.user}@{server.host}:</span>
            <a onClick={() => setPath('/')}>/</a>
            {parts.map((p, i) => <a key={i} onClick={() => setPath(`/${parts.slice(0, i + 1).join('/')}`)}>{p}/</a>)}
          </div>
          {error && <div className="banner">{error}</div>}
          {cwd !== '/' && <div className="list-row remote-row" onDoubleClick={() => setPath(cwd.replace(/\/[^/]+\/?$/, '') || '/')}><Folder size={13} className="faint" /><span className="grow">..</span></div>}
          {entries?.length === 0 && !error && <div className="faint" style={{ padding: '6px 12px', fontSize: 12 }}>Empty folder</div>}
          {(entries ?? []).map((e) => (
            <div
              key={e.path}
              className="list-row remote-row"
              title={e.path}
              onDoubleClick={() => (e.isDir ? setPath(e.path) : inMapping(e.path) && void downloadRemote(e.path, server).then(() => openFile(`${getState().project!.root}/${e.path.slice(server.root.replace(/\/$/, '').length + 1)}`)))}
              onContextMenu={(ev) =>
                showMenu(ev, [
                  ...(e.isDir ? [{ label: 'Open', run: () => setPath(e.path) }] : []),
                  { label: 'Download to Project', icon: <DownloadIcon size={14} />, disabled: !inMapping(e.path), run: () => void downloadRemote(e.path, server) },
                  ...(!e.isDir ? [{ label: 'Compare with Local Version', disabled: !inMapping(e.path), run: () => void compareDeployed(`${getState().project!.root}/${e.path.slice(server.root.replace(/\/$/, '').length + 1)}`, server) }] : []),
                  { label: 'Copy Remote Path', run: () => void navigator.clipboard.writeText(e.path) },
                  'sep',
                  { label: 'Delete…', icon: <Trash2 size={14} />, run: () => void del(e) }
                ])
              }
            >
              {e.isDir ? <Folder size={13} style={{ color: 'var(--accent)' }} /> : <FileText size={13} className="faint" />}
              <span className="grow ellipsis">{e.name}</span>
              {!e.isDir && <span className="faint" style={{ fontSize: 11 }}>{fmtSize(e.size)}</span>}
            </div>
          ))}
          <div className="row" style={{ padding: '8px 12px', gap: 6 }}>
            <button className="btn small" title={`Upload the whole project to ${server.root}`} onClick={() => void uploadPaths([getState().project!.root], server)}><Upload size={12} /> Upload Project</button>
          </div>
        </div>
      )}
    </>
  )
}
