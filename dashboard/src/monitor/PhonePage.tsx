// The phone screen: say or type something, the harness decides what to do with it.
// Built for one thumb: a big box at the top, your to-do list, what needs you, and plan usage.
import { ArrowUp, Check, FileText, Loader2, Monitor, Paperclip, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePolling } from '../api'
import { Markdown } from '../components/bits'
import { timeAgo } from '../format'
import { HouseSummary, HousesView } from './HousesView'
import { PhonePings } from './PhonePings'
import type { Overview } from './types'

interface Plan { action: string; summary: string; decided_by: string; needs_ok: boolean }
interface Todo { id: number; done: boolean; text: string; added: string; files: string[] }
interface Upload { path: string; name: string }

const isImage = (p: string) => /\.(png|jpe?g|gif|webp)$/i.test(p)

function Attachment({ path }: { path: string }) {
  // Tap to open full size. Images show as thumbnails, other files as a name.
  return (
    <a href={`/api/uploads/${path}`} target="_blank" rel="noreferrer" className="block">
      {isImage(path)
        ? <img src={`/api/uploads/${path}`} alt="" className="h-16 w-16 rounded-lg border border-line object-cover" />
        : <span className="flex items-center gap-1 rounded-lg border border-line px-2 py-1 text-[11px] text-dim"><FileText className="size-3" />{path.split('/').pop()}</span>}
    </a>
  )
}
type Shown = { kind: 'ask'; plan: Plan } | { kind: 'done'; message?: string; text?: string; thread?: string } | { kind: 'error'; message: string } | null

function Reply({ threadId }: { threadId: string }) {
  // A chat started from the phone: wait for its answer and show it right here.
  const [answer, setAnswer] = useState<{ text: string; by: string } | null>(null)
  useEffect(() => {
    let stop = false
    async function poll() {
      while (!stop) {
        const t = await fetch(`/api/threads/${threadId}`).then((r) => r.json()).catch(() => null)
        const runId = t?.turns?.at(-1)?.run_id
        if (runId) {
          const r = await fetch(`/api/runs/${runId}`).then((x) => x.json()).catch(() => null)
          if (r?.done) { setAnswer({ text: r.result || '(no answer)', by: r.provider }); return }
        }
        await new Promise((res) => setTimeout(res, 1500))
      }
    }
    poll()
    return () => { stop = true }
  }, [threadId])
  if (!answer) return <p className="flex items-center gap-2 text-sm text-dim"><Loader2 className="size-4 animate-spin" />Thinking…</p>
  return (
    <div>
      <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-dim">answered by {answer.by}</div>
      <div className="text-[15px] leading-relaxed text-bright"><Markdown text={answer.text} /></div>
    </div>
  )
}

