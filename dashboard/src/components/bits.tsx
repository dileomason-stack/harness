// Small shared pieces: status badge, token meter, markdown, tool icons.
import { FilePen, FileText, FolderSearch, Globe, Search, Terminal, Wrench } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { fmtTokens } from '../format'
import type { RunStatus } from '../types'

const STATUS: Record<RunStatus, { label: string; dot: string; chip: string }> = {
  running: { label: 'Running', dot: 'bg-brand-500', chip: 'bg-brand-50 text-brand-700 ring-brand-200' },
  done: { label: 'Done', dot: 'bg-slate-400', chip: 'bg-slate-50 text-slate-600 ring-slate-200' },
  error: { label: 'Error', dot: 'bg-red-500', chip: 'bg-red-50 text-red-700 ring-red-200' },
  stopped: { label: 'Stopped', dot: 'bg-slate-500', chip: 'bg-slate-100 text-slate-700 ring-slate-300' },
  over_budget: { label: 'Over budget', dot: 'bg-accent-500', chip: 'bg-accent-50 text-accent-600 ring-orange-200' },
  interrupted: { label: 'Interrupted', dot: 'bg-slate-400', chip: 'bg-slate-50 text-slate-500 ring-slate-200' },
}

export function StatusBadge({ status }: { status: RunStatus }) {
  const s = STATUS[status] ?? STATUS.done
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${s.chip}`}>
      <span className="relative flex size-1.5">
        {status === 'running' && <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${s.dot}`} />}
        <span className={`relative inline-flex size-1.5 rounded-full ${s.dot}`} />
      </span>
      {s.label}
    </span>
  )
}

export function TokenMeter({ used, budget, live }: { used: number; budget: number; live?: boolean }) {
  const pct = Math.min(100, (used / Math.max(budget, 1)) * 100)
  const color = pct > 85 ? 'bg-red-500' : pct > 60 ? 'bg-accent-500' : 'bg-brand-500'
  return (
    <div>
      <div className="mb-1 flex justify-between text-[11px] text-slate-500">
        <span>Tokens</span>
        <span className="tabular-nums">
          <span className="font-semibold text-slate-700">{fmtTokens(used)}</span> / {fmtTokens(budget)}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className={`relative h-full rounded-full transition-all duration-500 ${color}`} style={{ width: `${pct}%` }}>
          {live && <div className="sheen absolute inset-0" />}
        </div>
      </div>
    </div>
  )
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  )
}

export function ToolIcon({ name, className = 'size-3.5' }: { name: string; className?: string }) {
  const Icon =
    name === 'Read' ? FileText
    : name === 'Grep' ? Search
    : name === 'Glob' ? FolderSearch
    : name === 'Bash' ? Terminal
    : name === 'Edit' || name === 'Write' ? FilePen
    : name.startsWith('Web') ? Globe
    : Wrench
  return <Icon className={className} />
}

export function ModelPill({ model }: { model: string }) {
  const style =
    model === 'opus' ? 'bg-violet-50 text-violet-700 ring-violet-200'
    : model === 'haiku' ? 'bg-sky-50 text-sky-700 ring-sky-200'
    : 'bg-amber-50 text-amber-700 ring-amber-200'
  return <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold capitalize ring-1 ${style}`}>{model}</span>
}
