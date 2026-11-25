// Code: your Claude Code chats as tabs (like Orca). Each tab is the real `claude` running in a
// project folder; click between them, + for a new one. Works on the Mac only (not over Tailscale).
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { History, Loader2, Plus, RefreshCw, RotateCcw, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePolling } from '../api'
import { timeAgo } from '../format'
import type { Project } from '../types'
import type { Page } from './TopBar'

interface Tab { id: string; project: string; title: string; session_id: string; alive: boolean; status: string; label: string; context: number }
interface Recent { session_id: string; label: string; project: string; last: string; in_terminal: boolean }

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })

const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

function loadActive() { try { return localStorage.getItem('codeTab') } catch { return null } }

// One live terminal. Stays mounted while you look at other tabs, so switching back is instant.
function TermView({ id, active }: { id: string; active: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const sock = useRef<WebSocket | null>(null)

  useEffect(() => {
    const t = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, cursorBlink: true, allowProposedApi: true,
      theme: { background: '#05080f', foreground: '#d6e2f0', cursor: '#22d3ee', selectionBackground: '#22d3ee44' },
    })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(box.current!)
    term.current = t; fit.current = f
    let closed = false
    let retry: number | undefined

    const connect = () => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/tabs/${id}/ws`)
      ws.binaryType = 'arraybuffer'
      ws.onopen = () => { t.reset(); try { f.fit() } catch { /* hidden */ } ws.send(JSON.stringify({ type: 'resize', cols: t.cols, rows: t.rows })) }
      ws.onmessage = (e) => t.write(new Uint8Array(e.data as ArrayBuffer))
      ws.onclose = () => { if (!closed) retry = window.setTimeout(connect, 2000) }  // the dashboard restarted: reconnect
      sock.current = ws
    }
    connect()
    const input = t.onData((data) => sock.current?.readyState === 1 && sock.current.send(JSON.stringify({ type: 'input', data })))
    const resize = t.onResize(({ cols, rows }) => sock.current?.readyState === 1 && sock.current.send(JSON.stringify({ type: 'resize', cols, rows })))
    const ro = new ResizeObserver(() => { try { f.fit() } catch { /* not visible */ } })
    ro.observe(box.current!)
    return () => { closed = true; clearTimeout(retry); ro.disconnect(); input.dispose(); resize.dispose(); sock.current?.close(); t.dispose() }
  }, [id])

  useEffect(() => {
    if (active) { try { fit.current?.fit() } catch { /* */ } term.current?.focus() }
  }, [active])

  return <div ref={box} className={`absolute inset-0 p-2 ${active ? '' : 'invisible'}`} />
}

// One color per chat: green = Claude is working, yellow = your turn, red = too long (hand it off), gray = closed.
const LONG = 80_000
function state(t: Tab): { color: string; text: string; pulse?: boolean } {
  if (!t.alive) return { color: '#5b6b7a', text: 'Closed' }
  if (t.status === 'working') return { color: '#4ade80', text: 'Working', pulse: true }
  if (t.context >= LONG) return { color: '#ff5d5d', text: 'Getting long: hand it off' }
  return { color: '#ffb020', text: 'Your turn' }
}

function Dot({ tab }: { tab: Tab }) {
  const s = state(tab)
  return <span title={s.text} className={`size-2.5 shrink-0 rounded-full ${s.pulse ? 'animate-pulse' : ''}`} style={{ background: s.color }} />
}

function NewTab({ onOpened, onClose }: { onOpened: (id: string) => void; onClose: () => void }) {
  const [projects] = usePolling(() => fetch('/api/projects').then((r) => r.json() as Promise<Project[]>), 60000)
  const [recent] = usePolling(() => fetch('/api/tabs/recent').then((r) => r.json() as Promise<Recent[]>), 10000)
  const [project, setProject] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Start on the project you worked on most recently.
  useEffect(() => {
    if (project || !projects?.length || !recent) return
    const names = projects.map((p) => p.name)
    setProject(recent.map((r) => r.project).find((n) => names.includes(n)) ?? names[0])
  }, [projects, recent, project])

  async function open(body: object) {
    setBusy(true); setError('')
    const res = await post('/api/tabs', body)
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(d.detail ?? "Couldn't open it."); return }
    onOpened(d.id)
  }

  return (
    <div className="absolute left-0 top-full z-20 mt-1 w-[380px] rounded-xl border border-line bg-[#0a0f18] p-3 shadow-2xl">
      <div className="mb-2 flex items-center text-[12px] font-semibold text-bright">New chat<button onClick={onClose} className="ml-auto text-dim"><X className="size-4" /></button></div>
      <div className="flex gap-2">
        <select value={project} onChange={(e) => setProject(e.target.value)}
          className="flex-1 rounded-lg border border-line bg-black/40 px-2 py-1.5 text-[13px] text-bright outline-none">
          {(projects ?? []).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        <button onClick={() => open({ project })} disabled={busy || !project}
          className="flex items-center gap-1 rounded-lg bg-cyan px-3 py-1.5 text-[13px] font-semibold text-black disabled:opacity-50">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}Start
        </button>
      </div>
      {(recent ?? []).length > 0 && (
        <>
          <div className="mb-1 mt-3 flex items-center gap-1 text-[11px] text-dim"><History className="size-3" />Or continue a recent chat</div>
          <ul className="max-h-[260px] overflow-y-auto">
            {(recent ?? []).map((r) => (
              <li key={r.session_id}>
                <button onClick={() => open({ project: r.project, session_id: r.session_id })} disabled={busy || r.in_terminal}
                  title={r.in_terminal ? 'Open in Terminal right now. Quit it there first.' : undefined}
                  className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.05] disabled:opacity-40">
                  <div className="truncate text-[12.5px] text-bright">{r.label}</div>
                  <div className="text-[11px] text-dim">{r.project} · {timeAgo(r.last)}{r.in_terminal ? ' · open in Terminal' : ''}</div>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="mt-2 text-[12px] text-[#ff6b6b]">{error}</p>}
    </div>
  )
}

export function CodePage(_: { onNavigate: (p: Page) => void }) {
  const [tabs, refresh] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Tab[]>) : Promise.resolve([] as Tab[])), 2000)
  const [active, setActive] = useState<string | null>(loadActive)
  const [adding, setAdding] = useState(false)
  const [handing, setHanding] = useState(false)
  const list = tabs ?? []
  const current = list.find((t) => t.id === active) ?? list[list.length - 1] ?? null

  useEffect(() => { try { if (current) localStorage.setItem('codeTab', current.id) } catch { /* */ } }, [current])
  useEffect(() => { if (tabs && tabs.length === 0) setAdding(true) }, [tabs])

  async function close(id: string) {
    await fetch(`/api/tabs/${id}`, { method: 'DELETE' })
    if (active === id) setActive(null)
    refresh()
  }
  async function reopen(id: string) { await post(`/api/tabs/${id}/reopen`); refresh() }
  async function handOff(t: Tab) {
    setHanding(true)
    await post(`/api/sessions/${t.session_id}/handoff`).catch(() => {})
    setTimeout(() => { setHanding(false); refresh() }, 4000)
  }

  if (!LOCAL) {
    return <div className="monitor grid h-full place-items-center p-6 text-center text-[14px] text-dim">Code tabs only open on the Mac itself (they're a keyboard into it).</div>
  }

  // Name each chat by its project; a second chat in the same project gets a number.
  const seen: Record<string, number> = {}
  const names = Object.fromEntries(list.map((t) => { seen[t.project] = (seen[t.project] ?? 0) + 1; return [t.id, seen[t.project] > 1 ? `${t.project} ${seen[t.project]}` : t.project] }))
  const cur = current ? state(current) : null

  return (
    <div className="monitor flex h-full font-sans">
      <div className="relative flex w-[190px] shrink-0 flex-col border-r border-line">
        <div className="relative flex items-center px-3 py-2.5">
          <span className="text-[12px] font-semibold text-bright">Chats</span>
          <button onClick={() => setAdding((a) => !a)} aria-label="New chat" className="ml-auto rounded-md p-1 text-dim hover:bg-white/[0.06] hover:text-cyan"><Plus className="size-4" /></button>
          {adding && <NewTab onOpened={(id) => { setActive(id); setAdding(false); refresh() }} onClose={() => setAdding(false)} />}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {list.map((t) => (
            <div key={t.id} onClick={() => setActive(t.id)}
              className={`group flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] ${current?.id === t.id ? 'bg-white/[0.07] text-bright' : 'text-dim hover:bg-white/[0.04] hover:text-bright'}`}>
              <Dot tab={t} />
              <span className="flex-1 truncate">{names[t.id]}</span>
              <button onClick={(e) => { e.stopPropagation(); close(t.id) }} aria-label="Close chat" className="opacity-0 transition group-hover:opacity-100"><X className="size-3.5" /></button>
            </div>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {current && cur && (
          <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2 text-[12px] text-dim">
            <span className="font-medium text-bright">{names[current.id]}</span>
            <span style={{ color: cur.color }}>{cur.text}</span>
            <div className="ml-auto flex items-center gap-2">
              {current.alive && current.status !== 'working' && current.context > 0 && (
                <button onClick={() => handOff(current)} disabled={handing} title="Write a handoff note and continue in a fresh chat, in this same tab"
                  className="flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-bright disabled:opacity-50">
                  {handing ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}Hand off
                </button>
              )}
              {!current.alive && (
                <button onClick={() => reopen(current.id)} className="flex items-center gap-1 rounded-md bg-cyan px-2 py-1 font-semibold text-black"><RotateCcw className="size-3" />Reopen</button>
              )}
            </div>
          </div>
        )}
        <div className="relative min-h-0 flex-1 bg-[#05080f]">
          {list.map((t) => <TermView key={t.id} id={t.id} active={current?.id === t.id} />)}
          {list.length === 0 && (
            <div className="grid h-full place-items-center text-center text-dim">
              <div><SquareTerminal className="mx-auto size-8 text-cyan" /><p className="mt-2 text-[13px]">Press + to start a Claude Code chat in one of your projects.</p></div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
