// Left side: navigation and your projects.
import { Brain, History, LayoutDashboard, Network, ShieldCheck } from 'lucide-react'
import { timeAgo } from '../format'
import type { Project } from '../types'

export type View = 'monitor' | 'ask' | 'agents' | 'history' | 'brain' | 'changes' | 'queue' | 'showcase'

const NAV: { id: View; label: string; icon: typeof Brain; soon?: string }[] = [
  { id: 'monitor', label: 'Monitor', icon: Network },
  { id: 'agents', label: 'Agents', icon: LayoutDashboard },
  { id: 'history', label: 'History', icon: History },
  { id: 'brain', label: 'Brain', icon: Brain },
]

const AVATAR_COLORS = ['bg-brand-100 text-brand-800', 'bg-orange-100 text-orange-700', 'bg-sky-100 text-sky-700',
  'bg-violet-100 text-violet-700', 'bg-rose-100 text-rose-700', 'bg-amber-100 text-amber-800']

export function Sidebar({ view, setView, projects, selected, onSelectProject }: {
  view: View
  setView: (v: View) => void
  projects: Project[]
  selected: string
  onSelectProject: (name: string) => void
}) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200/70 bg-white/70 backdrop-blur">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <img src="/icon.svg" alt="" className="size-8" />
        <div>
          <div className="text-sm font-bold tracking-tight">Harness</div>
          <div className="text-[11px] text-slate-400">control center</div>
        </div>
      </div>

      <nav className="space-y-0.5 px-3">
        {NAV.map(({ id, label, icon: Icon, soon }) => (
          <button
            key={id}
            onClick={() => setView(id)}
            className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition ${
              view === id ? 'bg-brand-50 text-brand-800' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Icon className="size-4" /> {label}
            {soon && <span className="ml-auto rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-400">{soon}</span>}
          </button>
        ))}
      </nav>

      <div className="mt-6 px-5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Projects <span className="text-slate-300">{projects.length}</span>
      </div>
      <ul className="mt-2 flex-1 space-y-0.5 overflow-y-auto px-3 pb-3">
        {projects.map((p, i) => (
          <li key={p.name}>
            <button
              onClick={() => onSelectProject(p.name)}
              className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition ${
                selected === p.name ? 'bg-slate-100' : 'hover:bg-slate-50'
              }`}
            >
              <span className={`grid size-7 shrink-0 place-items-center rounded-lg text-xs font-bold ${AVATAR_COLORS[i % AVATAR_COLORS.length]}`}>
                {p.name[0].toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-slate-700">{p.name}</span>
                <span className="block text-[11px] text-slate-400">
                  {p.last_run ? `ran ${timeAgo(p.last_run)}` : 'no runs yet'}
                  {!p.has_note && ' · no brain note'}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="flex items-center gap-2 border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400">
        <ShieldCheck className="size-3.5 text-brand-600" /> Local only · read-only agents
      </div>
    </aside>
  )
}
