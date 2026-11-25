// The left sidebar (Orca-style): one place to jump between tabs, with a live dot on each
// (orange = needs you, green = Claude is working) so you don't have to open a tab to know.
import { Bot, Brain, House, LayoutGrid, MessageSquare, SquareTerminal } from 'lucide-react'
import { usePolling } from '../api'
import type { Page, Tab } from './TopBar'
import type { Overview } from './types'

const ITEMS: { id: Tab; label: string; icon: typeof Brain }[] = [
  { id: 'code', label: 'Code', icon: SquareTerminal },
  { id: 'home', label: 'Home', icon: LayoutGrid },
  { id: 'houses', label: 'Houses', icon: House },
  { id: 'ask', label: 'Ask', icon: MessageSquare },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'brain', label: 'Brain', icon: Brain },
]

const TAB_OF: Partial<Record<Page, Tab>> = { map: 'home', monitor: 'home' }

export function Sidebar({ view, onNavigate }: { view: Page; onNavigate: (p: Page) => void }) {
  const [overview] = usePolling(() => fetch('/api/monitor/overview').then((r) => r.json() as Promise<Overview>), 5000)
  const active = TAB_OF[view] ?? view
  const needs = overview?.needs_you ?? []
  const houses = needs.filter((n) => /house/i.test(n.title)).length
  const working = (overview?.actors ?? []).filter((a) => a.status === 'working' || a.status === 'running').length
  const badge: Partial<Record<Tab, { n?: number; live?: boolean }>> = {
    home: { n: needs.length - houses || undefined },
    houses: { n: houses || undefined },
    code: { live: working > 0 },
  }
  return (
    <aside className="monitor flex w-[188px] shrink-0 flex-col border-r border-line bg-void py-3">
      <div className="mb-4 flex items-center gap-2 px-4">
        <img src="/icon.svg" alt="" className="size-5" />
        <span className="font-mono text-xs font-bold tracking-[0.25em] text-bright">HARNESS</span>
      </div>
      <nav className="flex flex-col gap-0.5 px-2">
        {ITEMS.map(({ id, label, icon: Icon }) => {
          const b = badge[id]
          return (
            <button key={id} onClick={() => onNavigate(id)}
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition ${
                active === id ? 'bg-cyan/10 text-cyan' : 'text-dim hover:bg-white/5 hover:text-bright'}`}>
              <Icon className="size-4" />
              <span className="flex-1">{label}</span>
              {b?.n ? <span className="rounded-full bg-[#fb8a3c] px-1.5 text-[10px] font-semibold text-black">{b.n}</span> : null}
              {b?.live ? (
                <span className="relative flex size-1.5" title="Claude is working">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#4ade80] opacity-75" />
                  <span className="relative size-1.5 rounded-full bg-[#4ade80]" />
                </span>
              ) : null}
            </button>
          )
        })}
      </nav>
    </aside>
  )
}
