// The Monitor's practical panels: what needs you, your projects, sessions & agents, tokens, recent activity.
import { Activity, BellRing, FolderGit2, Gauge, GitBranch, Radio, RefreshCw, SquareTerminal } from 'lucide-react'
import type { ReactNode } from 'react'
import { useEffect as useEffectR, useState as useStateR } from 'react'
import { Loader2 as Spin, Newspaper, Play as PlayIcon } from 'lucide-react'
import { Markdown } from '../components/bits'
import { PlanBar } from './QueuePage'
import { ScheduleLine } from './ScheduleLine'
import { fmtTokens, timeAgo } from '../format'
import { ACTION_COLOR, actorColor } from './colors'
import type { Actor, Alert, Overview, ProjectRow } from './types'

export function Panel({ title, icon, right, children }: { title: string; icon: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel/80 p-3 backdrop-blur">
      <header className="mb-2.5 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">
        {icon}
        {title}
        <span className="ml-auto normal-case tracking-normal text-dim">{right}</span>
      </header>
      {children}
    </section>
  )
}

function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-1 overflow-hidden rounded-full bg-white/5">
      <div className="h-full rounded-full bg-cyan shadow-[0_0_8px_currentColor] transition-all duration-700" style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  )
}

export function OpenButton({ onClick, label = 'Open' }: { onClick: () => void; label?: string }) {
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick() }} title="Resume in Claude Code (opens Terminal)"
      className="flex shrink-0 items-center gap-1 rounded border border-cyan/40 px-1.5 py-0.5 font-mono text-[9px] text-cyan hover:bg-cyan/10">
      <SquareTerminal className="size-3" />{label}
    </button>
  )
}

// One click: Sonnet writes the handoff note, it's saved to the brain, and a fresh chat replaces the old one.
function HandoffButton({ sessionId }: { sessionId: string }) {
  const [busy, setBusy] = useStateR(false)
  return (
    <button disabled={busy} title="Write a handoff note to the brain, close this chat and start a fresh one that reads it (about one message of usage)"
      onClick={(e) => { e.stopPropagation(); setBusy(true); fetch(`/api/sessions/${sessionId}/handoff`, { method: 'POST' }).finally(() => setBusy(false)) }}
      className="flex shrink-0 items-center gap-1 rounded border border-[#fb923c]/50 px-1.5 py-0.5 font-mono text-[9px] text-[#fb923c] hover:bg-[#fb923c]/10 disabled:opacity-50">
      <RefreshCw className={`size-3 ${busy ? 'animate-spin' : ''}`} />Hand off
    </button>
  )
}

const LEVEL_STYLE: Record<Alert['level'], string> = {
  info: 'border-[#4ade80]/30 text-[#4ade80]',
  warn: 'border-[#fb923c]/30 text-[#fb923c]',
  error: 'border-[#ff6b6b]/40 text-[#ff6b6b]',
}

export function NeedsYouPanel({ items, onOpen, onChange, onQueue, onShowcase }: { items: Alert[]; onOpen: (sessionId: string) => void; onChange: (id: string) => void; onQueue: () => void; onShowcase: () => void }) {
  return (
    <Panel title="Needs you" icon={<BellRing className="size-3" />}
      right={items.length ? <span className="rounded-full bg-[#4ade80] px-1.5 font-mono text-[9px] text-black">{items.length}</span> : 'nothing'}>
      <div className="space-y-1.5">
        {items.length === 0 && <p className="text-xs text-dim">Nothing waiting on you.</p>}
        {items.slice(0, 5).map((it, i) => (
          <div key={i} className={`rounded-lg border bg-white/[0.02] px-2.5 py-1.5 ${LEVEL_STYLE[it.level]}`}>
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold">
              {it.title}
              <span className="ml-auto font-normal text-dim">{timeAgo(it.ts)}</span>
              {it.handoff && <HandoffButton sessionId={it.handoff} />}
              {it.open && <OpenButton onClick={() => onOpen(it.open!)} />}
              {it.change && <OpenButton label="Review" onClick={() => onChange(it.change!)} />}
              {it.queue && <OpenButton label="Queue" onClick={onQueue} />}
              {it.showcase && <OpenButton label="Draft" onClick={onShowcase} />}
            </div>
            <div className="truncate text-[11px] font-medium text-bright">{it.subject}</div>
            <div className="truncate text-[10px] text-dim">{it.detail}</div>
          </div>
        ))}
      </div>
    </Panel>
  )
}

