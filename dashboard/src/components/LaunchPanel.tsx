// The box where you tell an agent what to do.
import { Brain, Command, CornerDownLeft, Loader2, Rocket } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { fmtTokens } from '../format'
import type { Model, Project } from '../types'

const MODELS: { id: Model; hint: string }[] = [
  { id: 'haiku', hint: 'cheapest' },
  { id: 'sonnet', hint: 'everyday' },
  { id: 'opus', hint: 'hardest jobs' },
]
const BUDGETS = [30_000, 60_000, 120_000, 250_000]

export function LaunchPanel({ projects, project, setProject, onLaunched }: {
  projects: Project[]
  project: string
  setProject: (p: string) => void
  onLaunched: (runId: string) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [model, setModel] = useState<Model>('haiku')
  const [maxTurns, setMaxTurns] = useState(10)
  const [budget, setBudget] = useState(120_000)
  const [useBrain, setUseBrain] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => { box.current?.focus() }, [project])

  async function launch() {
    if (!prompt.trim() || !project || busy) return
    setBusy(true)
    setError(null)
    try {
      const { run_id } = await api.launch({ project, prompt, model, max_turns: maxTurns, token_budget: budget, use_brain: useBrain })
      onLaunched(run_id)
      setPrompt('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const label = 'text-[11px] font-semibold uppercase tracking-wide text-slate-400'
  const field = 'rounded-lg bg-slate-50 px-2.5 py-1.5 text-sm ring-1 ring-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-400'

  return (
    <section className="rounded-2xl bg-white p-4 shadow-lg shadow-slate-200/60 ring-1 ring-slate-200/70">
      <textarea
        ref={box}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) launch() }}
        rows={2}
        placeholder={project ? `What should the agent do in ${project}?` : 'Pick a project, then say what the agent should do'}
        className="w-full resize-none bg-transparent text-[15px] placeholder:text-slate-400 focus:outline-none"
      />
      <div className="mt-3 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-3">
        <label className="flex flex-col gap-1">
          <span className={label}>Project</span>
          <select value={project} onChange={(e) => setProject(e.target.value)} className={field}>
            <option value="" disabled>Choose…</option>
            {projects.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
        </label>

        <div className="flex flex-col gap-1">
          <span className={label}>Model</span>
          <div className="flex rounded-lg bg-slate-100 p-0.5">
            {MODELS.map((m) => (
              <button
                key={m.id}
                onClick={() => setModel(m.id)}
                title={m.hint}
                className={`rounded-md px-3 py-1 text-sm font-medium capitalize transition ${
                  model === m.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {m.id}
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1">
          <span className={label}>Max turns</span>
          <input type="number" min={1} max={100} value={maxTurns}
            onChange={(e) => setMaxTurns(Number(e.target.value) || 1)} className={`${field} w-20`} />
        </label>

        <label className="flex flex-col gap-1">
          <span className={label}>Token budget</span>
          <select value={budget} onChange={(e) => setBudget(Number(e.target.value))} className={field}>
            {BUDGETS.map((b) => <option key={b} value={b}>{fmtTokens(b)}</option>)}
          </select>
        </label>

        <button
          onClick={() => setUseBrain(!useBrain)}
          title="Give the agent your brain notes"
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium ring-1 transition ${
            useBrain ? 'bg-brand-50 text-brand-700 ring-brand-200' : 'bg-white text-slate-400 ring-slate-200'
          }`}
        >
          <Brain className="size-4" /> Brain {useBrain ? 'on' : 'off'}
        </button>

        <button
          onClick={launch}
          disabled={!prompt.trim() || !project || busy}
          className="ml-auto inline-flex items-center gap-2 rounded-xl bg-accent-500 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-orange-200 transition hover:bg-accent-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />}
          Launch
          <kbd className="inline-flex items-center gap-0.5 rounded bg-white/20 px-1 py-0.5">
            <Command className="size-3" /><CornerDownLeft className="size-3" />
          </kbd>
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </section>
  )
}
