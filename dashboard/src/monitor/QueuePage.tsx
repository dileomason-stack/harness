// End-of-week queue: save big jobs during the week, run them before your weekly Claude limit resets.
import { BookOpen, GitBranch, Loader2, Play, Plus, Square, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { usePolling } from '../api'
import { fmtTokens, timeAgo } from '../format'
import type { Project } from '../types'
import { TopBar, type Page } from './TopBar'

interface Window { used: number; resets_at: string; status?: string }
export interface PlanUsage { as_of: string; week?: Window; five_hour?: Window }
interface Item { id: string; title: string; project: string; prompt: string; kind: 'report' | 'edit'; model: string; status: string; source: string; created_at: string; output: string | null; tokens?: number; change_id?: string | null; error?: string }
interface Suggestion { project: string; title: string; kind: 'report' | 'edit'; prompt: string; model: string }
interface QueueData { items: Item[]; state: { running: boolean; started_at: string | null; stopped_reason: string | null }; offer: { unused: number; resets_at: string; hours_left: number; queued: number } | null; suggestions: Suggestion[]; stop_at: number }

export function resetLabel(iso?: string) {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

export function PlanBar({ label, w }: { label: string; w?: Window }) {
  const pct = Math.round((w?.used ?? 0) * 100)
  const color = pct >= 90 ? 'bg-[#ff6b6b]' : pct >= 70 ? 'bg-[#ffb020]' : 'bg-cyan'
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between font-mono text-[10px]">
        <span className="uppercase tracking-wider text-dim">{label}</span>
        <span><span className="text-sm font-semibold text-bright">{w ? `${pct}%` : '–'}</span> <span className="text-dim">used · resets {resetLabel(w?.resets_at)}</span></span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/5"><div className={`h-full rounded-full ${color} transition-all duration-700`} style={{ width: `${pct}%` }} /></div>
    </div>
  )
}

const STATUS_STYLE: Record<string, string> = {
  queued: 'text-dim border-white/20', running: 'text-[#4ade80] border-[#4ade80]/40',
  done: 'text-cyan border-cyan/40', failed: 'text-[#ff6b6b] border-[#ff6b6b]/40',
}

export function QueuePage({ onNavigate, bare = false }: { onNavigate: (p: Page) => void; bare?: boolean }) {
  const [data, refresh] = usePolling(() => fetch('/api/queue').then((r) => r.json() as Promise<QueueData>), 4000)
  const [plan, refreshPlan] = usePolling(() => fetch('/api/plan?refresh=true').then((r) => r.json() as Promise<PlanUsage | null>), 60000)
  const [projects] = usePolling(() => fetch('/api/projects').then((r) => r.json() as Promise<Project[]>), 30000)
  const [form, setForm] = useState({ project: '', kind: 'report' as 'report' | 'edit', model: 'opus', title: '', prompt: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { if (!form.project && projects?.length) setForm((f) => ({ ...f, project: projects.find((p) => p.is_git)?.name ?? projects[0].name })) }, [projects, form.project])

  async function call(url: string, method = 'POST', body?: unknown) {
    setError(null)
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) setError(d.detail ?? 'Something went wrong')
    refresh(); refreshPlan()
    return res.ok
  }

  async function addJob() {
    if (!form.prompt.trim()) return
    setBusy(true)
    if (await call('/api/queue', 'POST', form)) setForm((f) => ({ ...f, title: '', prompt: '' }))
    setBusy(false)
  }

  const running = data?.state.running
  const queued = (data?.items ?? []).filter((i) => i.status === 'queued').length
  const field = 'w-full rounded-md border border-line bg-black/40 px-2 py-1 text-xs text-bright placeholder:text-dim/70 focus:border-cyan/50 focus:outline-none'
  return (
    <div className="monitor flex h-full flex-col font-sans">
      {!bare && (<TopBar active="queue" subtitle="END-OF-WEEK QUEUE" onNavigate={onNavigate}>
        <span>WEEK <span className="text-bright">{plan?.week ? `${Math.round(plan.week.used * 100)}%` : '–'}</span></span>
      </TopBar>)}
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        <aside className="w-[340px] shrink-0 space-y-3 overflow-y-auto">
          <section className="rounded-xl border border-line bg-panel/80 p-3">
            <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">Save a job for the end of the week</div>
            <select value={form.project} onChange={(e) => setForm({ ...form, project: e.target.value })} className={`${field} mb-2`}>
              {(projects ?? []).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
            <div className="mb-2 flex gap-1.5">
              {([['report', 'Report (read-only)', BookOpen], ['edit', 'Code change (branch)', GitBranch]] as const).map(([k, label, Icon]) => (
                <button key={k} onClick={() => setForm({ ...form, kind: k })} disabled={k === 'edit' && !projects?.find((p) => p.name === form.project)?.is_git}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-md border py-1 text-[10px] disabled:opacity-30 ${form.kind === k ? 'border-cyan/60 text-cyan' : 'border-line text-dim hover:text-bright'}`}>
                  <Icon className="size-3" />{label}
                </button>
              ))}
            </div>
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Short title (optional)" className={`${field} mb-2`} />
            <textarea value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} rows={4}
              placeholder={form.kind === 'report' ? 'e.g. Review the reminder parser for bugs and phrasings it misreads.' : 'e.g. Add tests for ReminderParser covering times, places and lists.'}
              className={`${field} resize-none`} />
            <div className="mt-2 flex items-center gap-2">
              <div className="flex rounded-md bg-white/5 p-0.5">
                {['sonnet', 'opus'].map((m) => (
                  <button key={m} onClick={() => setForm({ ...form, model: m })}
                    className={`rounded px-2 py-0.5 font-mono text-[10px] capitalize ${form.model === m ? 'bg-white/10 text-cyan' : 'text-dim hover:text-bright'}`}>{m}</button>
                ))}
              </div>
              <button onClick={addJob} disabled={!form.prompt.trim() || busy}
                className="ml-auto flex items-center gap-1 rounded-md bg-cyan px-3 py-1 text-xs font-semibold text-black disabled:opacity-30"><Plus className="size-3" />Add to queue</button>
            </div>
          </section>

          <section className="rounded-xl border border-line bg-panel/80 p-3">
            <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">Suggested</div>
            <div className="space-y-1.5">
              {(data?.suggestions ?? []).slice(0, 8).map((s) => (
                <div key={s.title} className="flex items-center gap-2 rounded-lg border border-line bg-white/[0.02] px-2.5 py-1.5">
                  {s.kind === 'report' ? <BookOpen className="size-3 shrink-0 text-dim" /> : <GitBranch className="size-3 shrink-0 text-dim" />}
                  <span className="min-w-0 flex-1 truncate text-[11px] text-bright" title={s.prompt}>{s.title}</span>
                  <button onClick={() => call('/api/queue', 'POST', { ...s, source: 'suggested' })}
                    className="shrink-0 rounded border border-cyan/40 px-1.5 py-0.5 font-mono text-[9px] text-cyan hover:bg-cyan/10">+ Add</button>
                </div>
              ))}
            </div>
          </section>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col gap-3">
          <section className="rounded-xl border border-line bg-panel/80 p-4">
            <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
              <PlanBar label="This week" w={plan?.week} />
              <PlanBar label="Last 5 hours" w={plan?.five_hour} />
              {running ? (
                <button onClick={() => call('/api/queue/stop')} className="flex items-center justify-center gap-1.5 rounded-lg border border-[#ff6b6b]/50 px-4 py-2 text-xs font-semibold text-[#ff6b6b] hover:bg-[#ff6b6b]/10">
                  <Square className="size-3 fill-current" /> Stop queue
                </button>
              ) : (
                <button onClick={() => call('/api/queue/start')} disabled={!queued}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-[#4ade80] px-4 py-2 text-xs font-semibold text-black disabled:opacity-30">
                  <Play className="size-3" /> Run queue now ({queued})
                </button>
              )}
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-dim">
              {running ? <><Loader2 className="mr-1 inline size-3 animate-spin text-[#4ade80]" />Running one job at a time. Stops by itself at {Math.round((data?.stop_at ?? 0.9) * 100)}% of the week, at the reset, or when the queue is empty. Your Mac stays awake meanwhile.</>
                : data?.state.stopped_reason ? `Last run stopped: ${data.state.stopped_reason}.`
                : 'Your weekly limit resets on a schedule and unused usage is lost. Save big jobs here; near the reset, Needs you on the Monitor will offer to run them. Nothing merges automatically.'}
            </p>
            {data?.offer && !running && (
              <div className="mt-3 rounded-lg border border-[#4ade80]/40 bg-[#4ade80]/10 px-3 py-2 text-xs text-[#86efac]">
                {Math.round(data.offer.unused * 100)}% of this week is unused and resets in {Math.round(data.offer.hours_left)}h. Good time to run the queue.
              </div>
            )}
            {error && <p className="mt-2 text-xs text-[#ff6b6b]">{error}</p>}
          </section>

          <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-line bg-panel/80">
            <div className="p-3 pb-1 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">Queue</div>
            <ul className="flex-1 space-y-1.5 overflow-y-auto p-3 pt-1">
              {(data?.items ?? []).length === 0 && <li className="text-xs text-dim">Nothing saved yet. Add a job on the left, or take a suggestion.</li>}
              {[...(data?.items ?? [])].reverse().map((i) => (
                <li key={i.id} className="flex items-start gap-3 rounded-lg border border-line bg-white/[0.02] px-3 py-2">
                  {i.kind === 'report' ? <BookOpen className="mt-0.5 size-3.5 shrink-0 text-dim" /> : <GitBranch className="mt-0.5 size-3.5 shrink-0 text-dim" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-bright">{i.title}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-dim">{i.project} · {i.kind} · {i.model} · added {timeAgo(i.created_at)}{i.tokens ? ` · ${fmtTokens(i.tokens)} tok` : ''}</div>
                    {i.error && <div className="mt-0.5 text-[10px] text-[#ff6b6b]">{i.error}</div>}
                  </div>
                  {i.status === 'done' && i.kind === 'report' && i.output && (
                    <button onClick={() => { try { localStorage.setItem('brainOpen', i.output!) } catch { /* ignore */ } onNavigate('brain') }}
                      className="shrink-0 rounded border border-cyan/40 px-1.5 py-0.5 font-mono text-[9px] text-cyan">Read report</button>
                  )}
                  {i.status === 'done' && i.kind === 'edit' && i.change_id && (
                    <button onClick={() => { try { localStorage.setItem('changeOpen', i.change_id!) } catch { /* ignore */ } onNavigate('changes') }}
                      className="shrink-0 rounded border border-cyan/40 px-1.5 py-0.5 font-mono text-[9px] text-cyan">Review change</button>
                  )}
                  <span className={`shrink-0 rounded border px-1.5 font-mono text-[9px] uppercase ${STATUS_STYLE[i.status] ?? ''}`}>{i.status}</span>
                  {i.status === 'queued' && (
                    <button onClick={() => call(`/api/queue/${i.id}`, 'DELETE')} title="Remove" className="shrink-0 text-dim hover:text-[#ff6b6b]"><Trash2 className="size-3.5" /></button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </main>
      </div>
    </div>
  )
}
