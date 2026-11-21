// Everything an agent did, step by step: what it said, which tools it used, how it ended.
import { AlertTriangle, Bot, Check, CircleSlash, Loader2, Sparkles, X } from 'lucide-react'
import { fmtDuration, fmtTokens, shortPath } from '../format'
import type { Item } from '../types'
import { Markdown, ToolIcon } from './bits'

export function Timeline({ items, compact = false }: { items: Item[]; compact?: boolean }) {
  const meta = items.find((i) => i.kind === 'meta')?.meta
  const toolState: Record<string, boolean> = {}
  let running = true
  for (const i of items) {
    if (i.kind === 'tool_result') toolState[i.id] = i.error
    if (i.kind === 'end') running = false
  }

  // In the full view the final answer is shown above the steps, so don't repeat it here.
  const answer = items.find((i) => i.kind === 'result')?.text
  const visible = items.filter((i) =>
    ['text', 'tool', 'over_budget', 'result', 'end', 'init'].includes(i.kind) &&
    !(!compact && i.kind === 'text' && answer && i.text === answer.trim()))
  const shown = compact ? visible.filter((i) => i.kind === 'text' || i.kind === 'tool').slice(-5) : visible

  return (
    <ol className="space-y-2">
      {shown.map((item, idx) => {
        const key = `${item.kind}-${idx}`
        switch (item.kind) {
          case 'init':
            return (
              <li key={key} className="rise flex items-center gap-2 text-xs text-slate-400">
                <Sparkles className="size-3.5" /> Started · tools: {item.tools.join(', ')}
              </li>
            )
          case 'text':
            return (
              <li key={key} className="rise flex gap-2.5">
                <div className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700">
                  <Bot className="size-3.5" />
                </div>
                <div className={compact ? 'line-clamp-3 text-sm text-slate-700' : 'min-w-0 flex-1'}>
                  {compact ? item.text : <Markdown text={item.text} />}
                </div>
              </li>
            )
          case 'tool': {
            const err = toolState[item.id]
            const finished = item.id in toolState
            return (
              <li key={key} className="rise flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs ring-1 ring-slate-100">
                <span className="text-slate-500"><ToolIcon name={item.name} /></span>
                <span className="font-semibold text-slate-700">{item.name}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-500">
                  {shortPath(item.detail, meta?.project_path)}
                </span>
                {finished ? (
                  err ? <X className="size-3.5 text-red-500" /> : <Check className="size-3.5 text-brand-600" />
                ) : running ? (
                  <Loader2 className="size-3.5 animate-spin text-slate-400" />
                ) : null}
              </li>
            )
          }
          case 'over_budget':
            return (
              <li key={key} className="rise flex items-center gap-2 rounded-lg bg-accent-50 px-3 py-2 text-xs font-medium text-accent-600 ring-1 ring-orange-200">
                <AlertTriangle className="size-4" />
                Stopped at {fmtTokens(item.used)} tokens, over the {fmtTokens(item.budget)} budget.
              </li>
            )
          case 'result':
            return (
              <li key={key} className="rise flex flex-wrap gap-x-4 gap-y-1 rounded-xl bg-brand-50/60 px-3 py-2 text-xs text-brand-800 ring-1 ring-brand-100">
                <span className="font-semibold">{item.ok ? 'Finished' : `Ended: ${item.subtype}`}</span>
                <span>{item.turns} turns</span>
                <span>{fmtDuration(item.duration_ms)}</span>
                <span>{fmtTokens(item.tokens_in)} in · {fmtTokens(item.tokens_out)} out</span>
                {item.usd != null && <span className="text-brand-700/70">~${item.usd.toFixed(3)} API-equivalent</span>}
              </li>
            )
          case 'end':
            return item.status === 'done' || item.status === 'over_budget' ? null : (
              <li key={key} className="rise flex items-center gap-2 text-xs text-slate-500">
                <CircleSlash className="size-3.5" /> Run {item.status}.
              </li>
            )
          default:
            return null
        }
      })}
      {compact && running && shown.length === 0 && (
        <li className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="size-3.5 animate-spin" /> Starting up…
        </li>
      )}
    </ol>
  )
}
