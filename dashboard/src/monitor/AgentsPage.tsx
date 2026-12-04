// Agents: every agent in one place. Pick one on the left: what it does, a Run button, and its results.
// Showcase drafts, code changes to review and the end-of-week queue live on their agent's page.
import { Bot, ChevronDown, ChevronRight, Clock, FileText, History, Loader2, Paperclip, Pencil, Play, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, usePolling } from '../api'
import { Markdown } from '../components/bits'
import { timeAgo } from '../format'
import { ChangesPage } from './ChangesPage'
import { QueuePage } from './QueuePage'
import { HousesView } from './HousesView'
import { ScheduleLine } from './ScheduleLine'
import { ShowcasePage } from './ShowcasePage'
import { TopBar, type Page } from './TopBar'

interface Report { path: string; title: string; at: string }
interface Card {
  id: string; name: string; what: string; model: string; needs: null | 'project' | 'project+task' | 'posting' | 'wishlist'; wishlist?: string
  schedule: string; next?: string; waiting: number; waiting_label: string; reports: Report[]
  last: { run_id: string; status: string; at: string; project: string } | null; running: boolean
  custom?: boolean; instructions?: string; can?: 'read' | 'web' | 'edit'; model_id?: string  // agents you made
  extra?: string  // your extra instructions for a built-in agent
}
interface RunRow { run_id: string; project: string; prompt: string; status: string; model: string; started_at: string }

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })

function loadOpen(): string {
  try { return localStorage.getItem('agentOpen') || 'bug_hunter' } catch { return 'bug_hunter' }
}

// ---------- left: the list ----------

function AgentList({ cards, selected, onSelect }: { cards: Card[]; selected: string; onSelect: (id: string) => void }) {
  const row = (active: boolean) => `w-full rounded-xl border px-3 py-2.5 text-left transition ${active ? 'border-cyan/50 bg-cyan/[0.06]' : 'border-transparent hover:bg-white/[0.03]'}`
  return (
    <nav className="space-y-1">
      {cards.map((c) => (
        <button key={c.id} onClick={() => onSelect(c.id)} className={row(selected === c.id)}>
          <div className="flex items-center gap-2">
            {c.running ? <Loader2 className="size-3.5 shrink-0 animate-spin text-cyan" /> : <Bot className="size-3.5 shrink-0 text-dim" />}
            <span className="text-[13.5px] font-medium text-bright">{c.name}</span>
            {c.waiting > 0 && <span className="ml-auto rounded-full bg-[#fb923c] px-1.5 text-[10px] font-semibold text-black">{c.waiting}</span>}
          </div>
          <div className="mt-0.5 pl-5.5 text-[11.5px] text-dim">
            {c.running ? 'Working now…' : c.waiting > 0 ? `${c.waiting} ${c.waiting_label}` : c.schedule || (c.last ? `Last ran ${timeAgo(c.last.at)}` : 'Run it when you need it')}
          </div>
        </button>
      ))}
      <button onClick={() => onSelect('new')} className={row(selected === 'new')}>
        <div className="flex items-center gap-2"><Plus className="size-3.5 text-cyan" /><span className="text-[13.5px] font-medium text-cyan">New agent</span></div>
        <div className="mt-0.5 pl-5.5 text-[11.5px] text-dim">Say what it should do, in plain words</div>
      </button>
      <div className="my-2 border-t border-line" />
      <button onClick={() => onSelect('history')} className={row(selected === 'history')}>
        <div className="flex items-center gap-2"><History className="size-3.5 text-dim" /><span className="text-[13.5px] font-medium text-bright">Every run</span></div>
        <div className="mt-0.5 pl-5.5 text-[11.5px] text-dim">Everything any agent did, newest first</div>
      </button>
    </nav>
  )
}

// ---------- right: one agent ----------

function ProjectPicker({ value, onChange }: { value: string; onChange: (p: string) => void }) {
  const [projects] = usePolling(api.projects, 60_000)
  useEffect(() => { if (!value && projects?.length) onChange(projects.find((p) => p.name === 'HoldThisThought')?.name ?? projects[0].name) }, [projects, value, onChange])
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      className="rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none focus:border-cyan/50">
      {(projects ?? []).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
    </select>
  )
}

