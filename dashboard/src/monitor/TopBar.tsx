// The top bar on every page: 6 tabs, the command bar, notifications.
import { Bell, BellOff, Bot, Brain, Home, House, MessageSquare, SquareTerminal } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { CommandBar } from './CommandBar'

// The 4 tabs, plus 'map' (the 3D view, opened from Home). The old page names still work as links:
// they open the matching agent on the Agents tab (see App.tsx).
export type Tab = 'home' | 'houses' | 'code' | 'ask' | 'agents' | 'brain'
export type Page = Tab | 'map' | 'monitor' | 'changes' | 'queue' | 'showcase' | 'history'

const TABS: { id: Tab; label: string; icon: typeof Brain }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'houses', label: 'Houses', icon: House },
  { id: 'code', label: 'Code', icon: SquareTerminal },
  { id: 'ask', label: 'Ask', icon: MessageSquare },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'brain', label: 'Brain', icon: Brain },
]

/** Open one agent on the Agents tab (works from any page). */
export function openAgent(id: string, onNavigate: (p: Page) => void) {
  try { localStorage.setItem('agentOpen', id) } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('harness:open-agent', { detail: id }))
  onNavigate('agents')
}

export function TopBar({ active, subtitle, onNavigate, children }: {
  active: Page
  subtitle?: string
  onNavigate: (p: Page) => void
  children?: ReactNode
}) {
  // Mac notifications when Claude finishes (sessions and harness jobs)
  const [notify, setNotify] = useState<boolean | null>(null)
  useEffect(() => { fetch('/api/notify').then((r) => r.json()).then((d) => setNotify(d.enabled)).catch(() => {}) }, [])
  const toggle = () => fetch(`/api/notify?on=${!notify}`, { method: 'POST' }).then((r) => r.json()).then((d) => setNotify(d.enabled))
  return (
    <header className="flex h-11 shrink-0 items-center gap-4 border-b border-line px-4">
      <div className="flex items-center gap-2">
        <img src="/icon.svg" alt="" className="size-5" />
        <span className="font-mono text-xs font-bold tracking-[0.25em] text-bright">HARNESS</span>
        <span className="flex items-center gap-1 rounded border border-[#4ade80]/40 px-1.5 font-mono text-[9px] text-[#4ade80]">
          <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-[#4ade80] opacity-75" /><span className="relative size-1.5 rounded-full bg-[#4ade80]" /></span>
          LIVE
        </span>
      </div>
      <nav className="flex items-center gap-1">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => onNavigate(id)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-[13px] font-medium transition ${
              active === id ? 'bg-cyan/10 text-cyan' : 'text-dim hover:text-bright'}`}>
            <Icon className="size-3.5" />{label}
          </button>
        ))}
      </nav>
      <div className="flex min-w-[240px] flex-1 justify-center"><CommandBar onNavigate={onNavigate} /></div>
      <div className="flex items-center gap-4 font-mono text-[11px] text-dim">
        {children}
        {notify !== null && (
          <button onClick={toggle} title={notify ? 'Mac notifications on: a ping when Claude finishes' : 'Mac notifications off'}
            className={`rounded-md border px-1.5 py-0.5 ${notify ? 'border-cyan/40 text-cyan' : 'border-line text-dim hover:text-bright'}`}>
            {notify ? <Bell className="size-3.5" /> : <BellOff className="size-3.5" />}
          </button>
        )}
      </div>
    </header>
  )
}
