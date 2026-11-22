// The left column of the Monitor: system, chats & agents, alerts, budget, brain vitals, activity lanes.
import { Activity, AlertTriangle, Bell, Brain, Cpu, Gauge, Radio } from 'lucide-react'
import type { ReactNode } from 'react'
import { fmtTokens, timeAgo } from '../format'
import { ACTION_COLOR, actorColor } from './colors'
import type { Actor, Alert, Overview } from './types'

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

function Bar({ pct, color = 'bg-cyan' }: { pct: number; color?: string }) {
  return (
    <div className="h-1 overflow-hidden rounded-full bg-white/5">
      <div className={`h-full rounded-full ${color} shadow-[0_0_8px_currentColor] transition-all duration-700`} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  )
}

function Spark({ data }: { data: number[] }) {
  if (data.length < 2) return null
  const w = 120, h = 28
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - (v / 100) * h}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-7 w-full" preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke="#3ee8ff" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function SystemPanel({ s }: { s: Overview['system'] }) {
  return (
    <Panel title="System" icon={<Cpu className="size-3" />}>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-white/[0.03] p-2">
          <div className="text-[10px] text-dim">CPU</div>
          <div className="font-mono text-lg font-semibold text-bright">{s.cpu.toFixed(0)}%</div>
          <Spark data={s.cpu_history} />
        </div>
        <div className="rounded-lg bg-white/[0.03] p-2">
          <div className="text-[10px] text-dim">Memory</div>
          <div className="font-mono text-lg font-semibold text-bright">{s.ram_used_gb} <span className="text-xs text-dim">/ {s.ram_total_gb} GB</span></div>
          <div className="mt-3"><Bar pct={s.ram_percent} /></div>
        </div>
      </div>
    </Panel>
  )
}

const STATUS_STYLE: Record<string, string> = {
  working: 'text-[#4ade80] border-[#4ade80]/40',
  running: 'text-[#4ade80] border-[#4ade80]/40',
  waiting: 'text-[#ffb020] border-[#ffb020]/40',
  done: 'text-dim border-white/15',
  over_budget: 'text-[#fb923c] border-[#fb923c]/40',
  error: 'text-[#ff6b6b] border-[#ff6b6b]/40',
  stopped: 'text-dim border-white/15',
  interrupted: 'text-dim border-white/15',
}

export function ActorsPanel({ actors, onOpen }: { actors: Actor[]; onOpen: (a: Actor) => void }) {
  return (
    <Panel title="Chats & agents" icon={<Radio className="size-3" />} right={`${actors.length} · 24h`}>
      <div className="space-y-1.5">
        {actors.length === 0 && <p className="text-xs text-dim">Nothing in the last 24 hours.</p>}
        {actors.map((a) => {
          const color = actorColor(a.id)
          const live = a.status === 'working' || a.status === 'running'
          return (
            <button key={a.id} onClick={() => onOpen(a)}
              className="block w-full rounded-lg border border-line bg-white/[0.02] py-2 pl-3 pr-2 text-left transition hover:bg-white/[0.05]"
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
                <span className="truncate">{a.project}</span>
                <span className="ml-auto shrink-0">{a.reads + a.searches + a.writes} steps</span>
                <span className="shrink-0">{fmtTokens(a.tokens)}</span>
                <span className="shrink-0 text-dim/70">{timeAgo(a.last_at)}</span>
              </div>
            </button>
          )
        })}
      </div>
    </Panel>
  )
}

const ALERT_STYLE: Record<Alert['level'], string> = {
  info: 'border-[#ffb020]/30 text-[#ffb020]',
  warn: 'border-[#fb923c]/30 text-[#fb923c]',
  error: 'border-[#ff6b6b]/40 text-[#ff6b6b]',
}

export function AlertsPanel({ alerts }: { alerts: Alert[] }) {
  return (
    <Panel title="Alerts" icon={<Bell className="size-3" />}
      right={alerts.length ? <span className="rounded-full bg-[#ff6b6b] px-1.5 font-mono text-[9px] text-black">{alerts.length}</span> : 'clear'}>
      <div className="space-y-1.5">
        {alerts.length === 0 && <p className="text-xs text-dim">All quiet.</p>}
        {alerts.slice(0, 5).map((al, i) => (
          <div key={i} className={`rounded-lg border bg-white/[0.02] px-2.5 py-1.5 ${ALERT_STYLE[al.level]}`}>
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold">
              <AlertTriangle className="size-3" />{al.title}
              <span className="ml-auto font-normal text-dim">{timeAgo(al.ts)}</span>
            </div>
            <div className="truncate text-[11px] font-medium text-bright">{al.subject}</div>
            <div className="truncate text-[10px] text-dim">{al.detail}</div>
          </div>
        ))}
      </div>
    </Panel>
  )
}

export function BudgetPanel({ b }: { b: Overview['budget'] }) {
  const max = Math.max(1, ...b.by_project.map(([, v]) => v))
  return (
    <Panel title="Token budget · today" icon={<Gauge className="size-3" />}>
      <div className="font-mono text-xl font-semibold text-bright">~{fmtTokens(b.today)}
        <span className="text-xs font-normal text-dim"> / {fmtTokens(b.daily)} soft limit</span>
      </div>
      <div className="mb-2.5 mt-1.5"><Bar pct={(b.today / b.daily) * 100} color={b.today > b.daily * 0.8 ? 'bg-[#fb923c]' : 'bg-cyan'} /></div>
      <div className="space-y-1">
        {b.by_project.slice(0, 5).map(([name, v]) => (
          <div key={name} className="grid grid-cols-[90px_1fr_40px] items-center gap-2 text-[10px]">
            <span className="truncate text-dim">{name}</span>
            <Bar pct={(v / max) * 100} />
            <span className="text-right font-mono text-dim">{fmtTokens(v)}</span>
          </div>
        ))}
      </div>
    </Panel>
  )
}

export function VitalsPanel({ v, files }: { v: Overview['vitals']; files: number }) {
  const cells: [string, number | string][] = [['notes', v.notes], ['links', v.links], ['files mapped', files],
    ['projects', v.projects], ['chats', v.chats], ['events 24h', v.events_24h]]
  return (
    <Panel title="Brain vitals" icon={<Brain className="size-3" />} right={v.unlinked ? `${v.unlinked} unlinked` : undefined}>
      <div className="grid grid-cols-3 gap-2">
        {cells.map(([k, val]) => (
          <div key={k}>
            <div className="font-mono text-base font-semibold text-bright">{typeof val === 'number' ? val.toLocaleString() : val}</div>
            <div className="text-[9px] uppercase tracking-wider text-dim">{k}</div>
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
            <div key={id} className="grid grid-cols-[70px_1fr] items-center gap-2">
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
          <div className="grid grid-cols-[70px_1fr] font-mono text-[9px] text-dim/70">
            <span />
            <div className="flex justify-between"><span>-30m</span><span>-20m</span><span>-10m</span><span>now</span></div>
          </div>
        </div>
      )}
    </Panel>
  )
}