function RunForm({ card, onStarted }: { card: Card; onStarted: () => void }) {
  const [project, setProject] = useState('')
  const [text, setText] = useState(card.wishlist ?? '')
  const [files, setFiles] = useState<{ path: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function attach(list: FileList | null) {
    for (const file of Array.from(list ?? [])) {
      const data_b64 = await new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] ?? ''); r.readAsDataURL(file) })
      const res = await post('/api/uploads', { name: file.name, data_b64 })
      const body = await res.json().catch(() => ({}))
      if (res.ok) setFiles((f) => [...f, body]); else setError(body.detail ?? `Couldn't attach ${file.name}`)
    }
  }

  async function run() {
    setBusy(true); setError(null)
    const res = await post(`/api/agents/${card.id}/run`, { project, text, files: files.map((f) => f.path) })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(body.detail ?? 'Could not start it.'); return }
    if (card.needs !== 'wishlist') setText('')
    setFiles([]); onStarted()
  }

  if (card.id === 'later' || card.id === 'showcase' || card.id === 'code_change') return null  // these have their own forms below
  if (card.custom) {
    return (
      <div className="rounded-xl border border-line bg-black/20 p-3">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Anything to add for this run? (optional)"
          className="mb-2 w-full resize-y rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
        <div className="flex items-center gap-2">
          {card.needs === 'project' && <ProjectPicker value={project} onChange={setProject} />}
          <button onClick={run} disabled={busy || card.running || (card.needs === 'project' && !project)}
            className="ml-auto flex items-center gap-2 rounded-lg bg-cyan px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-50">
            {busy || card.running ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
            {card.running ? 'Working…' : 'Run'}
          </button>
        </div>
        {error && <p className="mt-2 text-[12px] text-[#ff6b6b]">{error}</p>}
      </div>
    )
  }
  const label = card.id === 'showcase' ? 'Find things worth posting' : card.id === 'house_hunter' ? 'Search listings' : 'Run'
  if (!card.needs) {  // nothing to fill in: just the button
    return (
      <div className="flex items-center gap-3">
        <button onClick={run} disabled={busy || card.running}
          className="flex items-center gap-2 rounded-lg bg-cyan px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-50">
          {busy || card.running ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
          {card.running ? 'Working…' : label}
        </button>
        {error && <p className="text-[12px] text-[#ff6b6b]">{error}</p>}
      </div>
    )
  }
  return (
    <div className="rounded-xl border border-line bg-black/20 p-3">
      {card.needs === 'posting' && (
        <>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5}
            placeholder="Paste the job posting, or a link to it. Or attach a screenshot."
            className="w-full resize-y rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
          {files.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {files.map((f) => (
                <span key={f.path} className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-dim">
                  <FileText className="size-3" />{f.name}
                  <button onClick={() => setFiles((x) => x.filter((y) => y.path !== f.path))} aria-label="Remove"><X className="size-3" /></button>
                </span>
              ))}
            </div>
          )}
        </>
      )}
      {card.needs === 'wishlist' && (
        <>
          <p className="mb-1.5 text-[12px] text-dim">Your wishlist. Edit it any time; it's remembered for next search.</p>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7}
            className="mb-2 w-full resize-y rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
        </>
      )}
      {card.needs === 'project+task' && (
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="What should it change? e.g. add a dark mode toggle to settings"
          className="mb-2 w-full resize-y rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
      )}
      {card.id === 'showcase' && (
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Optional: what to focus on (e.g. the hackathon, we placed 2nd)"
          className="mb-2 w-full rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
      )}
      <div className="flex items-center gap-2">
        {(card.needs === 'project' || card.needs === 'project+task') && <ProjectPicker value={project} onChange={setProject} />}
        {card.needs === 'posting' && (
          <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-[12px] text-dim hover:text-bright">
            <Paperclip className="size-3.5" />Attach
            <input type="file" multiple accept="image/*,application/pdf,.txt,.md" className="hidden" onChange={(e) => attach(e.target.files)} />
          </label>
        )}
        <button onClick={run} disabled={busy || card.running}
          className="ml-auto flex items-center gap-2 rounded-lg bg-cyan px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-50">
          {busy || card.running ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
          {card.running ? 'Working…' : label}
        </button>
      </div>
      {error && <p className="mt-2 text-[12px] text-[#ff6b6b]">{error}</p>}
    </div>
  )
}

