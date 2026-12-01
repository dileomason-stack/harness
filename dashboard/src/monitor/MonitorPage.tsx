// The Brain Monitor: home screen. Status on the left, the 3D brain in the middle, the access log on the right.
import { Play, Search, X, Zap, ZapOff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePolling } from '../api'
import { fmtTokens } from '../format'
import { AccessLog } from './AccessLog'
import { TopBar, type Page } from './TopBar'
import { BrainSphere, type Attention, type BrainHandle, type Pick } from './BrainSphere'
import { liveTabs, LOCAL, LONG, selectTab, type Tab } from './codeTabs'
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

export function MonitorPage({ onNavigate }: { onNavigate: (p: Page) => void }) {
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

  function flash(msg: string) { setToast(msg); setTimeout(() => setToast(null), 4000) }
  const store = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } }
  const postJSON = (url: string, body: object) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  // Open a chat tab in the Code page: the given Claude Code chat, or this project's open chat (a new one if none).
  async function openCode(project: string, sessionId?: string) {
    if (!sessionId) {
      const tabs: Tab[] = await fetch('/api/tabs').then((r) => r.json()).catch(() => [])
      const open = tabs.find((t) => t.alive && t.project === project)
      if (open) { selectTab(open.id); onNavigate('code'); return }
    }
    const res = await postJSON('/api/tabs', sessionId ? { project, session_id: sessionId } : { project })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { flash(d.detail ?? "Couldn't open it."); return }
    selectTab(d.id); onNavigate('code')
  }

  // Clicking something on the map takes you to it.
  function pick(p: Pick) {
    if (p.kind === 'note' && p.path) { store('brainOpen', p.path); onNavigate('brain'); return }
    if (p.kind === 'project' || p.kind === 'file') { if (p.project) openCode(p.project); return }
    const a = p.actor
    if (!a) return
    if (a.kind === 'session') openCode(a.project, a.id)
    else if (a.kind === 'chat') { store('askThread', a.id); onNavigate('ask') }
    else onNavigate('agents')
  }

  const actors = useMemo(() => overview?.actors ?? [], [overview])
  // What each project needs, for coloring the map. Most urgent wins: failed > needs you > working > quiet.
  const [tabs] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Tab[]>) : Promise.resolve([] as Tab[])), 3_000)
  const attention = useMemo(() => {
    const out: Record<string, Attention> = {}
    const rank = { quiet: 0, working: 1, needs: 2, error: 3 }
    const add = (project: string, level: Attention['level'], why: string) => {
      const cur = out[project]
      if (!cur || rank[level] > rank[cur.level]) out[project] = { level, why: [why] }
      else if (cur.level === level) cur.why.push(why)
    }
    let review: string[] = []
    try { review = JSON.parse(localStorage.getItem('chatsToReview') ?? '[]') } catch { /* ignore */ }
    const { list, names } = liveTabs(tabs)
    for (const t of list) {
      const n = names[t.id]
      if (t.asking) add(t.project, 'needs', `${n} wants your permission`)
      else if (t.failed && t.status !== 'working') add(t.project, 'error', `${n}: something failed`)
      else if (t.status === 'working') add(t.project, 'working', `${n} is working`)
      else if (review.includes(t.id)) add(t.project, 'needs', `${n} finished: take a look`)
      else if (t.context >= LONG) add(t.project, 'needs', `${n} is getting long: hand it off`)
    }
    for (const a of actors) {
      if (a.kind !== 'session' && (a.status === 'running' || a.status === 'working')) add(a.project, 'working', `${a.label} is running`)
    }
    for (const n of overview?.needs_you ?? []) {
      if (n.level === 'error' && (projectRows ?? []).some((r) => r.name === n.subject)) add(n.subject, 'error', n.title.toLowerCase())
    }
    const week = 7 * 86400_000
    for (const r of projectRows ?? []) {
      const last = Math.max(new Date(r.last_activity ?? 0).getTime(), new Date(r.last_commit_at ?? 0).getTime())
      if (!out[r.name] && Date.now() - last > week) add(r.name, 'quiet', last ? `quiet for ${Math.round((Date.now() - last) / 86400_000)} days` : 'no activity yet')
    }
    return out
  }, [tabs, actors, overview, projectRows])

  const fileCount = useMemo(() => graph?.nodes.filter((n) => n.kind === 'file').length ?? 0, [graph])
  const lines = useMemo(() => graph?.nodes.reduce((s, n) => s + (n.lines ?? 0), 0) ?? 0, [graph])
  // The sphere shows what's live or recent (max 8) so it doesn't get crowded; the panel lists everything.
  const sphereActors = useMemo(() => actors.filter((a) =>
    a.status === 'working' || a.status === 'running' || a.status === 'waiting' ||
    Date.now() - new Date(a.last_at).getTime() < 3 * 3600 * 1000).slice(0, 8), [actors])

  // ---- Search and fly: type a project, file, note or chat; the map flies to it ----
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const [listOpen, setListOpen] = useState(false)
  const [found, setFound] = useState<string | null>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const results = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return []
    const order = { project: 0, actor: 1, note: 2, file: 3 }
    const items = [
      ...(graph?.nodes ?? []).map((n) => ({ id: n.id, kind: n.kind as keyof typeof order, label: n.label,
        sub: n.kind === 'file' ? `${n.project}/${n.path}` : n.kind === 'note' ? `note · ${n.path}` : 'project' })),
      ...sphereActors.map((a) => ({ id: a.id, kind: 'actor' as const, label: a.label,
        sub: a.kind === 'agent' ? 'agent' : a.kind === 'chat' ? 'Ask chat' : 'Claude Code chat' })),
    ]
    return items.map((it) => {
      const l = it.label.toLowerCase()
      const score = l.startsWith(s) ? 0 : l.includes(s) ? 1 : it.sub.toLowerCase().includes(s) ? 2 : -1
      return { ...it, score }
    }).filter((it) => it.score >= 0)
      .sort((a, b) => a.score - b.score || order[a.kind] - order[b.kind] || a.label.length - b.label.length)
      .slice(0, 8)
  }, [q, graph, sphereActors])
  function choose(it: { id: string; label: string }) {
    if (sphere.current?.focus(it.id)) { setFound(it.id); setQ(it.label); setListOpen(false); searchBox.current?.blur() }
    else flash("That one isn't on the map right now.")
  }
  function clearSearch() { setQ(''); setFound(null); setListOpen(false); sphere.current?.reset() }
  // "/" jumps to the search box from anywhere on this page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === '/' && !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable)) {
        e.preventDefault(); searchBox.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const KIND_DOT: Record<string, string> = { project: '#7dd3fc', actor: '#fb8a3c', note: '#bff7ff', file: '#3ee8ff' }

  return (
    <div className="monitor flex h-full flex-col font-sans">
      <TopBar active="home" onNavigate={onNavigate}>
        <button onClick={() => onNavigate("home")} className="rounded-md border border-line px-2 py-0.5 text-dim hover:text-cyan">← Back to Home</button>
        <span>ACTIVE <span className="text-bright">{overview?.active ?? 0}/2</span></span>
        <span>WEEK <span className="text-bright">{overview?.plan?.week ? `${Math.round(overview.plan.week.used * 100)}%` : '–'}</span></span>
        <span>NEW TOKENS <span className="text-bright">{fmtTokens(overview?.budget.today_new)}</span></span>
        <span className="text-bright">{clock.toLocaleTimeString(undefined, { hour12: false })}</span>
        <button onClick={() => setLowPower(!lowPower)} title={lowPower ? 'Low power on: no glow, lower resolution' : 'Switch to low power'}
          className={`rounded-md border px-1.5 py-0.5 ${lowPower ? 'border-[#ffb020]/50 text-[#ffb020]' : 'border-line text-dim hover:text-bright'}`}>
          {lowPower ? <ZapOff className="size-3.5" /> : <Zap className="size-3.5" />}
        </button>
      </TopBar>

      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Left: status */}
        <aside className="w-[290px] shrink-0 space-y-3 overflow-y-auto pr-1">
          {overview && <>
            <NeedsYouPanel items={overview.needs_you} onOpen={openSession}
              onChange={(id) => { try { localStorage.setItem('changeOpen', id) } catch { /* ignore */ } onNavigate('changes') }}
              onQueue={() => onNavigate('queue')} onShowcase={() => onNavigate('showcase')} />
            <ActorsPanel actors={actors} selected={actorFilter} onOpen={openSession}
              onSelect={(a) => setActorFilter(actorFilter === a.id ? null : a.id)} />
            <BudgetPanel b={overview.budget} plan={overview.plan} />
            <LanesPanel lanes={overview.lanes} actors={actors} />
          </>}
        </aside>

        {/* Center: the brain */}
        <main className="relative min-w-0 flex-1 overflow-hidden rounded-xl border border-line bg-black">
          <BrainSphere ref={sphere} graph={graph} actors={sphereActors} lowPower={lowPower} log={log ?? []} attention={attention} onPick={pick} />
          <div className="pointer-events-none absolute left-4 top-3 font-mono">
            <div className="text-[10px] tracking-[0.25em] text-cyan">NEURAL MAP</div>
            <div className="mt-0.5 text-[10px] text-dim">
              {projectRows?.length ?? '–'} projects · {fileCount} files · {fmtTokens(lines)} lines · {overview?.notes ?? '–'} notes
            </div>
          </div>
          <div className="absolute left-1/2 top-3 z-10 w-[min(320px,45%)] -translate-x-1/2 font-mono">
            <div className={`flex items-center gap-1.5 rounded-md border bg-black/60 px-2 py-1 backdrop-blur ${found ? 'border-cyan/60' : 'border-line'}`}>
              <Search className="size-3 shrink-0 text-dim" />
              <input ref={searchBox} value={q} placeholder="Find a project, file, note or chat  ( / )"
                onChange={(e) => { setQ(e.target.value); setSel(0); setListOpen(true) }}
                onFocus={() => setListOpen(true)} onBlur={() => setTimeout(() => setListOpen(false), 150)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, results.length - 1)) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)) }
                  else if (e.key === 'Enter' && results[sel]) choose(results[sel])
                  else if (e.key === 'Escape') { clearSearch(); searchBox.current?.blur() }
                }}
                className="min-w-0 flex-1 bg-transparent text-[11px] text-bright outline-none placeholder:text-dim/70" />
              {(q || found) && <button onClick={clearSearch} title="Clear and zoom back out" className="text-dim hover:text-cyan"><X className="size-3" /></button>}
            </div>
            {listOpen && results.length > 0 && (
              <div className="mt-1 overflow-hidden rounded-md border border-line bg-panel/95 backdrop-blur">
                {results.map((it, i) => (
                  <button key={it.id} onMouseDown={(e) => { e.preventDefault(); choose(it) }} onMouseEnter={() => setSel(i)}
                    className={`flex w-full items-baseline gap-2 px-2 py-1 text-left ${i === sel ? 'bg-cyan/10' : ''}`}>
                    <span style={{ color: KIND_DOT[it.kind] }} className="text-[9px]">●</span>
                    <span className="truncate text-[11px] text-bright">{it.label}</span>
                    <span className="ml-auto truncate text-[9.5px] text-dim">{it.sub}</span>
                  </button>
                ))}
              </div>
            )}
            {listOpen && q.trim() && results.length === 0 && (
              <div className="mt-1 rounded-md border border-line bg-panel/95 px-2 py-1 text-[10px] text-dim">Nothing on the map matches.</div>
            )}
          </div>
          <button onClick={replay} className="absolute right-3 top-3 flex items-center gap-1 rounded-md border border-line bg-black/40 px-2 py-1 font-mono text-[10px] text-dim backdrop-blur hover:text-cyan">
            <Play className="size-3" /> REPLAY
          </button>
          <div className="pointer-events-none absolute right-4 top-11 font-mono text-[9px] text-dim/70">hover to see what happened · click to open · drag to rotate · / to search</div>
          <div className="pointer-events-none absolute bottom-3 left-4 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[9px] text-dim">
            <span><span className="text-[#ff5d5d]">●</span> failed</span>
            <span><span className="text-[#fb8a3c]">●</span> needs you</span>
            <span><span className="text-[#4ade80]">●</span> working</span>
            <span className="opacity-50">● quiet 7+ days</span>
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
            <ProjectsPanel rows={projectRows ?? []} onReleaseCheck={async (name) => {
              const res = await fetch('/api/agents/release-check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: name }) })
              setToast(res.ok ? `Release check started for ${name}. Results land in Brain → Release checks.` : (await res.json().catch(() => ({}))).detail ?? 'Could not start it.')
              setTimeout(() => setToast(null), 5000)
            }} />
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
