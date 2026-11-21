// History: past runs, newest first.
import { fmtTokens, timeAgo } from '../format'
import type { RunMeta } from '../types'
import { ModelPill, StatusBadge } from './bits'

export function RunsTable({ runs, onOpen }: { runs: RunMeta[]; onOpen: (id: string) => void }) {
  if (runs.length === 0) return <p className="px-1 text-sm text-slate-400">No runs yet.</p>
  return (
    <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/70">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            <th className="px-4 py-2.5">Status</th>
            <th className="px-2 py-2.5">Project</th>
            <th className="px-2 py-2.5">Task</th>
            <th className="px-2 py-2.5">Model</th>
            <th className="px-2 py-2.5 text-right">Tokens</th>
            <th className="px-4 py-2.5 text-right">When</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.run_id} onClick={() => onOpen(r.run_id)} className="cursor-pointer border-b border-slate-50 last:border-0 hover:bg-slate-50/80">
              <td className="px-4 py-2.5"><StatusBadge status={r.status} /></td>
              <td className="px-2 py-2.5 font-medium">{r.project}</td>
              <td className="max-w-md truncate px-2 py-2.5 text-slate-500">{r.prompt}</td>
              <td className="px-2 py-2.5"><ModelPill model={r.model} /></td>
              <td className="px-2 py-2.5 text-right tabular-nums text-slate-600">{fmtTokens(r.tokens_used)}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right text-slate-400">{timeAgo(r.started_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
