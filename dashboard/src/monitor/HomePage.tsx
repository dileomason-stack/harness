// Home: only what you need right now. What needs you, today's top 3, your to-do list, plan usage.
// Everything else lives on the Agents tab; the 3D map is one click away ("Show map").
import { ArrowRight, Check, Loader2, Network, Play, Plus, RefreshCw, SquareTerminal } from 'lucide-react'
import { useState } from 'react'
import { usePolling } from '../api'
import { Markdown } from '../components/bits'
import { greeting, timeAgo } from '../format'
import { openAgent, TopBar, type Page } from './TopBar'
import type { Alert, Overview } from './types'

interface Todo { id: number; done: boolean; text: string; added: string; files: string[] }
interface Review { content?: string; note?: string; running?: boolean }

const json = <T,>(url: string) => () => fetch(url).then((r) => r.json() as Promise<T>)
const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })

// The review's "Top 3 today" section only.
function topThree(md: string): string {
  const m = md.match(/##\s*Top 3[^\n]*\n([\s\S]*?)(\n##\s|$)/i)
  return (m ? m[1] : md).trim()
}

// Plain-English labels and colors for each kind of thing that needs you.
const KIND: Record<string, { label: string; tone: string }> = {
  'CLAUDE FINISHED': { label: 'Claude finished', tone: 'text-[#4ade80]' },
  'CHAT REPLIED': { label: 'Chat replied', tone: 'text-[#4ade80]' },
  'TIME FOR A FRESH CHAT': { label: 'This chat is getting long', tone: 'text-[#fb923c]' },
  'HANDING OFF…': { label: 'Moving to a fresh chat…', tone: 'text-cyan' },
  'HAND-OFF FAILED': { label: 'Hand-off failed', tone: 'text-[#ff6b6b]' },
  'CHANGES TO REVIEW': { label: 'Code change to review', tone: 'text-cyan' },
  'NOT POSTED YET': { label: 'Worth posting about', tone: 'text-[#ffb020]' },
  'USE IT OR LOSE IT': { label: 'Weekly usage about to reset', tone: 'text-[#ffb020]' },
  'AT LIMIT': { label: 'Plan limit reached', tone: 'text-[#ff6b6b]' },
  'HOUSE SHOWING': { label: 'House showing', tone: 'text-[#ffb020]' },
  'NEW HOUSES': { label: 'New houses', tone: 'text-cyan' },
}

function Button({ onClick, children, tone = 'cyan' }: { onClick: () => void; children: React.ReactNode; tone?: 'cyan' | 'orange' }) {
  const c = tone === 'orange' ? 'border-[#fb923c]/50 text-[#fb923c] hover:bg-[#fb923c]/10' : 'border-cyan/40 text-cyan hover:bg-cyan/10'
  return <button onClick={onClick} className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium ${c}`}>{children}</button>
}

function NeedsYou({ items, onNavigate, toast }: { items: Alert[]; onNavigate: (p: Page) => void; toast: (s: string) => void }) {
  async function openSession(id: string) {
    const r = await post(`/api/sessions/${id}/open`).then((x) => x.json()).catch(() => null)
    toast(r?.ok ? 'Opened in Terminal.' : "Couldn't open that chat.")
  }
  if (items.length === 0) return <p className="rounded-xl border border-line bg-panel/50 px-4 py-6 text-center text-sm text-dim">Nothing needs you right now.</p>
  return (
    <div className="space-y-2">
      {items.map((a, i) => {
        const k = KIND[a.title] ?? { label: a.title.charAt(0) + a.title.slice(1).toLowerCase(), tone: 'text-dim' }
        return (
          <div key={i} className="flex items-center gap-4 rounded-xl border border-line bg-panel/60 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className={`text-[11px] font-semibold ${k.tone}`}>{k.label} <span className="font-normal text-dim">· {timeAgo(a.ts)}</span></div>
              <div className="truncate text-[14px] font-medium text-bright">{a.subject}</div>
              {a.detail && <div className="truncate text-[12px] text-dim">{a.detail}</div>}
            </div>
            {a.handoff && <Button tone="orange" onClick={() => { post(`/api/sessions/${a.handoff}/handoff`); toast('Writing the handoff note. A fresh chat opens in about 20 seconds.') }}><RefreshCw className="size-3.5" />Hand off</Button>}
            {a.open && <Button onClick={() => openSession(a.open!)}><SquareTerminal className="size-3.5" />Open</Button>}
            {a.change && <Button onClick={() => { try { localStorage.setItem('changeOpen', a.change!) } catch { /* ignore */ } openAgent('code_change', onNavigate) }}>Review</Button>}
            {a.queue && <Button onClick={() => openAgent('later', onNavigate)}>See queue</Button>}
            {a.showcase && <Button onClick={() => openAgent('showcase', onNavigate)}>Draft a post</Button>}
            {a.phone && <a href={'tel:' + a.phone.replace(/[^\d+]/g, '')} className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[#4ade80]/50 px-3 py-1.5 text-[12px] font-medium text-[#4ade80]">Call {a.phone}</a>}
            {a.house && <Button onClick={() => openAgent('house_hunter', onNavigate)}>See houses</Button>}
            {a.title === 'CHAT REPLIED' && <Button onClick={() => onNavigate('ask')}>Read it</Button>}
          </div>
        )
      })}
    </div>
  )
}

function Today({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [review, refresh] = usePolling(json<Review>('/api/review'), 5000)
  return (
    <section className="rounded-xl border border-line bg-panel/60 p-4">
      <div className="mb-2 flex items-center">
        <h2 className="text-[13px] font-semibold text-bright">Today's top 3</h2>
        <span className="ml-2 text-[11px] text-dim">from your daily review</span>
      </div>
      {review?.running ? (
        <p className="flex items-center gap-2 text-sm text-dim"><Loader2 className="size-4 animate-spin text-cyan" />Writing today's review…</p>
      ) : review?.content ? (
        <>
          <div className="text-bright [&_.md]:text-[13.5px] [&_.md]:leading-relaxed"><Markdown text={topThree(review.content)} /></div>
          <button onClick={() => openAgent('daily_review', onNavigate)} className="mt-3 flex items-center gap-1 text-[12px] text-cyan hover:underline">Read the full review<ArrowRight className="size-3" /></button>
        </>
      ) : (
        <button onClick={() => post('/api/review').then(refresh)} className="flex items-center gap-2 rounded-lg border border-cyan/40 px-3 py-2 text-sm text-cyan hover:bg-cyan/10"><Play className="size-4" />Write today's review</button>
      )}
    </section>
  )
}

function Todos() {
  const [data, refresh] = usePolling(json<{ items: Todo[] }>('/api/todo'), 8000)
  const [text, setText] = useState('')
  const open = (data?.items ?? []).filter((t) => !t.done)
  async function add() {
    if (!text.trim()) return
    await post('/api/todo', { text }); setText(''); refresh()
  }
  async function tick(t: Todo) { await post('/api/todo/done', { id: t.id, done: true }); refresh() }
  return (
    <section className="rounded-xl border border-line bg-panel/60 p-4">
      <h2 className="mb-2 text-[13px] font-semibold text-bright">To-do <span className="font-normal text-dim">{open.length || ''}</span></h2>
      <div className="mb-2 flex gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Add something to do…"
          className="min-w-0 flex-1 rounded-lg border border-line bg-black/30 px-3 py-1.5 text-[13px] text-bright outline-none placeholder:text-dim/70 focus:border-cyan/50" />
        <button onClick={add} aria-label="Add" className="rounded-lg border border-line px-2 text-dim hover:text-cyan"><Plus className="size-4" /></button>
      </div>
      {open.length === 0 && <p className="text-[12px] text-dim">Nothing on the list. From your phone, say "remind me to…".</p>}
      <ul className="space-y-1">
        {[...open].reverse().map((t) => (
          <li key={t.id} className="flex items-start gap-2.5 rounded-lg px-1 py-1.5 hover:bg-white/[0.03]">
            <button onClick={() => tick(t)} aria-label="Done" className="group mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2 border-cyan/60 hover:bg-cyan/30">
              <Check className="size-2.5 text-transparent group-hover:text-black" />
            </button>
            <span className="text-[13px] text-bright">{t.text}</span>
            {t.files.length > 0 && <a href={`/api/uploads/${t.files[0]}`} target="_blank" rel="noreferrer" className="shrink-0 text-[11px] text-cyan">📎 {t.files.length}</a>}
            <span className="ml-auto shrink-0 text-[11px] text-dim">{t.added}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Usage({ plan }: { plan: Overview['plan'] }) {
  if (!plan) return null
  const rows = [['Next 5 hours', plan.five_hour], ['This week', plan.week]] as const
  return (
    <section className="rounded-xl border border-line bg-panel/60 p-4">
      <h2 className="mb-3 text-[13px] font-semibold text-bright">Claude plan</h2>
      <div className="space-y-3">
        {rows.map(([label, w]) => w && (
          <div key={label}>
            <div className="mb-1 flex text-[12px] text-dim">{label}
              <span className="ml-auto"><span className="text-bright">{Math.round(w.used * 100)}%</span> used · resets {new Date(w.resets_at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
            </div>
            <div className="h-1.5 rounded-full bg-white/10"><div className={`h-full rounded-full ${w.used > 0.85 ? 'bg-[#fb923c]' : 'bg-cyan'}`} style={{ width: `${Math.min(100, w.used * 100)}%` }} /></div>
          </div>
        ))}
      </div>
    </section>
  )
}

function RunningNow({ overview }: { overview: Overview }) {
  const live = overview.actors.filter((a) => a.status === 'working' || a.status === 'running')
  if (live.length === 0) return null
  return (
    <section>
      <h2 className="mb-2 text-[13px] font-semibold text-bright">Working right now</h2>
      <div className="space-y-1.5">
        {live.map((a) => (
          <div key={a.id} className="flex items-center gap-3 rounded-xl border border-line bg-panel/60 px-4 py-2.5">
            <Loader2 className="size-4 shrink-0 animate-spin text-cyan" />
            <span className="truncate text-[13px] text-bright">{a.label}</span>
            <span className="ml-auto shrink-0 text-[12px] text-dim">{a.project}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

export function HomePage({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [overview] = usePolling(json<Overview>('/api/monitor/overview'), 4000)
  const [msg, setMsg] = useState<string | null>(null)
  const toast = (s: string) => { setMsg(s); setTimeout(() => setMsg(null), 5000) }
  const needs = overview?.needs_you ?? []

  return (
    <div className="monitor flex h-full flex-col font-sans">
      <TopBar active="home" onNavigate={onNavigate} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1180px] px-6 py-6">
          <div className="mb-5 flex items-end">
            <div>
              <h1 className="text-[22px] font-semibold text-bright">{greeting()}, Mason</h1>
              <p className="text-[13px] text-dim">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
            </div>
            <button onClick={() => onNavigate('map')} className="ml-auto flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[12px] text-dim hover:border-cyan/40 hover:text-cyan">
              <Network className="size-3.5" />Show map
            </button>
          </div>

          <div className="grid gap-5 lg:grid-cols-[1fr_400px]">
            <div className="min-w-0 space-y-5">
              <section>
                <h2 className="mb-2 text-[13px] font-semibold text-bright">Needs you <span className="font-normal text-dim">{needs.length || ''}</span></h2>
                {overview ? <NeedsYou items={needs} onNavigate={onNavigate} toast={toast} /> : <Loader2 className="size-4 animate-spin text-dim" />}
              </section>
              {overview && <RunningNow overview={overview} />}
            </div>
            <div className="space-y-5">
              <Today onNavigate={onNavigate} />
              <Todos />
              {overview && <Usage plan={overview.plan} />}
            </div>
          </div>
        </div>
      </div>
      {msg && <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-cyan/40 bg-panel px-4 py-2 text-[13px] text-cyan shadow-lg">{msg}</div>}
    </div>
  )
}
