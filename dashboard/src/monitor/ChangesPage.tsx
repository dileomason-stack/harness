// Changes: give an agent an editing task, watch it work on its own branch, read exactly what it
// changed, optionally ask the reviewer agent, then Merge or Discard.
import { Check, GitBranch, GitMerge, Loader2, Play, ShieldCheck, Trash2, TriangleAlert, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { usePolling, useRunStream } from '../api'
import { Markdown } from '../components/bits'
import { Timeline } from '../components/Timeline'
import { timeAgo } from '../format'
import type { Project } from '../types'
import { TopBar, type Page } from './TopBar'

interface Review { verdict: 'looks_good' | 'has_concerns'; summary: string; issues: { file: string; problem: string; severity: string }[] }
interface Change {
  id: string; project: string; task: string; status: string; branch: string; base_branch: string
  created_at: string; finished_at?: string; stats?: string; run_id: string | null; review: Review | null
  diff?: string; agent_summary?: string | null; rounds?: number; last_round?: string
}

const STATUS_STYLE: Record<string, string> = {
  working: 'text-[#4ade80] border-[#4ade80]/40', ready: 'text-[#ffb020] border-[#ffb020]/40',
  merged: 'text-cyan border-cyan/40', discarded: 'text-dim border-white/15', no_changes: 'text-dim border-white/15',
  interrupted: 'text-dim border-white/15',
}
const STATUS_LABEL: Record<string, string> = { ready: 'to review', no_changes: 'no changes' }

export interface LineNote { file: string; line: string; code: string; note: string }

// The diff, line by line. When `onNote` is given, click any line to leave a note on it for the agent.
function DiffView({ diff, notes, onNote }: { diff: string; notes?: Record<string, LineNote>; onNote?: (key: string, n: LineNote | null) => void }) {
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  if (!diff.trim()) return <p className="text-xs text-dim">No differences.</p>
  const files = diff.split(/^diff --git /m).filter(Boolean)
  return (
    <div className="space-y-4">
      {files.map((f, i) => {
        const lines = f.split('\n')
        const name = (lines[0].match(/ b\/(.+)$/) ?? [])[1] ?? lines[0]
        const body = lines.slice(lines.findIndex((l) => l.startsWith('@@')))
        let newLine = 0
        const rows = body.map((l) => {
          const hunk = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)/)
          if (hunk) { newLine = Number(hunk[1]); return { l, where: '' } }
          if (l.startsWith('-')) return { l, where: 'removed line' }
          const where = `line ${newLine}`
          newLine += 1
          return { l, where }
        })
        return (
          <div key={i} className="overflow-hidden rounded-lg border border-line">
            <div className="border-b border-line bg-white/[0.04] px-3 py-1.5 font-mono text-[11px] font-semibold text-bright">{name}</div>
            <div className="overflow-x-auto bg-black/40 py-1 font-mono text-[11px] leading-[1.55]">
              {rows.map(({ l, where }, j) => {
                const key = `${i}:${j}`
                const note = notes?.[key]
                const canNote = !!onNote && !!where
                return (
                  <div key={j}>
                    <div onClick={() => { if (canNote) { setEditing(key); setDraft(note?.note ?? '') } }}
                      title={canNote ? 'Click to leave a note on this line' : undefined}
                      className={`whitespace-pre px-3 ${canNote ? 'cursor-pointer hover:outline hover:outline-1 hover:outline-cyan/40' : ''} ${l.startsWith('+') ? 'bg-[#4ade80]/10 text-[#86efac]' : l.startsWith('-') ? 'bg-[#ff6b6b]/10 text-[#fca5a5]' : l.startsWith('@@') ? 'text-cyan/70' : 'text-dim'}`}>
                      {l || ' '}
                    </div>
                    {note && editing !== key && (
                      <div onClick={() => { setEditing(key); setDraft(note.note) }}
                        className="mx-3 my-1 cursor-pointer whitespace-normal rounded-md border border-cyan/40 bg-cyan/10 px-2 py-1 font-sans text-[12px] text-bright">💬 {note.note}</div>
                    )}
                    {editing === key && onNote && (
                      <div className="mx-3 my-1 rounded-md border border-cyan/50 bg-black/60 p-2 font-sans">
                        <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} rows={2}
                          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { onNote(key, draft.trim() ? { file: name, line: where, code: l.slice(1), note: draft.trim() } : null); setEditing(null) } }}
                          placeholder="What's wrong here, or what should it do instead?"
                          className="w-full resize-y rounded border border-line bg-black/40 p-1.5 text-[12px] text-bright outline-none focus:border-cyan/50" />
                        <div className="mt-1 flex justify-end gap-2 text-[11px]">
                          {note && <button onClick={() => { onNote(key, null); setEditing(null) }} className="mr-auto text-[#ff6b6b]">Delete note</button>}
                          <button onClick={() => setEditing(null)} className="text-dim">Cancel</button>
                          <button onClick={() => { onNote(key, draft.trim() ? { file: name, line: where, code: l.slice(1), note: draft.trim() } : null); setEditing(null) }}
                            className="rounded bg-cyan px-2 py-0.5 font-semibold text-black">Save note</button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function LiveRun({ runId }: { runId: string }) {
  const items = useRunStream(runId)
  return <Timeline items={items} />
}

export function ChangesPage({ onNavigate, bare = false }: { onNavigate: (p: Page) => void; bare?: boolean }) {
  const [list, refresh] = usePolling(() => fetch('/api/changes').then((r) => r.json() as Promise<Change[]>), 3000)
  const [projects] = usePolling(() => fetch('/api/projects').then((r) => r.json() as Promise<Project[]>), 30000)
  const [selected, setSelected] = useState<string | null>(() => {
    try { const c = localStorage.getItem('changeOpen'); localStorage.removeItem('changeOpen'); return c } catch { return null }
  })
  const [detail, setDetail] = useState<Change | null>(null)
  const [task, setTask] = useState({ project: '', prompt: '', model: 'sonnet' })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reviewRun, setReviewRun] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, LineNote>>({})
  const [general, setGeneral] = useState('')
  const reviewItems = useRunStream(reviewRun)

  useEffect(() => { if (!task.project && projects?.length) setTask((t) => ({ ...t, project: projects.find((p) => p.is_git)?.name ?? '' })) }, [projects, task.project])

  // Load the open change; refresh while the agent or reviewer is working.
  useEffect(() => { setNotes({}); setGeneral('') }, [selected])
  useEffect(() => {
    if (!selected) { setDetail(null); return }
    let alive = true
    const load = () => fetch(`/api/changes/${selected}`).then((r) => (r.ok ? r.json() : null)).then((d) => alive && setDetail(d))
    load()
    const id = setInterval(load, 3000)
    return () => { alive = false; clearInterval(id) }
  }, [selected])
  useEffect(() => { if (reviewItems.some((i) => i.kind === 'end')) setReviewRun(null) }, [reviewItems])

  async function post(url: string, body?: unknown) {
    setError(null)
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.detail ?? 'Something went wrong')
    return data
  }

  async function launch() {
    if (!task.prompt.trim() || !task.project) return
    setBusy('launch')
    try {
      const d = await post('/api/runs', { project: task.project, prompt: task.prompt, model: task.model, max_turns: 25, token_budget: 250000, edit: true })
      setTask((t) => ({ ...t, prompt: '' }))
      setSelected(d.change_id)
      refresh()
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  async function act(kind: 'merge' | 'discard' | 'review') {
    if (!detail) return
    setBusy(kind)
    try {
      const d = await post(`/api/changes/${detail.id}/${kind}`)
      if (kind === 'review') setReviewRun(d.run_id)
      refresh()
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  async function sendBack() {
    if (!detail) return
    setBusy('revise')
    try {
      await post(`/api/changes/${detail.id}/revise`, { notes: Object.values(notes), message: general })
      setNotes({}); setGeneral(''); refresh()
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  function reviewerConcerns() {
    const r = detail?.review
    if (!r) return
    setGeneral((g) => (g ? g + '\n' : '') + 'The reviewer found:\n' + r.issues.map((i) => `- ${i.file}: ${i.problem}`).join('\n'))
  }

  const noteCount = Object.keys(notes).length
  const gitProjects = (projects ?? []).filter((p) => p.is_git)
  return (
    <div className="monitor flex h-full flex-col font-sans">
      {!bare && (<TopBar active="changes" subtitle="CHANGES" onNavigate={onNavigate}>
        <span>{(list ?? []).filter((c) => c.status === 'ready').length} TO REVIEW</span>
      </TopBar>)}
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        <aside className="flex w-[320px] shrink-0 flex-col gap-3">
          {/* New task */}
          <section className="rounded-xl border border-line bg-panel/80 p-3">
            <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">New editing task</div>
            <select value={task.project} onChange={(e) => setTask({ ...task, project: e.target.value })}
              className="mb-2 w-full rounded-md border border-line bg-black/40 px-2 py-1 text-xs text-bright">
              {gitProjects.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
            <textarea value={task.prompt} onChange={(e) => setTask({ ...task, prompt: e.target.value })} rows={4}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) launch() }}
              placeholder="What should change? Be specific: what's wrong, what it should do instead."
              className="w-full resize-none rounded-md border border-line bg-black/40 p-2 text-xs text-bright placeholder:text-dim/70 focus:border-cyan/50 focus:outline-none" />
            <div className="mt-2 flex items-center gap-2">
              <div className="flex rounded-md bg-white/5 p-0.5">
                {['haiku', 'sonnet', 'opus'].map((m) => (
                  <button key={m} onClick={() => setTask({ ...task, model: m })}
                    className={`rounded px-2 py-0.5 font-mono text-[10px] capitalize ${task.model === m ? 'bg-white/10 text-cyan' : 'text-dim hover:text-bright'}`}>{m}</button>
                ))}
              </div>
              <button onClick={launch} disabled={!task.prompt.trim() || busy === 'launch'}
                className="ml-auto flex items-center gap-1 rounded-md bg-cyan px-3 py-1 text-xs font-semibold text-black disabled:opacity-30">
                {busy === 'launch' ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />} Start
              </button>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-dim">Works on a separate copy and branch, from your last commit. Nothing touches your project until you click Merge.</p>
          </section>

          {/* List */}
          <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-line bg-panel/80">
            <div className="p-3 pb-1 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">All changes</div>
            <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
              {(list ?? []).length === 0 && <li className="px-2 py-1 text-xs text-dim">No changes yet.</li>}
              {(list ?? []).map((c) => (
                <li key={c.id}>
                  <button onClick={() => setSelected(c.id)} className={`w-full rounded-lg px-2.5 py-2 text-left ${selected === c.id ? 'bg-cyan/10' : 'hover:bg-white/[0.04]'}`}>
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-medium text-bright">{c.task}</span>
                      <span className={`ml-auto shrink-0 rounded border px-1.5 font-mono text-[9px] uppercase ${STATUS_STYLE[c.status] ?? 'text-dim border-white/15'}`}>{STATUS_LABEL[c.status] ?? c.status}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-dim">{c.project} · {timeAgo(c.created_at)}{c.stats ? ` · ${c.stats.replace(/ changed|\(\+\)|\(-\)/g, '')}` : ''}</div>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>

        {/* Detail */}
        <main className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-panel/60">
          {!detail ? (
            <div className="grid flex-1 place-items-center text-center">
              <div>
                <GitBranch className="mx-auto size-8 text-cyan" />
                <p className="mt-2 text-sm text-dim">Start a task or pick a change to see exactly what it changed.</p>
              </div>
            </div>
          ) : (
            <>
              <header className="flex flex-wrap items-center gap-3 border-b border-line px-6 py-3">
                <div className="min-w-0">
                  <div className="text-base font-semibold text-bright">{detail.task}</div>
                  <div className="font-mono text-[10px] text-dim">{detail.project} · branch {detail.branch} → {detail.base_branch}{detail.stats ? ` · ${detail.stats}` : ''}</div>
                </div>
                {detail.status === 'ready' && (
                  <div className="ml-auto flex gap-2">
                    <button onClick={() => act('review')} disabled={!!reviewRun || busy === 'review'}
                      className="flex items-center gap-1 rounded-lg border border-line px-3 py-1 text-xs text-dim hover:text-bright disabled:opacity-50">
                      {reviewRun ? <Loader2 className="size-3 animate-spin" /> : <ShieldCheck className="size-3" />}{reviewRun ? 'Reviewing…' : 'Ask reviewer'}
                    </button>
                    <button onClick={() => act('discard')} disabled={!!busy}
                      className="flex items-center gap-1 rounded-lg border border-[#ff6b6b]/40 px-3 py-1 text-xs text-[#ff6b6b] hover:bg-[#ff6b6b]/10"><Trash2 className="size-3" />Discard</button>
                    <button onClick={() => act('merge')} disabled={!!busy}
                      className="flex items-center gap-1 rounded-lg bg-[#4ade80] px-3 py-1 text-xs font-semibold text-black"><GitMerge className="size-3" />Merge</button>
                  </div>
                )}
              </header>
              <div className="flex-1 overflow-y-auto px-6 py-5">
                <div className="mx-auto max-w-4xl space-y-5">
                  {error && <p className="rounded-lg border border-[#ff6b6b]/40 bg-[#ff6b6b]/10 px-3 py-2 text-xs text-[#fca5a5]">{error}</p>}
                  {detail.status === 'working' && detail.run_id && (
                    <section><div className="mb-2 font-mono text-[10px] uppercase tracking-[0.18em] text-cyan">Agent working</div><div className="text-bright"><LiveRun runId={detail.run_id} /></div></section>
                  )}
                  {detail.review && (
                    <section className={`rounded-xl border p-4 ${detail.review.verdict === 'looks_good' ? 'border-[#4ade80]/30 bg-[#4ade80]/5' : 'border-[#ffb020]/40 bg-[#ffb020]/5'}`}>
                      <div className={`mb-1 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] ${detail.review.verdict === 'looks_good' ? 'text-[#4ade80]' : 'text-[#ffb020]'}`}>
                        {detail.review.verdict === 'looks_good' ? <Check className="size-3" /> : <TriangleAlert className="size-3" />} Reviewer: {detail.review.verdict.replace('_', ' ')}
                      </div>
                      <p className="text-sm text-bright">{detail.review.summary}</p>
                      {detail.review.issues.length > 0 && (
                        <ul className="mt-2 space-y-1">
                          {detail.review.issues.map((i, k) => (
                            <li key={k} className="text-xs text-dim"><span className="font-mono uppercase text-[#ffb020]">{i.severity}</span> · <span className="font-mono">{i.file}</span>: {i.problem}</li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}
                  {detail.agent_summary && detail.status !== 'working' && (
                    <section>
                      <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.18em] text-cyan">What the agent says it did</div>
                      <div className="text-bright"><Markdown text={detail.agent_summary} /></div>
                    </section>
                  )}
                  {detail.diff !== undefined && detail.diff !== '' && (
                    <section>
                      <div className="mb-2 font-mono text-[10px] uppercase tracking-[0.18em] text-cyan">Exactly what changed</div>
                      {detail.status === 'ready' && <p className="mb-2 text-[12px] text-dim">Something not right? Click any line to leave a note on it, then send it back below.</p>}
                      <DiffView diff={detail.diff} notes={notes}
                        onNote={detail.status === 'ready' ? (k, n) => setNotes((x) => { const y = { ...x }; if (n) y[k] = n; else delete y[k]; return y }) : undefined} />
                    </section>
                  )}
                  {detail.status === 'ready' && (
                    <section className="rounded-xl border border-cyan/30 bg-cyan/[0.04] p-4">
                      <div className="mb-2 flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">
                        <Undo2 className="size-3" />Send it back to fix
                        {(detail.rounds ?? 0) > 0 && <span className="ml-auto normal-case tracking-normal text-dim">sent back {detail.rounds}× so far{detail.last_round ? ` · last time: ${detail.last_round}` : ''}</span>}
                      </div>
                      <textarea value={general} onChange={(e) => setGeneral(e.target.value)} rows={3}
                        placeholder={noteCount ? 'Anything else? (optional)' : 'What should it fix? Or click lines in the diff above to leave notes on them.'}
                        className="w-full resize-y rounded-lg border border-line bg-black/40 p-2 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {noteCount > 0 && <span className="text-[12px] text-cyan">💬 {noteCount} note{noteCount > 1 ? 's' : ''} on lines</span>}
                        {detail.review && detail.review.issues.length > 0 && (
                          <button onClick={reviewerConcerns} className="rounded-lg border border-line px-2.5 py-1 text-[12px] text-dim hover:text-bright">Add the reviewer's concerns</button>
                        )}
                        <button onClick={sendBack} disabled={busy === 'revise' || (!noteCount && !general.trim())}
                          className="ml-auto flex items-center gap-1.5 rounded-lg bg-cyan px-3 py-1.5 text-[12px] font-semibold text-black disabled:opacity-40">
                          {busy === 'revise' ? <Loader2 className="size-3 animate-spin" /> : <Undo2 className="size-3" />}Send back
                        </button>
                      </div>
                      <p className="mt-2 text-[11px] text-dim">The same agent picks up where it left off, in the same copy, and you review again. Nothing touches your project until Merge.</p>
                    </section>
                  )}
                  {['merged', 'discarded', 'no_changes'].includes(detail.status) && (
                    <p className="text-sm text-dim">This change was {detail.status.replace('_', ' ')}{detail.status === 'merged' ? ` into ${detail.base_branch}` : ''}.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
