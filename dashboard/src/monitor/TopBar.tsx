// The dark top bar shared by Monitor, Ask and Brain.
import { Bell, BellOff, Brain, GitBranch, History, Hourglass, LayoutDashboard, Megaphone, MessageSquare, Network } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { CommandBar } from './CommandBar'

export type Page = 'monitor' | 'ask' | 'brain' | 'changes' | 'queue' | 'showcase' | 'agents' | 'history'

const TABS: { id: Page; label: string; icon: typeof Brain }[] = [
  { id: 'monitor', label: 'Monitor', icon: Network },
  { id: 'ask', label: 'Ask', icon: MessageSquare },
  { id: 'brain', label: 'Brain', icon: Brain },
  { id: 'changes', label: 'Changes', icon: GitBranch },
  { id: 'queue', label: 'Queue', icon: Hourglass },
  { id: 'showcase', label: 'Showcase', icon: Megaphone },
  { id: 'agents', label: 'Agents', icon: LayoutDashboard },
  { id: 'history', label: 'History', icon: History },
]

export function TopBar({ active, subtitle, onNavigate, children }: {
  active: Page
  subtitle: string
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
        <span className="hidden font-mono text-[10px] tracking-[0.2em] text-dim 2xl:inline">// {subtitle}</span>
        <span className="flex items-center gap-1 rounded border border-[#4ade80]/40 px-1.5 font-mono text-[9px] text-[#4ade80]">
          <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-[#4ade80] opacity-75" /><span className="relative size-1.5 rounded-full bg-[#4ade80]" /></span>
          LIVE
        </span>
      </div>
      <nav className="flex items-center gap-1">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => onNavigate(id)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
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