function Reports({ reports, empty }: { reports: Report[]; empty: string }) {
  const [open, setOpen] = useState<string | null>(null)
  const current = open ?? reports[0]?.path ?? null
  const [note, setNote] = useState<{ path: string; content: string } | null>(null)
  useEffect(() => {
    if (!current) return
    fetch(`/api/brain/note?path=${encodeURIComponent(current)}`).then((r) => r.json()).then((n) => setNote({ path: current, content: n.content ?? '' })).catch(() => {})
  }, [current])
  if (reports.length === 0) return <p className="text-[13px] text-dim">{empty}</p>
  return (
    <div className="flex min-h-0 gap-4">
      {reports.length > 1 && (
        <ul className="w-[220px] shrink-0 space-y-1">
          {reports.map((r) => (
            <li key={r.path}>
              <button onClick={() => setOpen(r.path)} className={`w-full rounded-lg px-2.5 py-1.5 text-left text-[12px] ${current === r.path ? 'bg-cyan/10 text-cyan' : 'text-dim hover:text-bright'}`}>
                <div className="truncate">{r.title}</div>
                <div className="text-[10.5px] opacity-70">{r.at}</div>
              </button>
            </li>
          ))}
        </ul>
      )}
      <article className="min-w-0 flex-1 rounded-xl border border-line bg-panel/50 p-5 text-bright [&_.md]:text-[13.5px] [&_.md]:leading-relaxed">
        {note?.path === current ? <Markdown text={note.content} /> : <Loader2 className="size-4 animate-spin text-dim" />}
      </article>
    </div>
  )
}

