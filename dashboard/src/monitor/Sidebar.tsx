// The left sidebar (Orca-style): one place to jump between tabs, with a live dot on each
// (orange = needs you, green = Claude is working) so you don't have to open a tab to know.
import { Bot, Brain, House, LayoutGrid, MessageSquare, Network, SquareTerminal } from 'lucide-react'
import { usePolling } from '../api'
import { liveTabs, LOCAL, selectTab, state, useSelectedTab, type Tab as Chat } from './codeTabs'
import type { Page, Tab } from './TopBar'
import type { Overview } from './types'

const ITEMS: { id: Tab; label: string; icon: typeof Brain }[] = [
  { id: 'map', label: 'Map', icon: Network },
  { id: 'code', label: 'Code', icon: SquareTerminal },
  { id: 'home', label: 'Home', icon: LayoutGrid },
  { id: 'houses', label: 'Houses', icon: House },
  { id: 'ask', label: 'Ask', icon: MessageSquare },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'brain', label: 'Brain', icon: Brain },
]

const TAB_OF: Partial<Record<Page, Tab>> = { monitor: 'home' }

export function Sidebar({ view, onNavigate }: { view: Page; onNavigate: (p: Page) => void }) {
  const [overview] = usePolling(() => fetch('/api/monitor/overview').then((r) => r.json() as Promise<Overview>), 5000)
  const [chats] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Chat[]>) : Promise.resolve([] as Chat[])), 2000)
  const { list, names } = liveTabs(chats)
  const selected = useSelectedTab()
  const open = selected && list.some((c) => c.id === selected) ? selected : list[list.length - 1]?.id
  const active = TAB_OF[view] ?? view
  const needs = overview?.needs_you ?? []
  const houses = needs.filter((n) => /house/i.test(n.title)).length
    const badge: Partial<Record<Tab, { n?: number }>> = {
    home: { n: needs.length - houses || undefined },
    houses: { n: houses || undefined },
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
            <div key={id} className="flex flex-col gap-0.5">
            <button onClick={() => onNavigate(id)}
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition ${
                active === id ? 'bg-cyan/10 text-cyan' : 'text-dim hover:bg-white/5 hover:text-bright'}`}>
              <Icon className="size-4" />
              <span className="flex-1">{label}</span>
              {b?.n ? <span className="rounded-full bg-[#fb8a3c] px-1.5 text-[10px] font-semibold text-black">{b.n}</span> : null}
            </button>
              {id === 'code' && list.map((c) => {
                const st = state(c)
                return (
                  <button key={c.id} onClick={() => { selectTab(c.id); onNavigate('code') }} title={st.text}
                    className={`ml-5 flex items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-[12.5px] transition ${
                      active === 'code' && open === c.id ? 'bg-white/[0.07] text-bright' : 'text-dim hover:bg-white/5 hover:text-bright'}`}>
                    <span className={`size-2 shrink-0 rounded-full ${st.pulse ? 'animate-pulse' : ''}`} style={{ background: st.color }} />
                    <span className="truncate">{names[c.id]}</span>
                  </button>
                )
              })}
            </div>
          )
        })}
      </nav>
    </aside>
  )
}
