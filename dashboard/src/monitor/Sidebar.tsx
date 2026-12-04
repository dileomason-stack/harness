// The left sidebar (Orca-style): one place to jump between tabs. Each chat has a stick figure:
// running = Claude is working, jumping + waving = it finished and you haven't looked yet.
import { Bot, Brain, House, LayoutGrid, MessageSquare, Network, PanelLeftClose, PanelLeftOpen, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePolling } from '../api'
import { liveTabs, LOCAL, LONG, selectTab, state, TIRED, useGrid, useSelectedTab, type Tab as Chat } from './codeTabs'
import { StickFigure, type FigureMode } from './StickFigure'
import type { Page, Tab } from './TopBar'
import type { Overview } from './types'

const ITEMS: { id: Tab; label: string; icon: typeof Brain }[] = [
  { id: 'map', label: 'Map', icon: Network },
  { id: 'code', label: 'Code', icon: SquareTerminal },
  { id: 'houses', label: 'Houses', icon: House },
  { id: 'ask', label: 'Ask', icon: MessageSquare },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'brain', label: 'Brain', icon: Brain },
]

const SEEN_KEY = 'chatsToReview'
const loadReview = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') } catch { return [] } }

/** Chats that finished working while you weren't looking at them. Cleared when you open the chat. */
function useToReview(list: Chat[], watching: string | null): string[] {
  const [review, setReview] = useState<string[]>(loadReview)
  const last = useRef<Record<string, string>>({})
  useEffect(() => {
    const done = list.filter((c) => last.current[c.id] === 'working' && c.status !== 'working' && c.id !== watching).map((c) => c.id)
    last.current = Object.fromEntries(list.map((c) => [c.id, c.status]))
    setReview((r) => {
      const next = [...new Set([...r, ...done])].filter((id) => id !== watching && list.some((c) => c.id === id && c.status !== 'working'))
      return next.length === r.length && next.every((id, i) => id === r[i]) ? r : next
    })
  }, [list, watching])
  useEffect(() => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(review)) } catch { /* ignore */ } }, [review])
  return review
}

/** What the chat's stick figure should be doing, its color, and the hover text. Once a chat is long it stays red
 *  whatever it's doing (running, waving, fallen), until it's handed off; only a popup's "?" keeps its orange. */
function figure(c: Chat, toReview: boolean): { mode: FigureMode; color: string; tip: string } {
  const f = baseFigure(c, toReview)
  if (c.context >= LONG && f.mode !== 'ask' && f.mode !== 'slump')
    return { ...f, color: '#ff5d5d', tip: `${f.tip} · chat is long: hand it off` }
  return f
}

function baseFigure(c: Chat, toReview: boolean): { mode: FigureMode; color: string; tip: string } {
  if (c.asking) return { mode: 'ask', color: '#fb8a3c', tip: 'Waiting for your permission' }
  if (c.failed && c.status !== 'working') return { mode: 'fall', color: '#ff5d5d', tip: 'Something failed: take a look' }
  if (c.status === 'working') return { mode: 'run', color: '#4ade80', tip: c.context >= TIRED ? 'Working (chat getting long)' : 'Working' }
  if (toReview) return { mode: 'wave', color: '#ffb020', tip: 'Done: take a look' }
  if (c.context >= LONG) return { mode: 'slump', color: '#ff5d5d', tip: 'Getting long: hand it off' }
  return { mode: 'stand', color: '#8b9bb0', tip: state(c).text }
}

const TAB_OF: Partial<Record<Page, Tab>> = { monitor: 'map', home: 'map' }

