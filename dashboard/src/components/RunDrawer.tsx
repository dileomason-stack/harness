// Side panel with a run's full story: settings, every step, the final answer.
import { Square, X } from 'lucide-react'
import { useEffect } from 'react'
import { useRunStream } from '../api'
import { fmtDuration, fmtTokens } from '../format'
import { summarize } from '../summarize'
import { Markdown, ModelPill, StatusBadge, TokenMeter } from './bits'
import { Timeline } from './Timeline'

export function RunDrawer({ runId, onClose, onStop }: { runId: string; onClose: () => void; onStop: () => void }) {
  const items = useRunStream(runId)
  const view = summarize(items)
  const m = view.meta

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-slate-900/20 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <header className="border-b border-slate-100 p-5">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">{m?.project ?? 'Run'}</h2>
            {m && <ModelPill model={m.model} />}
            <StatusBadge status={view.status} />
            <div className="ml-auto flex items-center gap-1">
              {view.status === 'running' && (
                <button onClick={onStop} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50">
                  <Square className="size-3 fill-current" /> Stop
                </button>
              )}
              <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="size-4" /></button>
            </div>
          </div>
          <p className="mt-2 text-sm text-slate-600">{m?.prompt}</p>
          <dl className="mt-3 grid grid-cols-4 gap-2 text-xs">
            {[
              ['Turns', m?.num_turns ?? '–'],
              ['Time', fmtDuration(m?.duration_ms)],
              ['Brain notes', m?.brain_chars ? `${fmtTokens(m.brain_chars)} chars` : 'off'],
              ['API-equivalent', m?.api_equivalent_usd != null ? `$${m.api_equivalent_usd.toFixed(3)}` : '–'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-slate-50 px-2.5 py-1.5">
                <dt className="text-slate-400">{k}</dt>
                <dd className="font-semibold text-slate-700">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3"><TokenMeter used={view.tokens} budget={view.budget} live={view.status === 'running'} /></div>
        </header>

        <div className="flex-1 overflow-y-auto p-5">
          {view.result?.text && view.status !== 'running' && (
            <section className="mb-6 rounded-2xl bg-brand-50/50 p-4 ring-1 ring-brand-100">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-700">Answer</h3>
              <Markdown text={view.result.text} />
            </section>
          )}
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Steps</h3>
          <Timeline items={items} />
          {m?.run_id && <p className="mt-6 font-mono text-[10px] text-slate-300">run {m.run_id} · session {m.session_id}</p>}
        </div>
      </aside>
    </div>
  )
}