function EveryRun() {
  const [runs] = usePolling(() => fetch('/api/runs?limit=100').then((r) => r.json() as Promise<RunRow[]>), 5000)
  const [open, setOpen] = useState<string | null>(null)
  const [result, setResult] = useState<Record<string, string>>({})
  async function toggle(id: string) {
    setOpen(open === id ? null : id)
    if (!result[id]) {
      const r = await fetch(`/api/runs/${id}`).then((x) => x.json()).catch(() => null)
      setResult((m) => ({ ...m, [id]: r?.result || '(no answer saved)' }))
    }
  }
  return (
    <div className="space-y-1">
      {(runs ?? []).map((r) => (
        <div key={r.run_id} className="rounded-lg border border-line bg-panel/40">
          <button onClick={() => toggle(r.run_id)} className="flex w-full items-center gap-3 px-3 py-2 text-left">
            {open === r.run_id ? <ChevronDown className="size-3.5 text-dim" /> : <ChevronRight className="size-3.5 text-dim" />}
            <span className="w-[130px] shrink-0 truncate text-[12.5px] font-medium text-bright">{r.project}</span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-dim">{r.prompt}</span>
            <span className={`shrink-0 text-[11px] ${r.status === 'done' ? 'text-[#4ade80]' : r.status === 'running' ? 'text-cyan' : 'text-[#fb923c]'}`}>{r.status}</span>
            <span className="w-[70px] shrink-0 text-right text-[11px] text-dim">{timeAgo(r.started_at)}</span>
          </button>
          {open === r.run_id && (
            <div className="border-t border-line px-5 py-3 text-bright [&_.md]:text-[13px]">
              {result[r.run_id] ? <Markdown text={result[r.run_id]} /> : <Loader2 className="size-4 animate-spin text-dim" />}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

function HouseHunter({ reports, empty }: { reports: Report[]; empty: string }) {
  const [view, setView] = useState<'houses' | 'reports'>('houses')
  return (
    <div className="flex h-full flex-col">
      <div className="mb-3 flex shrink-0 gap-1.5">
        {(['houses', 'reports'] as const).map((v) => (
          <button key={v} onClick={() => setView(v)}
            className={`rounded-lg px-3 py-1.5 text-[13px] ${view === v ? 'bg-white/[0.07] text-bright' : 'text-dim hover:text-bright'}`}>
            {v === 'houses' ? 'Houses' : 'Full reports'}
          </button>
        ))}
      </div>
      {view === 'houses' ? <div className="pb-6"><HousesView /></div> : <div className="min-h-0 flex-1"><Reports reports={reports} empty={empty} /></div>}
    </div>
  )
}

const ABILITIES: { id: 'read' | 'web' | 'edit'; label: string; sub: string }[] = [
  { id: 'read', label: 'Read a project', sub: "Looks at a project's code. Can't change anything." },
  { id: 'web', label: 'Search the web', sub: 'Looks things up online. No access to your files.' },
  { id: 'edit', label: 'Change code', sub: 'Works on its own branch. Nothing changes until you approve it.' },
]

// Make a new agent, or change one you made.
function AgentEditor({ card, onSaved, onCancel }: { card?: Card; onSaved: (id: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState(card?.name ?? '')
  const [instructions, setInstructions] = useState(card?.instructions ?? '')
  const [can, setCan] = useState<'read' | 'web' | 'edit'>(card?.can ?? 'read')
  const [model, setModel] = useState(card?.model_id ?? 'sonnet')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    setBusy(true); setError('')
    const res = await post('/api/agents/mine', { id: card?.id, name, instructions, can, model })
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(d.detail ?? "Couldn't save it."); return }
    onSaved(d.id)
  }
  const field = 'w-full rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50'
  return (
    <div className="max-w-[720px] space-y-4">
      <div>
        <div className="mb-1 text-[12px] text-dim">Name</div>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Internship finder" className={field} />
      </div>
      <div>
        <div className="mb-1 text-[12px] text-dim">What should it do? Write it like you'd tell a person.</div>
        <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={7}
          placeholder="e.g. Find 5 summer software internships in Europe that take business majors who code. For each: company, link, deadline, and why I'd fit."
          className={`${field} resize-y`} />
      </div>
      <div>
        <div className="mb-1 text-[12px] text-dim">What it's allowed to do</div>
        <div className="grid grid-cols-3 gap-2">
          {ABILITIES.map((a) => (
            <button key={a.id} onClick={() => setCan(a.id)}
              className={`rounded-lg border p-2.5 text-left ${can === a.id ? 'border-cyan/60 bg-cyan/[0.06]' : 'border-line hover:bg-white/[0.03]'}`}>
              <div className="text-[13px] font-medium text-bright">{a.label}</div>
              <div className="mt-0.5 text-[11.5px] text-dim">{a.sub}</div>
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[12px] text-dim">Model</span>
        {(['haiku', 'sonnet', 'opus'] as const).map((m) => (
          <button key={m} onClick={() => setModel(m)}
            className={`rounded-md border px-2.5 py-1 text-[12px] capitalize ${model === m ? 'border-cyan/60 text-cyan' : 'border-line text-dim hover:text-bright'}`}>{m}</button>
        ))}
        <span className="text-[11px] text-dim/70">Haiku = cheapest · Sonnet = everyday · Opus = hardest jobs</span>
      </div>
      <div className="flex items-center gap-2">
        <button onClick={save} disabled={busy || !name.trim() || !instructions.trim()}
          className="flex items-center gap-2 rounded-lg bg-cyan px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-50">
          {busy && <Loader2 className="size-4 animate-spin" />}{card ? 'Save changes' : 'Make agent'}
        </button>
        {onCancel && <button onClick={onCancel} className="rounded-lg border border-line px-3 py-2 text-[13px] text-dim hover:text-bright">Cancel</button>}
        {error && <p className="text-[12px] text-[#ff6b6b]">{error}</p>}
      </div>
    </div>
  )
}

// Your extra instructions for a built-in agent: added to what it's told every run.
function ExtraInstructions({ card, onSaved }: { card: Card; onSaved: () => void }) {
  const [text, setText] = useState(card.extra ?? '')
  const [saved, setSaved] = useState(false)
  async function save() {
    const res = await post(`/api/agents/${card.id}/extra`, { text })
    if (res.ok) { setSaved(true); setTimeout(() => setSaved(false), 2000); onSaved() }
  }
  return (
    <details className="mb-4 shrink-0 rounded-xl border border-line bg-panel/40 px-3 py-2 [&[open]]:pb-3">
      <summary className="cursor-pointer text-[13px] text-dim hover:text-bright">
        <Pencil className="mr-1.5 inline size-3" />Change what it does{card.extra ? ' (you added instructions)' : ''}
      </summary>
      <p className="mb-1.5 mt-2 text-[12px] text-dim">Extra instructions, added every time it runs. e.g. "Only look at the iOS app" or "Keep it under 10 bullets".</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3}
        className="w-full resize-y rounded-lg border border-line bg-black/40 px-3 py-2 text-[13px] text-bright outline-none focus:border-cyan/50" />
      <button onClick={save} className="mt-2 rounded-lg border border-cyan/40 px-3 py-1.5 text-[12px] text-cyan hover:bg-cyan/10">{saved ? 'Saved' : 'Save'}</button>
    </details>
  )
}

// The latest answer from an agent you made.
function LatestResult({ runId }: { runId?: string }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    if (!runId) return
    setText(null)
    fetch(`/api/runs/${runId}`).then((r) => r.json()).then((r) => setText(r?.result || '(no answer saved)')).catch(() => setText('(no answer saved)'))
  }, [runId])
  if (!runId) return <p className="text-[13px] text-dim">No runs yet. Press Run above.</p>
  return (
    <div className="rounded-xl border border-line bg-panel/50 p-5 text-bright [&_.md]:text-[13px]">
      <div className="mb-2 text-[11px] uppercase tracking-wider text-dim">Latest result</div>
      {text === null ? <Loader2 className="size-4 animate-spin text-dim" /> : <Markdown text={text} />}
    </div>
  )
}

function Detail({ card, refresh, onNavigate, onDeleted }: { card: Card; refresh: () => void; onNavigate: (p: Page) => void; onDeleted: () => void }) {
  const [editing, setEditing] = useState(false)
  useEffect(() => setEditing(false), [card.id])
  if (card.custom && editing) {
    return (
      <div className="h-full overflow-y-auto">
        <h1 className="mb-4 text-[20px] font-semibold text-bright">Change {card.name}</h1>
        <AgentEditor card={card} onSaved={() => { setEditing(false); refresh() }} onCancel={() => setEditing(false)} />
      </div>
    )
  }
  // Agents whose results already have a full page: show that page here.
  const embedded = card.id === 'showcase' ? <ShowcasePage bare onNavigate={onNavigate} />
    : card.id === 'code_change' ? <ChangesPage bare onNavigate={onNavigate} />
    : card.id === 'later' ? <QueuePage bare onNavigate={onNavigate} />
    : null
  const empty = {
    release_check: 'No release checks yet. Pick a project and run one before your next App Store update.',
    bug_hunter: 'No bug hunts yet. Pick a project and run one.', application: 'No applications yet. Paste a posting above.',
    house_hunter: 'No searches yet. Check your wishlist above and press Search listings.',
  }[card.id] ?? ''
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="mb-4 shrink-0">
        <div className="flex items-center gap-2">
          <h1 className="text-[20px] font-semibold text-bright">{card.name}</h1>
          <span className="rounded border border-line px-1.5 py-0.5 text-[10px] text-dim">{card.model}</span>
          {card.custom && <>
            <button onClick={() => setEditing(true)} className="flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11px] text-dim hover:text-cyan"><Pencil className="size-3" />Change</button>
            <button onClick={async () => { await fetch(`/api/agents/mine/${card.id}`, { method: 'DELETE' }); onDeleted() }}
              className="flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[11px] text-dim hover:text-[#ff6b6b]"><Trash2 className="size-3" />Delete</button>
          </>}
          {card.last && <span className="ml-auto flex items-center gap-1 text-[12px] text-dim"><Clock className="size-3" />last ran {timeAgo(card.last.at)}{card.last.status !== 'done' && card.last.status !== 'running' ? ` (${card.last.status})` : ''}</span>}
        </div>
        <p className="mt-1 max-w-[720px] text-[13.5px] text-dim">{card.what}</p>
        {card.id === 'gardener' && <div className="mt-1"><ScheduleLine job="gardener" /></div>}
        {card.id === 'house_hunter' && <div className="mt-1"><ScheduleLine job="house_hunter" /></div>}
      </header>
      {card.id === 'house_hunter' ? (
        <details className="mb-4 shrink-0 rounded-xl border border-line bg-panel/40 px-3 py-2 [&[open]]:pb-3">
          <summary className="cursor-pointer text-[13px] text-dim hover:text-bright">Your wishlist, or search right now</summary>
          <div className="mt-2"><RunForm key={card.id} card={card} onStarted={refresh} /></div>
        </details>
      ) : <div className="mb-4 shrink-0"><RunForm key={card.id} card={card} onStarted={refresh} /></div>}
      {card.extra !== undefined && <ExtraInstructions key={card.id} card={card} onSaved={refresh} />}
      {card.running && (
        <p className="mb-4 flex shrink-0 items-center gap-2 text-[13px] text-cyan"><Loader2 className="size-4 animate-spin" />Working on it. The result shows up below when it's done.</p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {embedded ? <div className="h-full min-h-[560px] [&_.monitor]:h-full">{embedded}</div>
          : card.id === 'gardener' ? (
            <div className="rounded-xl border border-line bg-panel/50 p-5">
              <p className="text-[14px] text-bright">{card.waiting > 0 ? `${card.waiting} suggested note edits are waiting for you.` : 'No suggestions waiting.'}</p>
              {card.waiting > 0 && <button onClick={() => onNavigate('brain')} className="mt-3 rounded-lg border border-cyan/40 px-3 py-1.5 text-[13px] text-cyan hover:bg-cyan/10">Review them in Brain</button>}
            </div>
          ) : card.custom ? <LatestResult runId={card.last?.run_id} />
          : card.id === 'house_hunter' ? <HouseHunter reports={card.reports} empty={empty} />
          : <Reports key={card.id} reports={card.reports} empty={empty} />}
      </div>
    </div>
  )
}

export function AgentsPage({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [cards, refresh] = usePolling(() => fetch('/api/agents').then((r) => r.json() as Promise<Card[]>), 4000)
  const [selected, setSelected] = useState(loadOpen)
  useEffect(() => { try { localStorage.setItem('agentOpen', selected) } catch { /* ignore */ } }, [selected])
  useEffect(() => {
    const on = (e: Event) => setSelected((e as CustomEvent<string>).detail)
    window.addEventListener('harness:open-agent', on)
    return () => window.removeEventListener('harness:open-agent', on)
  }, [])

  // Links inside embedded pages (e.g. Showcase → "See change") switch agents instead of pages.
  const navigate = (p: Page) => {
    const agent = { changes: 'code_change', queue: 'later', showcase: 'showcase', history: 'history' }[p as string]
    if (agent) setSelected(agent); else onNavigate(p)
  }
  const card = cards?.find((c) => c.id === selected)

  return (
    <div className="monitor flex h-full flex-col font-sans">
      <TopBar active="agents" onNavigate={onNavigate} />
      <div className="flex min-h-0 flex-1 gap-5 p-5">
        <aside className="w-[270px] shrink-0 overflow-y-auto">
          {cards ? <AgentList cards={cards} selected={selected} onSelect={setSelected} /> : <Loader2 className="size-4 animate-spin text-dim" />}
        </aside>
        <main className="min-w-0 flex-1">
          {selected === 'history' ? (
            <div className="flex h-full flex-col">
              <h1 className="mb-1 text-[20px] font-semibold text-bright">Every run</h1>
              <p className="mb-4 text-[13.5px] text-dim">Everything any agent or chat did, newest first. Click one to see its answer.</p>
              <div className="min-h-0 flex-1 overflow-y-auto"><EveryRun /></div>
            </div>
          ) : selected === 'new' ? (
            <div className="h-full overflow-y-auto">
              <h1 className="mb-1 text-[20px] font-semibold text-bright">New agent</h1>
              <p className="mb-4 text-[13.5px] text-dim">It shows up in this list and on the Map's agent buttons.</p>
              <AgentEditor onSaved={(id) => { refresh(); setSelected(id) }} />
            </div>
          ) : card ? <Detail card={card} refresh={refresh} onNavigate={navigate} onDeleted={() => { refresh(); setSelected('bug_hunter') }} /> : null}
        </main>
      </div>
    </div>
  )
}
