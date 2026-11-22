// The Brain Monitor: home screen. Status on the left, the 3D brain in the middle, the access log on the right.
import { History, LayoutDashboard, Network, Play, Zap, ZapOff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePolling } from '../api'
import { fmtTokens } from '../format'
import { AccessLog } from './AccessLog'
import { BrainSphere, type BrainHandle } from './BrainSphere'
import { ACTION_COLOR } from './colors'
import { ActorsPanel, BudgetPanel, LanesPanel, NeedsYouPanel, ProjectsPanel } from './Panels'
import type { Graph, LogEntry, Overview, ProjectRow } from './types'

const get = <T,>(path: string) => () => fetch(path).then((r) => r.json() as Promise<T>)

function useClock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id) }, [])
  return now
}

function loadLowPower() {
  try { return localStorage.getItem('lowPower') === '1' } catch { return false }
}

export type Nav = 'agents' | 'history' | 'brain'

export function MonitorPage({ onNavigate }: { onNavigate: (v: Nav) => void }) {
  const [graph] = usePolling(get<Graph>('/api/monitor/graph'), 60_000)
  const [overview] = usePolling(get<Overview>('/api/monitor/overview'), 2_000)
  const [log] = usePolling(get<LogEntry[]>('/api/monitor/activity'), 1_000)
  const [projectRows] = usePolling(get<ProjectRow[]>('/api/monitor/projects'), 10_000)
  const [toast, setToast] = useState<string | null>(null)
  const [lowPower, setLowPower] = useState(loadLowPower)
  const [actorFilter, setActorFilter] = useState<string | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const sphere = useRef<BrainHandle>(null)
  const seen = useRef<Set<string> | null>(null)
  const clock = useClock()

  useEffect(() => { try { localStorage.setItem('lowPower', lowPower ? '1' : '0') } catch { /* ignore */ } }, [lowPower])

  // New log entries fire beams in the brain (the first load just marks everything as seen).
  useEffect(() => {
    if (!log) return
    if (!seen.current) { seen.current = new Set(log.map((e) => e.id)); return }
    const added = log.filter((e) => !seen.current!.has(e.id))
    if (!added.length) return
    added.forEach((e, i) => { seen.current!.add(e.id); setTimeout(() => sphere.current?.fire(e), i * 140) })
    setFresh(new Set(added.map((e) => e.id)))
  }, [log])

  // "Replay": re-fire the latest events, to see the brain light up without spending any usage.
  function replay() {
    const last = (log ?? []).slice(-16)
    last.forEach((e, i) => setTimeout(() => sphere.current?.fire(e), i * 220))
  }

  // Resume a Claude Code session in Terminal.
  async function openSession(id: string) {
    const res = await fetch(`/api/sessions/${id}/open`, { method: 'POST' }).then((r) => r.json()).catch(() => null)
    setToast(res?.ok ? (res.working ? 'Opened in Terminal. Note: this session looks busy in another window.' : 'Opened in Terminal.') : 'Could not open that session.')
    setTimeout(() => setToast(null), 4000)
  }

  const fileCount = useMemo(() => graph?.nodes.filter((n) => n.kind === 'file').length ?? 0, [graph])
  const lines = useMemo(() => graph?.nodes.reduce((s, n) => s + (n.lines ?? 0), 0) ?? 0, [graph])
  const actors = overview?.actors ?? []
  // The sphere shows what's live or recent (max 8) so it doesn't get crowded; the panel lists everything.
  const sphereActors = useMemo(() => actors.filter((a) =>
    a.status === 'working' || a.status === 'running' || a.status === 'waiting' ||
    Date.now() - new Date(a.last_at).getTime() < 3 * 3600 * 1000).slice(0, 8), [actors])

  const navBtn = 'flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition'
  return (
    <div className="monitor flex h-full flex-col font-sans">
      {/* Top bar */}
      <header className="flex h-11 shrink-0 items-center gap-4 border-b border-line px-4">
        <div className="flex items-center gap-2">
          <img src="/icon.svg" alt="" className="size-5" />
          <span className="font-mono text-xs font-bold tracking-[0.25em] text-bright">HARNESS</span>
          <span className="font-mono text-[10px] tracking-[0.2em] text-dim">// BRAIN MONITOR</span>
          <span className="flex items-center gap-1 rounded border border-[#4ade80]/40 px-1.5 font-mono text-[9px] text-[#4ade80]">
            <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-[#4ade80] opacity-75" /><span className="relative size-1.5 rounded-full bg-[#4ade80]" /></span>
            LIVE
          </span>
        </div>
        <nav className="flex items-center gap-1">
          <span className={`${navBtn} bg-cyan/10 text-cyan`}><Network className="size-3.5" />Monitor</span>
          <button onClick={() => onNavigate('agents')} className={`${navBtn} text-dim hover:text-bright`}><LayoutDashboard className="size-3.5" />Agents</button>
          <button onClick={() => onNavigate('history')} className={`${navBtn} text-dim hover:text-bright`}><History className="size-3.5" />History</button>
        </nav>
        <div className="ml-auto flex items-center gap-4 font-mono text-[11px] text-dim">
          <span>ACTIVE <span className="text-bright">{overview?.active ?? 0}/2</span></span>
          <span>NEW TOKENS <span className="text-bright">{fmtTokens(overview?.budget.today_new)}</span></span>
          <span className="text-bright">{clock.toLocaleTimeString(undefined, { hour12: false })}</span>
          <button onClick={() => setLowPower(!lowPower)} title={lowPower ? 'Low power on: no glow, lower resolution' : 'Switch to low power'}
            className={`rounded-md border px-1.5 py-0.5 ${lowPower ? 'border-[#ffb020]/50 text-[#ffb020]' : 'border-line text-dim hover:text-bright'}`}>
            {lowPower ? <ZapOff className="size-3.5" /> : <Zap className="size-3.5" />}
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Left: status */}
        <aside className="w-[290px] shrink-0 space-y-3 overflow-y-auto pr-1">
          {overview && <>
            <NeedsYouPanel items={overview.needs_you} onOpen={openSession} />
            <ActorsPanel actors={actors} selected={actorFilter} onOpen={openSession}
              onSelect={(a) => setActorFilter(actorFilter === a.id ? null : a.id)} />
            <BudgetPanel b={overview.budget} />
            <LanesPanel lanes={overview.lanes} actors={actors} />
          </>}
        </aside>

        {/* Center: the brain */}
        <main className="relative min-w-0 flex-1 overflow-hidden rounded-xl border border-line bg-black">
          <BrainSphere ref={sphere} graph={graph} actors={sphereActors} lowPower={lowPower} />
          <div className="pointer-events-none absolute left-4 top-3 font-mono">
            <div className="text-[10px] tracking-[0.25em] text-cyan">NEURAL MAP</div>
            <div className="mt-0.5 text-[10px] text-dim">
              {projectRows?.length ?? '–'} projects · {fileCount} files · {fmtTokens(lines)} lines · {overview?.notes ?? '–'} notes
            </div>
          </div>
          <button onClick={replay} className="absolute right-3 top-3 flex items-center gap-1 rounded-md border border-line bg-black/40 px-2 py-1 font-mono text-[10px] text-dim backdrop-blur hover:text-cyan">
            <Play className="size-3" /> REPLAY
          </button>
          <div className="pointer-events-none absolute right-4 top-11 font-mono text-[9px] text-dim/70">drag to rotate · scroll to zoom</div>
          <div className="pointer-events-none absolute bottom-3 left-4 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[9px] text-dim">
            <span><span className="text-cyan">●</span> code (1 dot ≈ 12 lines)</span>
            <span><span className="text-[#bff7ff]">●</span> brain notes</span>
            <span>■ sessions & agents</span>
            {(['READ', 'SEARCH', 'WRITE', 'LOAD'] as const).map((a) => (
              <span key={a}><span style={{ color: ACTION_COLOR[a] }}>━</span> {a.toLowerCase()}</span>
            ))}
          </div>
        </main>

        {/* Right: projects + access log */}
        <aside className="flex w-[400px] shrink-0 flex-col gap-3">
          <div className="max-h-[38%] shrink-0 overflow-y-auto">
            <ProjectsPanel rows={projectRows ?? []} />
          </div>
          <div className="min-h-0 flex-1">
            <AccessLog entries={log ?? []} fresh={fresh} actor={actorFilter} setActor={setActorFilter} />
          </div>
        </aside>
        {toast && (
          <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-cyan/40 bg-panel px-4 py-2 font-mono text-xs text-cyan shadow-lg">
            {toast}
          </div>
        )}
      </div>
    </div>
  )
}