export function PhonePage({ onDesktop }: { onDesktop: () => void }) {
  // Two tabs: Home and Houses. A ping about houses opens /#houses, straight to Houses.
  const [tab, setTab] = useState<'home' | 'houses'>(() => (location.hash === '#houses' ? 'houses' : 'home'))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<Shown>(null)
  const [overview] = usePolling(() => fetch('/api/monitor/overview').then((r) => r.json() as Promise<Overview>), 5000)
  const [todos, refreshTodos] = usePolling(() => fetch('/api/todo').then((r) => r.json() as Promise<{ items: Todo[] }>), 10000)
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<Upload[]>([])
  const [uploading, setUploading] = useState(false)

  async function attach(list: FileList | null) {
    if (!list) return
    setUploading(true)
    for (const file of Array.from(list)) {
      if (file.size > 30 * 1024 * 1024) { setShown({ kind: 'error', message: `${file.name} is over 30 MB.` }); continue }
      const data_b64 = await new Promise<string>((resolve) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
        r.readAsDataURL(file)
      })
      const res = await fetch('/api/uploads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: file.name || 'photo.jpg', data_b64 }) })
      const body = await res.json().catch(() => ({}))
      if (res.ok) setFiles((f) => [...f, body])
      else setShown({ kind: 'error', message: body.detail ?? `Couldn't attach ${file.name}` })
    }
    setUploading(false)
    if (picker.current) picker.current.value = ''
  }

  async function post(url: string, body: unknown) {
    setBusy(true)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json()
      if (!res.ok) setShown({ kind: 'error', message: data.detail ?? 'Something went wrong.' })
      else if (!data.done) setShown({ kind: 'ask', plan: data.plan })
      else {
        setShown({ kind: 'done', message: data.result?.message, text: data.result?.text, thread: data.result?.thread_id })
        setText('')
        setFiles([])
        refreshTodos()
      }
    } catch {
      setShown({ kind: 'error', message: "Can't reach the harness. Is your Mac awake?" })
    } finally { setBusy(false) }
  }

  async function tick(t: Todo) {
    await fetch('/api/todo/done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: t.id, done: !t.done }) })
    refreshTodos()
  }

  const open = (todos?.items ?? []).filter((t) => !t.done)
  const recentlyDone = (todos?.items ?? []).filter((t) => t.done).slice(-3)
  const needs = (overview?.needs_you ?? []).filter((a) => !a.title.startsWith('NOT POSTED'))
  const plan = overview?.plan

  return (
    <div className="monitor min-h-full bg-[#03060c] px-4 pb-10 pt-[max(1rem,env(safe-area-inset-top))] font-sans">
      <header className="mb-3 flex items-center">
        <span className="font-mono text-[13px] font-semibold tracking-[0.3em] text-cyan">HARNESS</span>
        <button onClick={onDesktop} className="ml-auto flex items-center gap-1 font-mono text-[10px] text-dim"><Monitor className="size-3" />full dashboard</button>
      </header>
      <div className="mb-4 grid grid-cols-2 rounded-xl bg-white/[0.04] p-1">
        {(['home', 'houses'] as const).map((t) => (
          <button key={t} onClick={() => { setTab(t); window.scrollTo(0, 0) }}
            className={`rounded-lg py-2 text-[14px] font-medium ${tab === t ? 'bg-cyan/15 text-cyan' : 'text-dim'}`}>
            {t === 'home' ? 'Home' : 'Houses'}
          </button>
        ))}
      </div>
      {tab === 'houses' ? (
        <>
          <h1 className="text-[20px] font-semibold text-bright">Houses for next year</h1>
          <div className="mb-4"><HouseSummary /></div>
          <HousesView compact />
        </>
      ) : (<>

      {/* Say or type anything. The keyboard's mic button does dictation. */}
      <div className="rounded-2xl border border-cyan/30 bg-panel/80 p-3">
        <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} rows={3}
          placeholder="Remind me to… · Remember that… · Ask anything…"
          className="w-full resize-none bg-transparent text-[16px] leading-snug text-bright outline-none placeholder:text-dim/70" />
        {(files.length > 0 || uploading) && (
          <div className="mb-2 flex flex-wrap gap-2">
            {files.map((f) => (
              <div key={f.path} className="relative">
                <Attachment path={f.path} />
                <button onClick={() => setFiles((x) => x.filter((y) => y.path !== f.path))} aria-label="Remove"
                  className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-[#333] text-white"><X className="size-3" /></button>
              </div>
            ))}
            {uploading && <span className="flex h-16 w-16 items-center justify-center rounded-lg border border-line"><Loader2 className="size-5 animate-spin text-dim" /></span>}
          </div>
        )}
        <div className="flex items-center gap-2">
          <input ref={picker} type="file" multiple accept="image/*,application/pdf,.txt,.md,.csv" className="hidden" onChange={(e) => attach(e.target.files)} />
          <button onClick={() => picker.current?.click()} aria-label="Attach a screenshot or file"
            className="flex size-10 items-center justify-center rounded-full border border-line text-dim"><Paperclip className="size-5" /></button>
          <span className="text-[11px] leading-tight text-dim">Mic on your keyboard to talk<br />📎 for screenshots &amp; files</span>
          <button disabled={busy || uploading || (!text.trim() && files.length === 0)} onClick={() => post('/api/command', { text, files: files.map((f) => f.path) })}
            className="ml-auto flex size-10 items-center justify-center rounded-full bg-cyan text-black disabled:opacity-40">
            {busy ? <Loader2 className="size-5 animate-spin" /> : <ArrowUp className="size-5" />}
          </button>
        </div>
      </div>

      {shown && (
        <div className={`mt-3 rounded-2xl border p-3 ${shown.kind === 'error' ? 'border-[#ff6b6b]/40' : 'border-line'} bg-panel/60`}>
          {shown.kind === 'error' && <p className="text-sm text-[#ff6b6b]">{shown.message}</p>}
          {shown.kind === 'ask' && (
            <>
              <p className="text-[14px] text-bright">{shown.plan.summary}</p>
              <div className="mt-3 flex gap-2">
                <button onClick={() => post('/api/command/run', shown.plan)} className="flex-1 rounded-xl bg-cyan py-2.5 text-sm font-semibold text-black">Do it</button>
                <button onClick={() => setShown(null)} className="flex-1 rounded-xl border border-line py-2.5 text-sm text-dim">Cancel</button>
              </div>
            </>
          )}
          {shown.kind === 'done' && (
            <>
              {shown.message && !shown.thread && <p className="flex items-center gap-2 text-[14px] text-[#4ade80]"><Check className="size-4" />{shown.message}</p>}
              {shown.thread && <Reply threadId={shown.thread} />}
              {shown.text && <div className="mt-1 text-[14px] text-bright"><Markdown text={shown.text} /></div>}
            </>
          )}
        </div>
      )}

      <section className="mt-5">
        <h2 className="mb-2 font-mono text-[11px] uppercase tracking-[0.2em] text-cyan">To-do · {open.length}</h2>
        {open.length === 0 && <p className="text-sm text-dim">Nothing. Say "remind me to…" to add one.</p>}
        <ul className="space-y-1.5">
          {[...open].reverse().map((t) => (
            <li key={t.id} className="flex items-start gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
              <button onClick={() => tick(t)} aria-label="Done" className="mt-0.5 size-5 shrink-0 rounded-full border-2 border-cyan/60" />
              <div className="min-w-0">
                <span className="text-[15px] text-bright">{t.text}</span>
                {t.files.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{t.files.map((f) => <Attachment key={f} path={f} />)}</div>}
              </div>
              <span className="ml-auto shrink-0 font-mono text-[10px] text-dim">{t.added}</span>
            </li>
          ))}
          {recentlyDone.map((t) => (
            <li key={t.id} className="flex items-start gap-3 px-3 py-1.5 opacity-50">
              <button onClick={() => tick(t)} aria-label="Not done" className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-cyan/60"><Check className="size-3 text-black" /></button>
              <span className="text-[14px] text-dim line-through">{t.text}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-5">
        <h2 className="mb-2 font-mono text-[11px] uppercase tracking-[0.2em] text-cyan">Needs you · {needs.length}</h2>
        {needs.length === 0 && <p className="text-sm text-dim">Nothing waiting.</p>}
        <ul className="space-y-1.5">
          {needs.slice(0, 6).map((a, i) => (
            <li key={i} className="rounded-xl bg-white/[0.03] px-3 py-2.5">
              <div className="flex font-mono text-[10px] text-[#fb923c]">{a.title}<span className="ml-auto text-dim">{timeAgo(a.ts)}</span></div>
              <div className="mt-0.5 text-[14px] text-bright">{a.subject}</div>
              {a.phone && <a href={'tel:' + a.phone.replace(/[^\d+]/g, '')} className="mt-2 inline-block rounded-lg border border-[#4ade80]/50 px-3 py-1.5 text-xs text-[#4ade80]">Call {a.phone}</a>}
              {a.handoff && (
                <button onClick={() => fetch(`/api/sessions/${a.handoff}/handoff`, { method: 'POST' })}
                  className="mt-2 rounded-lg border border-[#fb923c]/50 px-3 py-1.5 text-xs text-[#fb923c]">Hand off to a fresh chat</button>
              )}
            </li>
          ))}
        </ul>
      </section>


      {plan && (
        <section className="mt-5 space-y-2">
          <h2 className="font-mono text-[11px] uppercase tracking-[0.2em] text-cyan">Claude plan</h2>
          {([['5 hours', plan.five_hour], ['Week', plan.week]] as const).map(([label, w]) => w && (
            <div key={label}>
              <div className="mb-1 flex text-xs text-dim">{label}<span className="ml-auto">{Math.round(w.used * 100)}% used</span></div>
              <div className="h-1.5 rounded-full bg-white/10"><div className="h-full rounded-full bg-cyan" style={{ width: `${Math.min(100, w.used * 100)}%` }} /></div>
            </div>
          ))}
        </section>
      )}
      <PhonePings />
      </>)}
    </div>
  )
}
