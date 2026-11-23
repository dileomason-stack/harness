// Brain: read and edit your notes, follow [[links]], see backlinks, and approve or reject
// changes that Claude suggested.
import { Check, FileText, FolderOpen, Loader2, Pencil, Plus, Save, Search, Sparkles, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { usePolling, useRunStream } from '../api'
import { timeAgo } from '../format'
import { ScheduleLine } from './ScheduleLine'
import { TopBar, type Page } from './TopBar'

interface NoteRow { path: string; title: string; folder: string; updated: string; links: number; size: number }
interface Suggestion { id: string; note: string; mode: 'append' | 'replace'; content: string; reason: string; source: string; created_at: string }
interface NoteDetail { path: string; title: string; content: string; links: string[]; backlinks: string[]; pending: Suggestion[] }

const FOLDER_ORDER = ['.', 'daily', 'projects', 'releases', 'notes', 'chats', 'sessions']
const FOLDER_LABEL: Record<string, string> = { '.': 'Core', projects: 'Projects', sessions: 'Session summaries', chats: 'Chats (Ask + saved)', daily: 'Daily reviews', notes: 'Notes', releases: 'Release checks' }

const get = <T,>(path: string) => () => fetch(path).then((r) => r.json() as Promise<T>)

// [[Note name]] becomes a clickable link inside the rendered note.
function withWikiLinks(text: string) {
  return text.replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, (_m, name: string) => `[${name.trim()}](#note:${encodeURIComponent(name.trim())})`)
}

function NoteMarkdown({ text, onLink }: { text: string; onLink: (name: string) => void }) {
  return (
    <div className="md text-bright">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
        a: ({ href, children }) => href?.startsWith('#note:')
          ? <a href={href} onClick={(e) => { e.preventDefault(); onLink(decodeURIComponent(href.slice(6))) }}>{children}</a>
          : <a href={href} target="_blank" rel="noreferrer">{children}</a>,
      }}>{withWikiLinks(text)}</ReactMarkdown>
    </div>
  )
}

