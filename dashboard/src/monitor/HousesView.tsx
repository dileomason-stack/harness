// Houses from the House hunter, as cards you can act on: Call / Email / Map / Listing, a status you set,
// a note, and upcoming showings with "I'm going" (you get a ping 2 hours before) and Add to calendar.
// Used on the Agents tab (House hunter) and on the phone screen.
import { CalendarPlus, ExternalLink, Mail, MapPin, Phone, RotateCcw, X } from 'lucide-react'
import { useState } from 'react'
import { usePolling } from '../api'

export interface House {
  id: string; address: string; beds?: number; baths?: number; rent?: number; lease_start?: string; distance?: string
  who?: string; phone?: string; email?: string; link?: string; why?: string; fit?: string; showing?: string
  showing_passed?: boolean; status: string; note: string; first_seen: string
}

const STATUS_LABEL: Record<string, string> = {
  new: 'New', want: 'Want to see', called: 'Called', going: 'Going to showing', applied: 'Applied', passed: 'Not for us',
}
const STATUS_TONE: Record<string, string> = {
  new: 'border-cyan/50 text-cyan', want: 'border-[#ffb020]/50 text-[#ffb020]', called: 'border-[#a78bfa]/50 text-[#c4b5fd]',
  going: 'border-[#4ade80]/50 text-[#4ade80]', applied: 'border-[#4ade80]/50 text-[#4ade80]', passed: 'border-line text-dim',
}
type Filter = 'todo' | 'applied' | 'passed' | 'all'
const IN_FILTER: Record<Filter, (h: House) => boolean> = {
  todo: (h) => ['new', 'want', 'called', 'going'].includes(h.status),
  applied: (h) => h.status === 'applied', passed: (h) => h.status === 'passed', all: () => true,
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const money = (n?: number) => (n ? `$${n.toLocaleString()}` : '')
function when(iso: string) {
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' +
    d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}
function leaseDate(s?: string) {
  if (!s) return ''
  const d = new Date(s + 'T12:00')
  return isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
const mapLink = (h: House) => `https://maps.apple.com/?q=${encodeURIComponent(h.address + ', San Luis Obispo, CA')}`
const tel = (p?: string) => (p ? 'tel:' + p.replace(/[^\d+]/g, '') : '')
const mail = (h: House) => `mailto:${h.email}?subject=${encodeURIComponent(`${h.address}: available for the 2027-28 lease?`)}`

function CallButtons({ h, big }: { h: House; big?: boolean }) {
  const size = big ? 'px-3 py-2 text-[13px]' : 'px-2.5 py-1 text-[12px]'
  const btn = `flex items-center gap-1.5 rounded-lg border border-line ${size} text-bright hover:border-cyan/50`
  const call = `flex items-center gap-1.5 rounded-lg border border-[#4ade80]/50 bg-[#4ade80]/10 ${size} font-medium text-[#4ade80]`
  return (
    <div className="flex flex-wrap gap-2">
      {h.phone && tel(h.phone) !== 'tel:' && <a href={tel(h.phone)} className={call}><Phone className="size-3.5" />Call {h.phone}</a>}
      {h.email && <a href={mail(h)} className={btn}><Mail className="size-3.5" />Email</a>}
      <a href={mapLink(h)} target="_blank" rel="noreferrer" className={btn}><MapPin className="size-3.5" />Map</a>
      {h.link && <a href={h.link} target="_blank" rel="noreferrer" className={btn}><ExternalLink className="size-3.5" />Listing</a>}
    </div>
  )
}

function Card({ h, onChange, people }: { h: House; onChange: () => void; people: number }) {
  const [note, setNote] = useState(h.note)
  const each = h.rent && h.beds ? Math.round(h.rent / Math.max(h.beds, people)) : 0
  async function set(body: object) { await post(`/api/houses/${h.id}`, body); onChange() }
  return (
    <div className={`rounded-xl border bg-panel/60 p-4 ${h.status === 'passed' ? 'border-line opacity-60' : h.fit === 'best' ? 'border-cyan/30' : 'border-line'}`}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-bright">{h.address}</span>
            {h.status === 'new' && <span className="rounded bg-cyan/15 px-1.5 py-px font-mono text-[9px] text-cyan">NEW</span>}
            {h.fit === 'close' && <span className="rounded border border-line px-1.5 py-px text-[10px] text-dim">close, but</span>}
          </div>
          <div className="mt-0.5 text-[13px] text-dim">
            {[h.beds && h.baths ? `${h.beds} bd / ${h.baths} ba` : '', h.rent ? `${money(h.rent)}/mo` + (each ? ` (${money(each)} each)` : '') : '',
              h.lease_start ? `lease starts ${leaseDate(h.lease_start)}` : '', h.distance].filter(Boolean).join(' · ')}
          </div>
        </div>
        <select value={h.status} onChange={(e) => set({ status: e.target.value })}
          className={`rounded-full border bg-black/40 px-2.5 py-1 text-[12px] outline-none ${STATUS_TONE[h.status] ?? 'border-line text-dim'}`}>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {h.status === 'passed' ? (
          <button onClick={() => set({ status: 'new' })} title="Put it back in To do"
            className="flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] text-dim hover:text-bright">
            <RotateCcw className="size-3.5" />Bring back
          </button>
        ) : (
          <button onClick={() => set({ status: 'passed' })} title="Hide it, stop pinging about it, and tell the House hunter to skip it"
            className="flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] text-dim hover:border-[#ff6b6b]/50 hover:text-[#ff6b6b]">
            <X className="size-3.5" />Not a fit
          </button>
        )}
      </div>
      {h.why && <p className="mt-2 text-[13px] text-bright/90">{h.why}</p>}
      {h.showing && !h.showing_passed && <p className="mt-1 text-[12.5px] text-[#ffb020]">Showing {when(h.showing)}</p>}
      <p className="mt-2 text-[12px] text-dim">{h.who || 'Contact not found'}{!h.phone && !h.email ? ': reply on the listing' : ''}</p>
      <div className="mt-2"><CallButtons h={h} /></div>
      <input value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== h.note && set({ note })}
        placeholder="Notes (e.g. called, they're showing it Dec 2; ask about parking)"
        className="mt-3 w-full rounded-lg border border-line bg-black/30 px-2.5 py-1.5 text-[12.5px] text-bright outline-none placeholder:text-dim/60 focus:border-cyan/50" />
    </div>
  )
}

// One line under the title: how many places, and the next showing.
export function HouseSummary() {
  const [data] = usePolling(() => fetch('/api/houses').then((r) => r.json() as Promise<{ houses: House[] }>), 30000)
  const all = (data?.houses ?? []).filter((h) => h.status !== 'passed')
  const next = all.filter((h) => h.showing && !h.showing_passed).sort((a, b) => a.showing!.localeCompare(b.showing!))[0]
  if (!data) return null
  return (
    <p className="mt-1 text-[13.5px] text-dim">
      {all.length} place{all.length === 1 ? '' : 's'} · {all.filter((h) => h.status === 'new').length} new
      {next && <> · next showing <span className="text-[#ffb020]">{when(next.showing!)}</span>, {next.address}</>}
      {' '}· searches again every Saturday
    </p>
  )
}

export function HousesView({ compact = false }: { compact?: boolean }) {
  const [data, refresh] = usePolling(() => fetch('/api/houses').then((r) => r.json() as Promise<{ houses: House[] }>), 15000)
  const [filter, setFilter] = useState<Filter>('todo')
  const all = data?.houses ?? []
  const people = 3
  const upcoming = all.filter((h) => h.showing && !h.showing_passed && h.status !== 'passed')
  const shown = all.filter(IN_FILTER[filter])

  async function going(h: House) {
    await post(`/api/houses/${h.id}`, { status: h.status === 'going' ? 'want' : 'going' })
    refresh()
  }

  if (!data) return null
  if (all.length === 0) return <p className="text-[13px] text-dim">No houses yet. The next search fills this in.</p>
  return (
    <div id="houses" className="space-y-4">
      {upcoming.length > 0 && (
        <section className="rounded-xl border border-[#ffb020]/30 bg-[#ffb020]/[0.04] p-3">
          <div className="mb-2 text-[12px] font-semibold text-[#ffb020]">Showings coming up · be early, they don't wait</div>
          <ul className="space-y-2">
            {upcoming.map((h) => (
              <li key={h.id} className={compact ? 'border-b border-white/5 pb-2 last:border-0' : 'flex flex-wrap items-center gap-x-3 gap-y-1.5'}>
                <span className={`shrink-0 text-[13px] font-semibold text-bright ${compact ? 'block' : 'w-[150px]'}`}>{when(h.showing!)}</span>
                <span className={`min-w-0 truncate text-[13px] text-bright ${compact ? 'mb-1.5 block' : 'flex-1'}`}>{h.address} <span className="text-dim">{money(h.rent)}</span></span>
                <span className="inline-flex gap-2">
                <button onClick={() => going(h)}
                  className={`rounded-full border px-2.5 py-1 text-[12px] ${h.status === 'going' ? 'border-[#4ade80]/60 bg-[#4ade80]/10 text-[#4ade80]' : 'border-line text-dim hover:text-bright'}`}>
                  {h.status === 'going' ? "✓ I'm going (ping 2h before)" : "I'm going"}
                </button>
                <a href={`/api/houses/${h.id}/showing.ics`} className="flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[12px] text-dim hover:text-bright">
                  <CalendarPlus className="size-3.5" />Calendar
                </a>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap gap-1.5">
        {(['todo', 'applied', 'passed', 'all'] as Filter[]).map((f) => (
          <button key={f} onClick={() => setFilter(f)}
            className={`rounded-full px-3 py-1 text-[12px] ${filter === f ? 'bg-cyan/15 text-cyan' : 'text-dim hover:text-bright'}`}>
            {{ todo: 'To do', applied: 'Applied', passed: 'Not for us', all: 'All' }[f]} ({all.filter(IN_FILTER[f]).length})
          </button>
        ))}
      </div>
      <div className={compact ? 'space-y-3' : 'grid gap-3 xl:grid-cols-2'}>
        {shown.map((h) => <Card key={h.id + h.status} h={h} onChange={refresh} people={people} />)}
        {shown.length === 0 && <p className="text-[13px] text-dim">Nothing here.</p>}
      </div>
    </div>
  )
}