// Collapse the sidebar to a slim strip of icons (button at the top, or Cmd+B). Remembered between visits.
const SLIM_KEY = 'sidebarSlim'
function useSlim(): [boolean, () => void] {
  const [slim, setSlim] = useState(() => { try { return localStorage.getItem(SLIM_KEY) === '1' } catch { return false } })
  const toggle = () => setSlim((v) => { try { localStorage.setItem(SLIM_KEY, v ? '0' : '1') } catch { /* ignore */ } return !v })
  useEffect(() => {
    // Capture phase, so it works while a terminal has the keyboard too.
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'b') { e.preventDefault(); e.stopPropagation(); toggle() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return [slim, toggle]
}

export function Sidebar({ view, onNavigate }: { view: Page; onNavigate: (p: Page) => void }) {
  const [slim, toggleSlim] = useSlim()
  const grid = useGrid()
  const [overview] = usePolling(() => fetch('/api/monitor/overview').then((r) => r.json() as Promise<Overview>), 5000)
  const [chats, refreshChats] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Chat[]>) : Promise.resolve([] as Chat[])), 2000)
  const { list, names } = liveTabs(chats)
  const selected = useSelectedTab()
  const open = selected && list.some((c) => c.id === selected) ? selected : list[list.length - 1]?.id
  const active = TAB_OF[view] ?? view
  const review = useToReview(list, active === 'code' ? open ?? null : null)
  // A count in the browser tab's title, like Gmail's "(2)", when chats want permission or have finished. No sound, no Mac alerts.
  const waiting = list.filter((c) => c.asking || review.includes(c.id)).length
  useEffect(() => { document.title = waiting ? `(${waiting}) Harness` : 'Harness' }, [waiting])
  // The X on a chat closes it. A chat that's still working needs a second click, so a stray click can't stop it.
  const [confirming, setConfirming] = useState<string | null>(null)
  async function closeChat(c: Chat) {
    if (c.status === 'working' && confirming !== c.id) { setConfirming(c.id); setTimeout(() => setConfirming((x) => (x === c.id ? null : x)), 3000); return }
    setConfirming(null)
    await fetch(`/api/tabs/${c.id}`, { method: 'DELETE' }).catch(() => {})
    refreshChats()
  }
  const needs = overview?.needs_you ?? []
  const houses = needs.filter((n) => /house/i.test(n.title)).length
    const badge: Partial<Record<Tab, { n?: number }>> = {
    houses: { n: houses || undefined },
  }
  return (
    <aside className={`monitor flex shrink-0 flex-col border-r border-line bg-void py-3 transition-[width] duration-150 ${slim ? 'w-[52px]' : 'w-[188px]'}`}>
      <div className={`mb-4 flex items-center gap-2 ${slim ? 'flex-col px-0' : 'px-4'}`}>
        <img src="/icon.svg" alt="" className="size-5" />
        {!slim && <span className="font-mono text-xs font-bold tracking-[0.25em] text-bright">HARNESS</span>}
        <button onClick={toggleSlim} title={slim ? 'Show the sidebar (Cmd+B)' : 'Collapse the sidebar (Cmd+B)'}
          className={`rounded p-0.5 text-dim transition hover:text-bright ${slim ? '' : 'ml-auto'}`}>
          {slim ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
      </div>
      <nav className="flex flex-col gap-0.5 px-2">
        {ITEMS.map(({ id, label, icon: Icon }) => {
          const b = badge[id]
          return (
            <div key={id} className="flex flex-col gap-0.5">
            <button onClick={() => onNavigate(id)} title={slim ? label : undefined}
              className={`relative flex items-center gap-2.5 rounded-md py-1.5 text-left text-[13px] font-medium transition ${slim ? 'justify-center px-0' : 'px-2.5'} ${
                active === id ? 'bg-cyan/10 text-cyan' : 'text-dim hover:bg-white/5 hover:text-bright'}`}>
              <Icon className="size-4" />
              {!slim && <span className="flex-1">{label}</span>}
              {b?.n ? <span className={`rounded-full bg-[#fb8a3c] px-1.5 text-[10px] font-semibold text-black ${slim ? 'absolute -right-0.5 -top-0.5' : ''}`}>{b.n}</span> : null}
            </button>
              {id === 'code' && list.map((c) => {
                const f = figure(c, review.includes(c.id))
                const asking = confirming === c.id
                if (slim) return (
                  <button key={c.id} onClick={() => { selectTab(c.id); onNavigate('code') }} title={`${names[c.id]} · ${c.project} · ${f.tip}`}
                    className={`flex justify-center rounded-md py-1 transition ${active === 'code' && open === c.id ? 'bg-white/[0.07]' : 'hover:bg-white/5'}`}>
                    <StickFigure mode={f.mode} color={f.color} tired={f.mode === 'run' && c.context >= TIRED} />
                  </button>
                )
                return (
                  <div key={c.id} className="group relative ml-5">
                  <button onClick={() => { selectTab(c.id); onNavigate('code') }} title={`${c.project} · ${f.tip}`}
                    className={`flex w-full items-center gap-2.5 rounded-md py-1 pl-2.5 pr-6 text-left text-[12.5px] transition ${
                      active === 'code' && open === c.id ? 'bg-white/[0.07] text-bright' : 'text-dim hover:bg-white/5 hover:text-bright'}`}>
                    <StickFigure mode={f.mode} color={f.color} tired={f.mode === 'run' && c.context >= TIRED} />
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="flex items-center gap-1"><span className="truncate">{names[c.id]}</span>
                        {grid.on && grid.ids.includes(c.id) && <span title="In the grid"><LayoutGrid className="size-2.5 shrink-0 text-cyan/70" /></span>}</span>
                      {names[c.id] !== c.project && <span className="block truncate text-[10px] text-dim/70">{c.project}</span>}
                    </span>
                  </button>
                  <button onClick={() => closeChat(c)} title={asking ? 'Still working: click again to close' : 'Close this chat'}
                    className={`absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 transition hover:text-[#ff6b6b] ${
                      asking ? 'block text-[#ff6b6b]' : 'hidden text-dim group-hover:block'}`}>
                    <X className="size-3.5" />
                  </button>
                  </div>
                )
              })}
            </div>
          )
        })}
      </nav>
    </aside>
  )
}
