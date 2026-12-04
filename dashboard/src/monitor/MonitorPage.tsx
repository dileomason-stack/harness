// The Map: the 3D brain fills the screen. On top of it: plan usage (top left), agent buttons (bottom), and a
// project card when you click a project (actions for that project).
import { Bot, GitBranch, Loader2, Play, Search, SquareTerminal, X, Zap, ZapOff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePolling } from '../api'
import { fmtTokens } from '../format'
import { TopBar, type Page } from './TopBar'
import { BrainSphere, type Attention, type BrainHandle, type Pick } from './BrainSphere'
import { liveTabs, LOCAL, LONG, selectTab, type Tab } from './codeTabs'
import { ACTION_COLOR } from './colors'
import { PlanBar } from './QueuePage'
import { WelcomePanel } from './WelcomePanel'
import { timeAgo } from '../format'
import type { Graph, LogEntry, Overview, ProjectRow } from './types'

interface AgentCard { id: string; name: string; what: string; needs: null | 'project' | 'project+task' | 'posting' | 'wishlist'; wishlist?: string; waiting: number; running: boolean }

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
  }, [log])

  // "Replay": re-fire the latest events, to see the brain light up without spending any usage.
  function replay() {
    const last = (log ?? []).slice(-16)
    last.forEach((e, i) => setTimeout(() => sphere.current?.fire(e), i * 220))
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
    if (p.kind === 'project') { setCard(p.project ?? null); return }  // a card with this project's actions
    if (p.kind === 'file') { if (p.project) openCode(p.project); return }
    const a = p.actor
    if (!a) return
    if (a.kind === 'session') openCode(a.project, a.id)
    else if (a.kind === 'chat') { store('askThread', a.id); onNavigate('ask') }
    else onNavigate('agents')
  }

  const actors = useMemo(() => overview?.actors ?? [], [overview])

  // ---- Agents: one-click buttons along the bottom of the map ----
  const [agents, refreshAgents] = usePolling(get<AgentCard[]>('/api/agents'), 4_000)
  const [pickFor, setPickFor] = useState<AgentCard | null>(null)  // an agent waiting for you to pick a project
  const [card, setCard] = useState<string | null>(null)            // the project card that's open
  async function runAgent(a: AgentCard, project = '') {
    if (a.needs === 'project' && !project) { setPickFor(pickFor?.id === a.id ? null : a); return }
    if (a.needs === 'posting' || a.needs === 'project+task' || a.id === 'later') {  // needs typing: go to its page
      store('agentOpen', a.id); onNavigate('agents'); return
    }
    setPickFor(null)
    const res = await postJSON(`/api/agents/${a.id}/run`, { project, text: a.needs === 'wishlist' ? (a.wishlist ?? '') : '' })
    const d = await res.json().catch(() => ({}))
    flash(res.ok ? `${a.name} started${project ? ` on ${project}` : ''}. Results land on the Agents page.` : (d.detail ?? "Couldn't start it."))
    refreshAgents()
  }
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
      <TopBar active="map" onNavigate={onNavigate}>
        <span>ACTIVE <span className="text-bright">{overview?.active ?? 0}/2</span></span>
        <span>WEEK <span className="text-bright">{overview?.plan?.week ? `${Math.round(overview.plan.week.used * 100)}%` : '–'}</span></span>
        <span>NEW TOKENS <span className="text-bright">{fmtTokens(overview?.budget.today_new)}</span></span>
        <span className="text-bright">{clock.toLocaleTimeString(undefined, { hour12: false })}</span>
        <button onClick={() => setLowPower(!lowPower)} title={lowPower ? 'Low power on: no glow, lower resolution' : 'Switch to low power'}
          className={`rounded-md border px-1.5 py-0.5 ${lowPower ? 'border-[#ffb020]/50 text-[#ffb020]' : 'border-line text-dim hover:text-bright'}`}>
          {lowPower ? <ZapOff className="size-3.5" /> : <Zap className="size-3.5" />}
        </button>
      </TopBar>

      <div className="flex min-h-0 flex-1 p-3">
        {/* The brain, full size */}
        <main className="relative min-w-0 flex-1 overflow-hidden rounded-xl border border-line bg-black">
          <BrainSphere ref={sphere} graph={graph} actors={sphereActors} lowPower={lowPower} log={log ?? []} attention={attention} onPick={pick} />
          <div className="absolute left-4 top-3 z-10 w-[250px] font-mono">
            <div className="pointer-events-none text-[10px] tracking-[0.25em] text-cyan">NEURAL MAP</div>
            <div className="pointer-events-none mt-0.5 whitespace-nowrap text-[10px] text-dim">
              {projectRows?.length ?? '–'} projects · {fileCount} files · {fmtTokens(lines)} lines · {overview?.notes ?? '–'} notes
            </div>
            {/* Usage */}
            <div className="mt-3 space-y-2.5 rounded-lg border border-line bg-black/55 p-3 backdrop-blur">
              <PlanBar label="Week" w={overview?.plan?.week} />
              <PlanBar label="5 hours" w={overview?.plan?.five_hour} />
              <div className="flex items-baseline gap-3 border-t border-line pt-2">
                <div><span className="text-base font-semibold text-bright">{fmtTokens(overview?.budget.today_new)}</span> <span className="text-[9px] uppercase tracking-wider text-dim">new today</span></div>
                <div className="text-[10px] text-dim">{fmtTokens(overview?.budget.week_new)} this week</div>
              </div>
            </div>
            <WelcomePanel />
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
          <div className="pointer-events-none absolute right-4 top-11 font-mono text-[9px] text-dim/70">hover to see what happened · click a project for its actions · drag to rotate · / to search</div>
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

          {/* Agents: one click to run (the ones that need typing open their page) */}
          <div className="absolute bottom-10 left-1/2 z-10 -translate-x-1/2 font-mono">
            {pickFor && (
              <div className="mb-2 rounded-lg border border-cyan/40 bg-panel/95 p-2 backdrop-blur">
                <div className="mb-1.5 flex items-center justify-between px-1 text-[10px] uppercase tracking-wider text-dim">
                  {pickFor.name}: which project?
                  <button onClick={() => setPickFor(null)} className="hover:text-cyan"><X className="size-3" /></button>
                </div>
                <div className="flex max-w-[560px] flex-wrap gap-1.5">
                  {(projectRows ?? []).map((r) => (
                    <button key={r.name} onClick={() => runAgent(pickFor, r.name)}
                      className="rounded-md border border-line px-2 py-1 text-[11px] text-bright hover:border-cyan/60 hover:text-cyan">{r.name}</button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex items-center gap-1.5 rounded-xl border border-line bg-black/60 p-1.5 backdrop-blur">
              <Bot className="mx-1 size-3.5 text-dim" />
              {(agents ?? []).map((a) => (
                <button key={a.id} onClick={() => runAgent(a)} disabled={a.running}
                  title={a.what + (a.needs === 'posting' || a.needs === 'project+task' || a.id === 'later' ? ' (opens its page)' : '')}
                  className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
                    a.running ? 'border-[#4ade80]/50 text-[#4ade80]' : pickFor?.id === a.id ? 'border-cyan/60 text-cyan' : 'border-line text-bright hover:border-cyan/60 hover:text-cyan'}`}>
                  {a.running ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3 opacity-60" />}
                  {a.name}
                  {a.waiting > 0 && <span className="rounded bg-[#fb8a3c]/20 px-1 text-[9px] text-[#fb8a3c]">{a.waiting}</span>}
                </button>
              ))}
            </div>
          </div>

          {/* Project card: click a project on the map */}
          {card && (() => {
            const r = (projectRows ?? []).find((x) => x.name === card)
            const att = attention[card]
            return (
              <div className="absolute right-3 top-20 z-20 w-[300px] rounded-lg border border-cyan/40 bg-panel/95 p-3 font-mono shadow-xl backdrop-blur">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[14px] font-semibold text-bright">{card}</div>
                  <button onClick={() => setCard(null)} className="text-dim hover:text-cyan"><X className="size-3.5" /></button>
                </div>
                {r && <div className="mt-1 space-y-1 text-[10.5px] text-dim">
                  {r.branch && <div className="flex items-center gap-1"><GitBranch className="size-3" />{r.branch}
                    {!!r.changes && <span className="ml-1 rounded bg-[#ffb020]/15 px-1 text-[#ffb020]">{r.changes} uncommitted</span>}
                    {r.open_sessions > 0 && <span className="ml-1 rounded bg-cyan/10 px-1 text-cyan">{r.open_sessions} open</span>}</div>}
                  {r.last_commit && <div className="line-clamp-2 text-bright/80">{r.last_commit}</div>}
                  {r.last_activity && <div>active {timeAgo(r.last_activity)}</div>}
                </div>}
                {att && att.level !== 'quiet' && <div className="mt-2 text-[10.5px] text-[#fb8a3c]">{att.why.join(' · ')}</div>}
                <div className="mt-3 grid grid-cols-2 gap-1.5 text-[11px]">
                  <button onClick={() => { setCard(null); openCode(card) }}
                    className="col-span-2 flex items-center justify-center gap-1.5 rounded-md bg-cyan px-2 py-1.5 font-semibold text-black"><SquareTerminal className="size-3.5" />Open chat</button>
                  {(agents ?? []).filter((a) => a.needs === 'project').map((a) => (
                    <button key={a.id} onClick={() => runAgent(a, card)} disabled={a.running}
                      className="rounded-md border border-line px-2 py-1.5 text-bright hover:border-cyan/60 hover:text-cyan disabled:opacity-50">{a.running ? 'Running…' : a.name}</button>
                  ))}
                </div>
              </div>
            )
          })()}
        </main>

        {toast && (
          <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-cyan/40 bg-panel px-4 py-2 font-mono text-xs text-cyan shadow-lg">
            {toast}
          </div>
        )}
      </div>
    </div>
  )
}