export function BrainPage({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [notes, refreshNotes] = usePolling(get<NoteRow[]>('/api/brain/notes'), 5000)
  const [suggestions, refreshSuggestions] = usePolling(get<Suggestion[]>('/api/brain/suggestions'), 5000)
  const [open, setOpen] = useState(() => {
    try { const n = localStorage.getItem('brainOpen'); localStorage.removeItem('brainOpen'); return n || 'me.md' } catch { return 'me.md' }
  })
  const [creating, setCreating] = useState(false)
  const [learnRun, setLearnRun] = useState<string | null>(null)
  const learnItems = useRunStream(learnRun)
  const learnDone = learnItems.some((i) => i.kind === 'end')
  useEffect(() => { if (learnDone) { refreshSuggestions(); setTimeout(() => setLearnRun(null), 1500) } }, [learnDone]) // eslint-disable-line react-hooks/exhaustive-deps

  async function learn() {
    const res = await fetch('/api/brain/learn', { method: 'POST' })
    if (res.ok) setLearnRun((await res.json()).run_id)
  }
  const [newNote, setNewNote] = useState({ kind: 'chats', title: '', content: '' })
  const [note, setNote] = useState<NoteDetail | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ note: string; title: string; snippet: string[] }[] | null>(null)

  const loadNote = (path: string) =>
    fetch(`/api/brain/note?path=${encodeURIComponent(path)}`).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d) { setNote(d); setOpen(d.path) }
    })
  useEffect(() => { loadNote(open); setEditing(false) }, [open])

  useEffect(() => {
    if (!query.trim()) { setResults(null); return }
    const id = setTimeout(() => fetch(`/api/brain/search?q=${encodeURIComponent(query)}`).then((r) => r.json()).then(setResults), 200)
    return () => clearTimeout(id)
  }, [query])

  const groups = useMemo(() => {
    const g = new Map<string, NoteRow[]>()
    for (const n of notes ?? []) g.set(n.folder, [...(g.get(n.folder) ?? []), n])
    for (const [k, list] of g) g.set(k, k === 'sessions' || k === 'chats' || k === 'daily' || k === 'releases' ? [...list].sort((a, b) => b.updated.localeCompare(a.updated)) : list)
    return [...g.entries()].sort((a, b) => {
      const ia = FOLDER_ORDER.indexOf(a[0]), ib = FOLDER_ORDER.indexOf(b[0])
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    })
  }, [notes])

  async function save() {
    if (!note) return
    await fetch('/api/brain/note', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: note.path, content: draft }) })
    setEditing(false)
    loadNote(note.path)
    refreshNotes()
  }

  async function decide(id: string, decision: 'approve' | 'reject') {
    await fetch(`/api/brain/suggestions/${id}/${decision}`, { method: 'POST' })
    refreshSuggestions()
    if (note) loadNote(note.path)
  }

  const openByName = (name: string) => setOpen(name)

  async function createNote() {
    if (!newNote.title.trim() || !newNote.content.trim()) return
    const res = await fetch('/api/brain/notes', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ folder: newNote.kind, title: newNote.title, content: newNote.content }) })
    if (res.ok) {
      const { path } = await res.json()
      setCreating(false)
      setNewNote({ kind: 'chats', title: '', content: '' })
      refreshNotes()
      setOpen(path)
    }
  }

  return (
    <div className="monitor flex h-full flex-col font-sans">
      <TopBar active="brain" subtitle="BRAIN" onNavigate={onNavigate}>
        <span>{notes?.length ?? 0} NOTES</span>
        {!!suggestions?.length && <span className="text-[#ffb020]">{suggestions.length} TO REVIEW</span>}
      </TopBar>
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Notes list */}
        <aside className="flex w-[270px] shrink-0 flex-col rounded-xl border border-line bg-panel/80">
          <button onClick={() => setCreating(true)}
            className="mx-3 mt-3 flex items-center justify-center gap-2 rounded-lg border border-cyan/40 py-2 text-xs font-semibold text-cyan hover:bg-cyan/10">
            <Plus className="size-4" /> New note
          </button>
          <div className="m-3 flex items-center gap-2 rounded-lg border border-line bg-black/30 px-2.5 py-1.5 focus-within:border-cyan/50">
            <Search className="size-3.5 text-dim" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the brain…"
              className="w-full bg-transparent text-xs text-bright placeholder:text-dim/70 focus:outline-none" />
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-3">
            {results ? (
              <ul className="space-y-1">
                {results.length === 0 && <li className="px-2 text-xs text-dim">No matches.</li>}
                {results.map((r) => (
                  <li key={r.note}>
                    <button onClick={() => setOpen(r.note)} className="w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-white/[0.04]">
                      <div className="truncate text-xs font-medium text-bright">{r.title}</div>
                      <div className="truncate text-[10px] text-dim">{r.snippet[0]}</div>
                    </button>
                  </li>
                ))}
              </ul>
            ) : groups.map(([folder, list]) => (
              <div key={folder} className="mb-3">
                <div className="flex items-center gap-1.5 px-2 pb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-dim">
                  <FolderOpen className="size-3" />{FOLDER_LABEL[folder] ?? folder}<span className="text-dim/60">{list.length}</span>
                </div>
                {list.slice(0, folder === 'chats' || folder === 'sessions' ? 12 : 50).map((n) => (
                  <button key={n.path} onClick={() => { setCreating(false); setOpen(n.path) }}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left ${open === n.path ? 'bg-cyan/10 text-cyan' : 'text-bright hover:bg-white/[0.04]'}`}>
                    <FileText className="size-3.5 shrink-0 opacity-60" />
                    <span className="truncate text-xs">{n.title}</span>
                    {suggestions?.some((s) => s.note === n.path) && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-[#ffb020]" />}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </aside>

        {/* The note (or the new-note form) */}
        <main className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-panel/60">
          {creating && (
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <div className="mx-auto max-w-3xl space-y-3">
                <div className="font-mono text-[11px] tracking-[0.25em] text-cyan">NEW NOTE</div>
                <div className="flex gap-2">
                  {([['chats', 'Saved chat (from claude.ai)'], ['notes', 'Note']] as const).map(([k, label]) => (
                    <button key={k} onClick={() => setNewNote({ ...newNote, kind: k })}
                      className={`rounded-lg border px-3 py-1 text-xs ${newNote.kind === k ? 'border-cyan/60 text-cyan' : 'border-line text-dim hover:text-bright'}`}>{label}</button>
                  ))}
                </div>
                <input value={newNote.title} onChange={(e) => setNewNote({ ...newNote, title: e.target.value })} placeholder="Title (e.g. TA position application)"
                  className="w-full rounded-lg border border-line bg-black/40 px-3 py-2 text-sm text-bright placeholder:text-dim/70 focus:border-cyan/50 focus:outline-none" />
                <textarea value={newNote.content} onChange={(e) => setNewNote({ ...newNote, content: e.target.value })}
                  placeholder={newNote.kind === 'chats' ? 'Paste the chat here (select all in the claude.ai chat, copy, paste)…' : 'Write anything you want your chats and agents to know…'}
                  className="h-[50vh] w-full resize-none rounded-lg border border-line bg-black/40 p-3 font-mono text-xs leading-relaxed text-bright placeholder:text-dim/70 focus:border-cyan/50 focus:outline-none" />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setCreating(false)} className="rounded-lg border border-line px-3 py-1 text-xs text-dim hover:text-bright">Cancel</button>
                  <button onClick={createNote} disabled={!newNote.title.trim() || !newNote.content.trim()}
                    className="flex items-center gap-1 rounded-lg bg-cyan px-3 py-1 text-xs font-semibold text-black disabled:opacity-30"><Save className="size-3" />Save to brain</button>
                </div>
              </div>
            </div>
          )}
          {note && !creating && (
            <>
              <header className="flex items-center gap-3 border-b border-line px-6 py-3">
                <div className="min-w-0">
                  <div className="truncate text-base font-semibold text-bright">{note.title}</div>
                  <div className="font-mono text-[10px] text-dim">brain/{note.path}</div>
                </div>
                <div className="ml-auto flex gap-2">
                  {editing ? (
                    <>
                      <button onClick={() => setEditing(false)} className="rounded-lg border border-line px-3 py-1 text-xs text-dim hover:text-bright">Cancel</button>
                      <button onClick={save} className="flex items-center gap-1 rounded-lg bg-cyan px-3 py-1 text-xs font-semibold text-black"><Save className="size-3" />Save</button>
                    </>
                  ) : (
                    <button onClick={() => { setDraft(note.content); setEditing(true) }}
                      className="flex items-center gap-1 rounded-lg border border-line px-3 py-1 text-xs text-dim hover:text-bright"><Pencil className="size-3" />Edit</button>
                  )}
                </div>
              </header>
              <div className="flex-1 overflow-y-auto px-6 py-5">
                <div className="mx-auto max-w-3xl">
                  {editing ? (
                    <textarea value={draft} onChange={(e) => setDraft(e.target.value)}
                      className="h-[60vh] w-full resize-none rounded-lg border border-line bg-black/40 p-4 font-mono text-xs leading-relaxed text-bright focus:border-cyan/50 focus:outline-none" />
                  ) : <NoteMarkdown text={note.content} onLink={openByName} />}
                </div>
              </div>
            </>
          )}
        </main>

        {/* Links + suggestions */}
        <aside className="w-[300px] shrink-0 space-y-3 overflow-y-auto">
          <section className="rounded-xl border border-line bg-panel/80 p-3">
            <div className="mb-2 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">
              <Sparkles className="size-3" /> To review <span className="ml-auto text-dim">{suggestions?.length ?? 0}</span>
            </div>
            <button onClick={learn} disabled={!!learnRun} title="The brain gardener reads the last 7 days (sessions, chats, reviews) and suggests what to remember"
              className="mb-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-cyan/40 py-1.5 text-[11px] font-semibold text-cyan hover:bg-cyan/10 disabled:opacity-60">
              {learnRun ? <><Loader2 className="size-3.5 animate-spin" />{learnDone ? 'Done' : 'Reading the last 7 days…'}</> : <><Sparkles className="size-3.5" />Learn from recent work</>}
            </button>
            <div className="-mt-1 mb-2.5"><ScheduleLine job="gardener" /></div>
            {(suggestions ?? []).length === 0 && <p className="text-xs text-dim">Nothing to review. Suggestions from Claude and the brain gardener wait here for you.</p>}
            <div className="space-y-2">
              {(suggestions ?? []).map((s) => (
                <div key={s.id} className="rounded-lg border border-[#ffb020]/30 bg-white/[0.02] p-2.5">
                  <button onClick={() => setOpen(s.note)} className="truncate font-mono text-[10px] text-[#ffb020] hover:underline">{s.mode === 'replace' ? 'REPLACE' : 'ADD TO'} brain/{s.note}</button>
                  <p className="mt-1 text-[11px] text-bright">{s.reason}</p>
                  <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/40 p-2 font-mono text-[10px] text-[#4ade80]">{s.content}</pre>
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[10px] text-dim">{s.source} · {timeAgo(s.created_at)}</span>
                    <button onClick={() => decide(s.id, 'reject')} className="ml-auto flex items-center gap-1 rounded border border-line px-2 py-0.5 text-[10px] text-dim hover:text-[#ff6b6b]"><X className="size-3" />Reject</button>
                    <button onClick={() => decide(s.id, 'approve')} className="flex items-center gap-1 rounded bg-[#4ade80] px-2 py-0.5 text-[10px] font-semibold text-black"><Check className="size-3" />Approve</button>
                  </div>
                </div>
              ))}
            </div>
          </section>
          {note && (['links', 'backlinks'] as const).map((k) => (
            <section key={k} className="rounded-xl border border-line bg-panel/80 p-3">
              <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-cyan">{k === 'links' ? 'Links to' : 'Linked from'}</div>
              {note[k].length === 0 ? <p className="text-xs text-dim">None</p> : (
                <ul className="space-y-0.5">
                  {note[k].map((p) => (
                    <li key={p}><button onClick={() => setOpen(p)} className="truncate text-xs text-bright hover:text-cyan">{p.replace(/\.md$/, '')}</button></li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </aside>
      </div>
    </div>
  )
}