export function ProjectsPanel({ rows, onReleaseCheck }: { rows: ProjectRow[]; onReleaseCheck: (name: string) => void }) {
  return (
    <Panel title="Projects" icon={<FolderGit2 className="size-3" />} right={`${rows.length}`}>
      <div className="space-y-1">
        {rows.map((p) => (
          <div key={p.name} className="group rounded-lg px-2 py-1.5 hover:bg-white/[0.03]">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-semibold text-bright">{p.name}</span>
              {p.open_sessions > 0 && (
                <span className="shrink-0 rounded bg-[#4ade80]/15 px-1 font-mono text-[9px] text-[#4ade80]">{p.open_sessions} open</span>
              )}
              {!!p.changes && (
                <span className="ml-auto shrink-0 rounded bg-[#ffb020]/15 px-1 font-mono text-[9px] text-[#ffb020]"
                  title="Files changed but not committed">{p.changes} uncommitted</span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-dim">
              {p.branch && <><GitBranch className="size-3 shrink-0" /><span className="truncate">{p.branch}</span></>}
              {!p.is_git && <span>no git</span>}
              <span className="ml-auto shrink-0">{p.last_activity ? `active ${timeAgo(p.last_activity)}` : p.last_commit_at ? `commit ${timeAgo(p.last_commit_at)}` : ''}</span>
            </div>
            {p.last_commit && <div className="truncate text-[10px] text-dim/70">↳ {p.last_commit}</div>}
            {p.is_git && (
              <button onClick={() => onReleaseCheck(p.name)} title="Before an App Store update: what to update besides the code (screenshots, listing, What's New)"
                className="mt-1 hidden rounded border border-line px-1.5 py-0.5 font-mono text-[9px] text-dim hover:border-cyan/40 hover:text-cyan group-hover:inline-block">
                Release check
              </button>
            )}
          </div>
        ))}
      </div>
    </Panel>
  )
}

const STATUS_STYLE: Record<string, string> = {
  working: 'text-[#4ade80] border-[#4ade80]/40',
  running: 'text-[#4ade80] border-[#4ade80]/40',
  waiting: 'text-[#ffb020] border-[#ffb020]/40',
  idle: 'text-dim border-white/15',
  done: 'text-dim border-white/15',
  over_budget: 'text-[#fb923c] border-[#fb923c]/40',
  error: 'text-[#ff6b6b] border-[#ff6b6b]/40',
  stopped: 'text-dim border-white/15',
  interrupted: 'text-dim border-white/15',
}
const KIND_LABEL = { session: 'Claude Code', chat: 'harness chat', agent: 'agent' } as const

export function ActorsPanel({ actors, selected, onSelect, onOpen }: {
  actors: Actor[]
  selected: string | null
  onSelect: (a: Actor) => void
  onOpen: (sessionId: string) => void
}) {
  return (
    <Panel title="Sessions & agents" icon={<Radio className="size-3" />} right={`${actors.length} · 24h`}>
      <div className="space-y-1.5">
        {actors.length === 0 && <p className="text-xs text-dim">Nothing in the last 24 hours.</p>}
        {actors.map((a) => {
          const color = actorColor(a.id)
          const live = a.status === 'working' || a.status === 'running'
          return (
            <div key={a.id} onClick={() => onSelect(a)} role="button"
              className={`cursor-pointer rounded-lg border bg-white/[0.02] py-2 pl-3 pr-2 transition hover:bg-white/[0.05] ${selected === a.id ? 'border-cyan/50' : 'border-line'}`}
              style={{ borderLeft: `2px solid ${color}`, boxShadow: live ? `inset 2px 0 12px -6px ${color}` : undefined }}>
              <div className="flex items-center gap-2">
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 6px ${color}` }} />
                <span className="truncate text-xs font-semibold text-bright">{a.label}</span>
                <span className={`ml-auto shrink-0 rounded border px-1.5 font-mono text-[9px] uppercase ${STATUS_STYLE[a.status] ?? 'text-dim border-white/15'}`}>
                  {a.status.replace('_', ' ')}
                </span>
              </div>
              <div className="mt-1 truncate text-[11px] text-dim">{a.last_action ?? a.last_prompt}</div>
              <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-dim">
                <span className="truncate">{KIND_LABEL[a.kind]} · {a.project}</span>
                <span className="ml-auto shrink-0">{a.reads + a.searches + a.writes} steps</span>
                <span className="shrink-0">{fmtTokens(a.tokens)}</span>
                {a.can_open && <OpenButton onClick={() => onOpen(a.id)} />}
              </div>
            </div>
          )
        })}
      </div>
    </Panel>
  )
}

export function BudgetPanel({ b, plan }: { b: Overview['budget']; plan?: Overview['plan'] }) {
  const max = Math.max(1, ...b.by_project.map(([, v]) => v))
  return (
    <Panel title="Usage" icon={<Gauge className="size-3" />} right="today">
      {plan?.week && (
        <div className="mb-3 space-y-2 border-b border-line pb-3">
          <PlanBar label="Plan · this week" w={plan.week} />
          {plan.five_hour && <PlanBar label="Plan · 5 hours" w={plan.five_hour} />}
        </div>
      )}
      <div className="flex items-baseline gap-3">
        <div>
          <div className="font-mono text-xl font-semibold text-bright">{fmtTokens(b.today_new)}</div>
          <div className="text-[9px] uppercase tracking-wider text-dim" title="Tokens read or written fresh. The best rough guide to how much of your plan you're using.">new</div>
        </div>
        <div>
          <div className="font-mono text-sm text-dim">{fmtTokens(b.today)}</div>
          <div className="text-[9px] uppercase tracking-wider text-dim/70" title="Includes re-reading the conversation from cache every turn (much cheaper).">incl. cache re-reads</div>
        </div>
      </div>
      {b.lifetime != null && (
        <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-line pt-2.5">
          {([['Last 7 days', b.week_new, b.week], ['Lifetime', b.lifetime_new, b.lifetime]] as const).map(([label, n, t]) => (
            <div key={label}>
              <div className="text-[9px] uppercase tracking-wider text-dim">{label}</div>
              <div className="font-mono text-sm font-semibold text-bright">{fmtTokens(n)} <span className="text-[10px] font-normal text-dim">new</span></div>
              <div className="font-mono text-[10px] text-dim/70">{fmtTokens(t)} incl. cache</div>
            </div>
          ))}
          <div className="col-span-2 text-[9px] text-dim/70">
            Since {b.since ? new Date(b.since).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '–'} · Claude Code + harness on this Mac (claude.ai chats not included)
          </div>
        </div>
      )}
      <div className="mt-2.5 space-y-1">
        {b.by_project.slice(0, 5).map(([name, v]) => (
          <div key={name} className="grid grid-cols-[96px_1fr_40px] items-center gap-2 text-[10px]">
            <span className="truncate text-dim">{name}</span>
            <Bar pct={(v / max) * 100} />
            <span className="text-right font-mono text-dim">{fmtTokens(v)}</span>
          </div>
        ))}
      </div>
    </Panel>
  )
}

export function LanesPanel({ lanes, actors }: { lanes: Overview['lanes']; actors: Actor[] }) {
  const now = Date.now()
  const span = 30 * 60 * 1000
  const ids = [...new Set(lanes.map((l) => l.actor))].slice(0, 6)
  const labelOf = new Map(actors.map((a) => [a.id, a.label]))
  return (
    <Panel title="Activity · last 30 min" icon={<Activity className="size-3" />}>
      {ids.length === 0 ? <p className="text-xs text-dim">No activity in the last 30 minutes.</p> : (
        <div className="space-y-1.5">
          {ids.map((id) => (
            <div key={id} className="grid grid-cols-[80px_1fr] items-center gap-2">
              <span className="truncate text-[10px]" style={{ color: actorColor(id) }}>{labelOf.get(id) ?? 'run'}</span>
              <div className="relative h-3 rounded bg-white/[0.03]">
                {lanes.filter((l) => l.actor === id).map((l, i) => {
                  const x = 100 - ((now - new Date(l.ts).getTime()) / span) * 100
                  return <span key={i} className="absolute top-0.5 h-2 w-[2px] rounded-full"
                    style={{ left: `${Math.max(0, Math.min(99.5, x))}%`, background: ACTION_COLOR[l.action], boxShadow: `0 0 4px ${ACTION_COLOR[l.action]}` }} />
                })}
              </div>
            </div>
          ))}
          <div className="grid grid-cols-[80px_1fr] font-mono text-[9px] text-dim/70">
            <span />
            <div className="flex justify-between"><span>-30m</span><span>-20m</span><span>-10m</span><span>now</span></div>
          </div>
        </div>
      )}
    </Panel>
  )
}

// ---- Daily review ----

interface ReviewState { date: string; note: string | null; content: string | null; running?: boolean; last_run?: { tokens_used?: number } | null }

function topSection(md: string): string {
  const m = md.match(/##[^\n]*Top 3[^\n]*\n([\s\S]*?)(?=\n## |$)/i)
  return (m ? m[1] : md.split('\n').slice(0, 8).join('\n')).trim()
}

export function ReviewPanel({ onOpenNote }: { onOpenNote: (note: string) => void }) {
  const [state, setState] = useStateR<ReviewState | null>(null)
  const [error, setError] = useStateR<string | null>(null)
  const load = () => fetch('/api/review').then((r) => r.json()).then(setState).catch(() => {})
  useEffectR(() => { load(); const id = setInterval(load, 4000); return () => clearInterval(id) }, [])

  async function run() {
    setError(null)
    const res = await fetch('/api/review', { method: 'POST' })
    if (!res.ok) setError((await res.json().catch(() => ({}))).detail ?? 'Could not start the review')
    load()
  }

  const running = state?.running
  return (
    <Panel title="Daily review" icon={<Newspaper className="size-3" />}
      right={state?.content ? 'today' : undefined}>
      {running ? (
        <div className="flex items-center gap-2 text-xs text-dim"><Spin className="size-3.5 animate-spin text-cyan" /> Writing today's review… (projects, sessions, Gmail)</div>
      ) : state?.content ? (
        <>
          <div className="text-bright [&_.md]:text-[12px]"><Markdown text={topSection(state.content)} /></div>
          <div className="mt-2 flex items-center gap-2">
            <button onClick={() => state.note && onOpenNote(state.note)} className="rounded border border-cyan/40 px-2 py-0.5 font-mono text-[10px] text-cyan hover:bg-cyan/10">Read full review</button>
            <button onClick={run} className="flex items-center gap-1 rounded border border-line px-2 py-0.5 font-mono text-[10px] text-dim hover:text-bright"><PlayIcon className="size-3" />Run again</button>
            {state.last_run?.tokens_used != null && <span className="ml-auto font-mono text-[9px] text-dim/70">{fmtTokens(state.last_run.tokens_used)} tok</span>}
          </div>
        </>
      ) : (
        <button onClick={run} className="flex w-full items-center justify-center gap-2 rounded-lg border border-cyan/40 py-2 text-xs font-semibold text-cyan hover:bg-cyan/10">
          <PlayIcon className="size-3.5" /> Run today's review
        </button>
      )}
      {error && <p className="mt-1.5 text-[11px] text-[#ff6b6b]">{error}</p>}
      <ScheduleLine job="daily_review" />
    </Panel>
  )
}
