import { Activity, Coins, Gauge } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api, usePolling } from './api'
import { AgentCard } from './components/AgentCard'
import { LaunchPanel } from './components/LaunchPanel'
import { RunDrawer } from './components/RunDrawer'
import { RunsTable } from './components/RunsTable'
import { Sidebar, type View } from './components/Sidebar'
import { fmtTokens, greeting } from './format'
import { AskPage } from './monitor/AskPage'
import { BrainPage } from './monitor/BrainPage'
import { ChangesPage } from './monitor/ChangesPage'
import { QueuePage } from './monitor/QueuePage'
import { ShowcasePage } from './monitor/ShowcasePage'
import { MonitorPage } from './monitor/MonitorPage'
import { PhonePage } from './monitor/PhonePage'

const RECENT_MS = 2 * 60 * 60 * 1000 // cards stay on the board for 2 hours unless hidden

function loadHidden(): string[] {
  try { return JSON.parse(localStorage.getItem('hiddenCards') ?? '[]') } catch { return [] }
}
function saveHidden(ids: string[]) {
  try { localStorage.setItem('hiddenCards', JSON.stringify(ids.slice(-200))) } catch { /* private window */ }
}

export default function App() {
  const [view, setView] = useState<View>('monitor')
  // Phones get their own one-thumb screen (unless you asked for the full dashboard).
  const [phone, setPhone] = useState(() => window.matchMedia('(max-width: 700px)').matches)
  const [project, setProject] = useState('')
  const [openRun, setOpenRun] = useState<string | null>(null)
  const [launched, setLaunched] = useState<string[]>([])
  const [hidden, setHidden] = useState<string[]>(loadHidden)

  const [projects] = usePolling(api.projects, 15_000)
  const [runs, refreshRuns] = usePolling(() => api.runs(100), 3_000)
  const [stats, refreshStats] = usePolling(api.stats, 3_000)

  useEffect(() => saveHidden(hidden), [hidden])
  useEffect(() => {
    if (!project && projects?.length) setProject(projects.find((p) => p.name === 'HoldThisThought')?.name ?? projects[0].name)
  }, [projects, project])

  // Cards: anything launched here, anything still running, and anything from the last 2 hours.
  const cards = useMemo(() => {
    const ids = new Set(launched)
    for (const r of runs ?? []) {
      if (r.status === 'running' || Date.now() - new Date(r.started_at).getTime() < RECENT_MS) ids.add(r.run_id)
    }
    return [...ids].filter((id) => !hidden.includes(id)).sort().reverse().slice(0, 9)
  }, [launched, runs, hidden])

  const tokensToday = stats?.tokens_today ?? 0

  async function stop(runId: string) {
    await api.stop(runId).catch(() => {})
    refreshRuns(); refreshStats()
  }

  if (phone) return <PhonePage onDesktop={() => setPhone(false)} />
  if (view === 'monitor') return <MonitorPage onNavigate={setView} />
  if (view === 'ask') return <AskPage onNavigate={setView} />
  if (view === 'brain') return <BrainPage onNavigate={setView} />
  if (view === 'changes') return <ChangesPage onNavigate={setView} />
  if (view === 'queue') return <QueuePage onNavigate={setView} />
  if (view === 'showcase') return <ShowcasePage onNavigate={setView} />

  return (
    <div className="flex h-full">
      <Sidebar
        view={view}
        setView={setView}
        projects={projects ?? []}
        selected={project}
        onSelectProject={(name) => { setProject(name); setView('agents') }}
      />

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-8 py-6">
          {view === 'agents' && (
            <>
              <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-brand-800 via-brand-700 to-brand-500 px-7 pb-16 pt-6 text-white">
                <div className="pointer-events-none absolute -right-16 -top-20 size-72 rounded-full bg-white/10 blur-2xl" />
                <div className="pointer-events-none absolute -bottom-24 right-40 size-56 rounded-full bg-accent-400/25 blur-3xl" />
                <div className="relative flex flex-wrap items-end justify-between gap-6">
                  <div>
                    <p className="text-sm text-white/70">
                      {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
                    </p>
                    <h1 className="mt-1 text-2xl font-bold tracking-tight">{greeting()}, Mason</h1>
                    <p className="mt-1 text-sm text-white/75">Your agents, your projects, one place.</p>
                  </div>
                  <div className="flex gap-3">
                    {[
                      { icon: Activity, label: 'Active agents', value: `${stats?.active ?? 0} / ${stats?.max_concurrent ?? 2}` },
                      { icon: Gauge, label: 'Runs today', value: stats?.runs_today ?? 0 },
                      { icon: Coins, label: 'Tokens today', value: fmtTokens(tokensToday) },
                    ].map(({ icon: Icon, label, value }) => (
                      <div key={label} className="min-w-28 rounded-2xl bg-white/12 px-4 py-3 ring-1 ring-white/15 backdrop-blur">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/70"><Icon className="size-3.5" />{label}</div>
                        <div className="mt-1 text-xl font-bold tabular-nums">{value}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              <div className="relative -mt-10 px-3">
                <LaunchPanel
                  projects={projects ?? []}
                  project={project}
                  setProject={setProject}
                  onLaunched={(id) => { setLaunched((l) => [...l, id]); refreshRuns(); refreshStats() }}
                />
              </div>

              <section className="mt-8">
                <div className="mb-3 flex items-baseline gap-2">
                  <h2 className="text-base font-bold">Agents</h2>
                  <span className="text-sm text-slate-400">{cards.length}</span>
                </div>
                {cards.length === 0 ? (
                  <p className="text-sm text-slate-400">No agents in the last 2 hours. Launch one above.</p>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {cards.map((id) => (
                      <AgentCard
                        key={id}
                        runId={id}
                        onOpen={() => setOpenRun(id)}
                        onStop={() => stop(id)}
                        onDismiss={() => setHidden((h) => [...h, id])}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section className="mt-10">
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="text-base font-bold">Recent runs</h2>
                  <button onClick={() => setView('history')} className="text-sm font-semibold text-brand-700 hover:underline">See all</button>
                </div>
                <RunsTable runs={(runs ?? []).slice(0, 6)} onOpen={setOpenRun} />
              </section>
            </>
          )}

          {view === 'history' && (
            <>
              <h1 className="mb-1 text-xl font-bold">History</h1>
              <p className="mb-5 text-sm text-slate-500">Every agent run, newest first. Click one to see every step.</p>
              <RunsTable runs={runs ?? []} onOpen={setOpenRun} />
            </>
          )}

        </div>
      </main>

      {openRun && <RunDrawer runId={openRun} onClose={() => setOpenRun(null)} onStop={() => stop(openRun)} />}
    </div>
  )
}
