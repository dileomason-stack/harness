// Every READ / SEARCH / WRITE / LOAD by every chat and agent, newest first.
import { BookOpen, Download, FilePen, Globe, ScrollText, Search, Terminal, Wrench } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ACTION_COLOR, actorColor } from './colors'
import type { Action, LogEntry } from './types'

const ACTION_ICON: Record<Action, typeof Search> = {
  READ: BookOpen, SEARCH: Search, WRITE: FilePen, LOAD: Download, RUN: Terminal, WEB: Globe, TOOL: Wrench,
}
const ACTIONS: (Action | 'ALL')[] = ['ALL', 'READ', 'SEARCH', 'WRITE', 'LOAD']

function splitTarget(target: string): [string, string] {
  const i = target.lastIndexOf('/')
  return i > 0 && !target.includes('  in ') ? [target.slice(i + 1), target.slice(0, i)] : [target, '']
}

export function AccessLog({ entries, fresh, actor, setActor }: {
  entries: LogEntry[]
  fresh: Set<string>
  actor: string | null
  setActor: (id: string | null) => void
}) {
  const [action, setAction] = useState<Action | 'ALL'>('ALL')
  const [query, setQuery] = useState('')

  const actors = useMemo(() => {
    const m = new Map<string, { label: string; count: number }>()
    for (const e of entries) {
      const a = m.get(e.actor) ?? { label: e.actor_label, count: 0 }
      a.count++
      m.set(e.actor, a)
    }
    return [...m.entries()].sort((a, b) => b[1].count - a[1].count)
  }, [entries])

  const shown = useMemo(() => [...entries].reverse().filter((e) =>
    (!actor || e.actor === actor) && (action === 'ALL' || e.action === action) &&
    (!query || e.target.toLowerCase().includes(query.toLowerCase()) || e.project.toLowerCase().includes(query.toLowerCase())),
  ), [entries, actor, action, query])

  let lastDay = ''
  return (
    <section className="flex h-full flex-col rounded-xl border border-line bg-panel/80 backdrop-blur">
      <header className="space-y-2 border-b border-line p-3">
        <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">
          <ScrollText className="size-3" /> Access log
          <span className="ml-auto normal-case tracking-normal text-dim">{entries.length} events · 24h</span>
        </div>
        <div className="flex flex-wrap gap-1">
          <button onClick={() => setActor(null)}
            className={`rounded-full border px-2 py-0.5 text-[10px] ${!actor ? 'border-cyan/60 text-cyan' : 'border-line text-dim hover:text-bright'}`}>
            All agents
          </button>
          {actors.slice(0, 7).map(([id, a]) => (
            <button key={id} onClick={() => setActor(actor === id ? null : id)}
              className={`flex max-w-36 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${actor === id ? 'border-white/40 text-bright' : 'border-line text-dim hover:text-bright'}`}>
              <span className="size-1.5 shrink-0 rounded-full" style={{ background: actorColor(id) }} />
              <span className="truncate">{a.label}</span>
              <span className="font-mono opacity-60">{a.count}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {ACTIONS.map((a) => (
            <button key={a} onClick={() => setAction(a)}
              className={`rounded-md px-2 py-0.5 font-mono text-[10px] ${action === a ? 'bg-white/10 text-bright' : 'text-dim hover:text-bright'}`}
              style={action === a && a !== 'ALL' ? { color: ACTION_COLOR[a] } : undefined}>
              {a}
            </button>
          ))}
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by file or project…"
            className="ml-auto w-40 rounded-md border border-line bg-black/30 px-2 py-0.5 text-[11px] text-bright placeholder:text-dim/70 focus:border-cyan/50 focus:outline-none" />
        </div>
      </header>

      <ol className="flex-1 overflow-y-auto px-2 py-1">
        {shown.length === 0 && <li className="p-3 text-xs text-dim">No matching events.</li>}
        {shown.map((e) => {
          const d = new Date(e.ts)
          const day = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
          const header = day !== lastDay ? (lastDay = day) : null
          const Icon = ACTION_ICON[e.action] ?? Wrench
          // Only file actions split into file name + folder; commands and searches show as-is.
          const [name, folder] = ['READ', 'WRITE', 'LOAD'].includes(e.action) ? splitTarget(e.target) : [e.target, '']
          const color = actorColor(e.actor)
          return (
            <li key={e.id}>
              {header && <div className="px-1 pb-1 pt-2 font-mono text-[9px] uppercase tracking-[0.2em] text-dim/70">{header}</div>}
              <div className={`grid grid-cols-[58px_92px_62px_1fr] items-start gap-2 rounded-md px-1.5 py-1.5 text-[11px] ${fresh.has(e.id) ? 'log-fresh' : ''}`}
                style={{ borderLeft: `2px solid ${color}` }}>
                <span className="font-mono text-dim">{d.toLocaleTimeString(undefined, { hour12: false })}</span>
                <span className="flex min-w-0 items-center gap-1">
                  <span className="size-1.5 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 5px ${color}` }} />
                  <span className="truncate" style={{ color }}>{e.actor_label}</span>
                </span>
                <span className="flex items-center gap-1 font-mono text-[10px] font-semibold" style={{ color: ACTION_COLOR[e.action] }}>
                  <Icon className="size-3" />{e.action}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium text-bright">{name}</span>
                  <span className="block truncate text-[10px] text-dim">{folder ? `${e.project} / ${folder}` : e.project}</span>
                </span>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
