// One live agent: its status, what it's doing right now, and its token meter.
import { Maximize2, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useRunStream } from '../api'
import { fmtDuration } from '../format'
import { summarize } from '../summarize'
import { Markdown, ModelPill, StatusBadge, TokenMeter } from './bits'
import { Timeline } from './Timeline'

export function AgentCard({ runId, onOpen, onStop, onDismiss }: {
  runId: string
  onOpen: () => void
  onStop: () => void
  onDismiss: () => void
}) {
  const items = useRunStream(runId)
  const view = summarize(items)
  const running = view.status === 'running'

  // Tick every second while running, for the elapsed timer.
  const [, setNow] = useState(0)
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [running])
  const started = view.meta ? new Date(view.meta.started_at).getTime() : Date.now()
  const elapsed = running ? Date.now() - started : view.meta?.duration_ms ?? (view.meta?.ended_at ? new Date(view.meta.ended_at).getTime() - started : 0)

  return (
    <article
      className={`group flex flex-col rounded-2xl bg-white p-4 shadow-sm ring-1 transition hover:shadow-md ${
        running ? 'ring-brand-200 shadow-brand-100' : 'ring-slate-200/80'
      }`}
    >
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-semibold">{view.meta?.project ?? '…'}</h3>
            {view.meta && <ModelPill model={view.meta.model} />}
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{view.meta?.prompt}</p>
        </div>
        <StatusBadge status={view.status} />
      </header>

      <div className="mt-3 min-h-24 flex-1">
        {view.result && !running ? (
          // Formatted answer, cut off with a fade; "Open" shows all of it.
          <div className="relative max-h-32 overflow-hidden text-slate-700 [&_.md]:text-[13px]">
            <Markdown text={view.result.text} />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-white" />
          </div>
        ) : (
          <Timeline items={items} compact />
        )}
      </div>

      <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
        <TokenMeter used={view.tokens} budget={view.budget} live={running} />
        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <span className="tabular-nums">{fmtDuration(elapsed)}</span>
          <span>{view.toolCount} tool uses</span>
          <div className="ml-auto flex items-center gap-1">
            {running ? (
              <button onClick={onStop} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold text-red-600 hover:bg-red-50">
                <Square className="size-3 fill-current" /> Stop
              </button>
            ) : (
              <button onClick={onDismiss} title="Hide card" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                <X className="size-3.5" />
              </button>
            )}
            <button onClick={onOpen} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-semibold text-brand-700 hover:bg-brand-50">
              <Maximize2 className="size-3" /> Open
            </button>
          </div>
        </div>
      </div>
    </article>
  )
}
