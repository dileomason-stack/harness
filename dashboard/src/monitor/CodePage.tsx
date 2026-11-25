// Code: your Claude Code chats as tabs (like Orca). Each tab is the real `claude` running in a
// project folder; click between them, + for a new one. Works on the Mac only (not over Tailscale).
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { FileDiff, History, Loader2, Plus, RefreshCw, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePolling } from '../api'
import { timeAgo } from '../format'
import type { Project } from '../types'
import type { Page } from './TopBar'
import { liveTabs, LONG, LOCAL, selectTab, state, useSelectedTab, type Tab } from './codeTabs'

interface Recent { session_id: string; label: string; project: string; last: string; in_terminal: boolean }

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })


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
    t.loadAddon(new WebLinksAddon((e, uri) => { if (e.metaKey) window.open(uri, '_blank') }))  // Cmd+click a link
    // Same keys as the real Terminal: Option+arrows jump words, Shift+Enter = new line in the prompt.
    t.options.macOptionIsMeta = true
    t.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.key === 'Enter' && e.shiftKey) { sock.current?.readyState === 1 && sock.current.send(JSON.stringify({ type: 'input', data: '\x1b\r' })); return false }
      return true
    })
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

    // Drop a file / paste a screenshot: save it on the Mac, then type its path into the chat.
    const el = box.current!
    const send = async (files: File[]) => {
      const paths: string[] = []
      for (const f of files) {
        const ext = f.type.startsWith('image/') && !f.name.includes('.') ? '.' + f.type.split('/')[1] : ''
        const r = await fetch(`/api/tabs/upload?name=${encodeURIComponent((f.name || 'screenshot') + ext)}`, { method: 'POST', body: f })
        if (r.ok) paths.push((await r.json()).path)
      }
      if (paths.length && sock.current?.readyState === 1) sock.current.send(JSON.stringify({ type: 'input', data: paths.join(' ') + ' ' }))
    }
    const onDrop = (e: DragEvent) => { if (e.dataTransfer?.files.length) { e.preventDefault(); void send([...e.dataTransfer.files]) } }
    const onOver = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }
    const onPaste = (e: ClipboardEvent) => { if (e.clipboardData?.files.length) { e.preventDefault(); e.stopPropagation(); void send([...e.clipboardData.files]) } }
    el.addEventListener('drop', onDrop); el.addEventListener('dragover', onOver); el.addEventListener('paste', onPaste, true)
    return () => { el.removeEventListener('drop', onDrop); el.removeEventListener('dragover', onOver); el.removeEventListener('paste', onPaste, true); closed = true; clearTimeout(retry); ro.disconnect(); input.dispose(); resize.dispose(); sock.current?.close(); t.dispose() }
  }, [id])

  useEffect(() => {
    if (active) { try { fit.current?.fit() } catch { /* */ } term.current?.focus() }
  }, [active])

  return <div ref={box} className={`absolute inset-0 p-2 ${active ? '' : 'invisible'}`} />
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
    <div className="z-20 mt-1 w-[380px] rounded-xl border border-line bg-[#0a0f18] p-3 shadow-2xl">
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

interface Change { path: string; status: string; patch: string }
interface Diff { repo: boolean; branch: string; files: Change[] }

// Orca-style review panel: every file this chat's project changed since the last commit.
function ChangesPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [diff] = usePolling(() => fetch(`/api/tabs/${id}/diff`).then((r) => r.json() as Promise<Diff>), 3000, [id])
  const [open, setOpen] = useState<string | null>(null)
  const files = diff?.files ?? []
  const shown = files.find((f) => f.path === open) ?? files[0]
  const tag = (st: string) => st === 'new' ? ['#4ade80', 'new'] : st === 'deleted' ? ['#ff5d5d', 'deleted'] : ['#ffb020', 'edited']
  return (
    <div className="flex w-[46%] min-w-[320px] shrink-0 flex-col border-l border-line bg-[#070b12]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-[12px] text-dim">
        <FileDiff className="size-3.5" /><span className="font-medium text-bright">Changes</span>
        {diff?.branch && <span className="truncate">{diff.branch}</span>}
        <button onClick={onClose} aria-label="Close" className="ml-auto hover:text-bright"><X className="size-4" /></button>
      </div>
      {!diff ? <div className="grid flex-1 place-items-center"><Loader2 className="size-4 animate-spin text-dim" /></div>
        : !diff.repo ? <p className="p-4 text-[13px] text-dim">This project isn't a git folder, so there's nothing to compare.</p>
        : files.length === 0 ? <p className="p-4 text-[13px] text-dim">No changes yet. Anything Claude edits shows up here.</p>
        : (
          <>
            <ul className="max-h-[32%] shrink-0 overflow-y-auto border-b border-line py-1">
              {files.map((f) => {
                const [c, label] = tag(f.status)
                return (
                  <li key={f.path}>
                    <button onClick={() => setOpen(f.path)} className={`flex w-full items-center gap-2 px-3 py-1 text-left text-[12px] hover:bg-white/[0.05] ${shown?.path === f.path ? 'bg-white/[0.06]' : ''}`}>
                      <span className="size-1.5 shrink-0 rounded-full" style={{ background: c }} />
                      <span className="truncate text-bright">{f.path}</span>
                      <span className="ml-auto shrink-0 text-[10px]" style={{ color: c }}>{label}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
            <pre className="min-h-0 flex-1 overflow-auto p-0 text-[11.5px] leading-[1.5]">
              {(shown?.patch || 'Binary or empty file.').split('\n').filter((l) => !/^(diff --git|index |new file|deleted file|similarity|rename )/.test(l)).map((l, i) => (
                <div key={i} className="whitespace-pre px-3"
                  style={l.startsWith('+') && !l.startsWith('+++') ? { background: 'rgba(74,222,128,0.12)', color: '#b6f2c9' }
                    : l.startsWith('-') && !l.startsWith('---') ? { background: 'rgba(255,93,93,0.12)', color: '#ffc2c2' }
                    : l.startsWith('@@') ? { color: '#22d3ee' } : l.startsWith('---') || l.startsWith('+++') ? { color: '#6b7a8c' } : { color: '#9fb0c3' }}>{l || ' '}</div>
              ))}
            </pre>
          </>
        )}
    </div>
  )
}

export function CodePage(_: { onNavigate: (p: Page) => void }) {
  const [tabs, refresh] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Tab[]>) : Promise.resolve([] as Tab[])), 2000)
  const active = useSelectedTab()
  const [adding, setAdding] = useState(false)
  const [handing, setHanding] = useState(false)
  const [showChanges, setShowChanges] = useState(false)
  const [dismissed, setDismissed] = useState<string[]>([])
  const { list, names } = liveTabs(tabs)
  const current = list.find((t) => t.id === active) ?? list[list.length - 1] ?? null
  const [count] = usePolling(() => (current ? fetch(`/api/tabs/${current.id}/diff`).then((r) => r.json() as Promise<Diff>) : Promise.resolve(null)), 5000, [current?.id])

  useEffect(() => { if (tabs && list.length === 0) setAdding(true) }, [tabs, list.length])

  async function handOff(t: Tab) {
    setHanding(true)
    await post(`/api/sessions/${t.session_id}/handoff`).catch(() => {})
    setTimeout(() => { setHanding(false); refresh() }, 4000)
  }

  if (!LOCAL) {
    return <div className="monitor grid h-full place-items-center p-6 text-center text-[14px] text-dim">Code tabs only open on the Mac itself (they're a keyboard into it).</div>
  }

  const cur = current ? state(current) : null
  const nudge = !!current && current.status !== 'working' && current.context >= LONG && !dismissed.includes(current.id)
  return (
    <div className="monitor flex h-full flex-col font-sans">
      <div className="relative flex h-10 shrink-0 items-center gap-2 border-b border-line px-4 text-[12px] text-dim">
        {current && cur ? (
          <>
            <span className="font-medium text-bright">{names[current.id]}</span>
            <span style={{ color: cur.color }}>{cur.text}</span>
            {current.status !== 'working' && current.context > 0 && (
              <button onClick={() => handOff(current)} disabled={handing} title="Write a handoff note and continue in a fresh chat, in this same tab"
                className="flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-bright disabled:opacity-50">
                {handing ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}Hand off
              </button>
            )}
          </>
        ) : <span>Pick a chat on the left, or start one.</span>}
        {current && <button onClick={() => setShowChanges((v) => !v)} className={`ml-auto flex items-center gap-1 rounded-md border px-2 py-1 hover:text-bright ${showChanges ? 'border-cyan/50 text-cyan' : 'border-line'}`}><FileDiff className="size-3.5" />Changes{count?.files.length ? <span className="rounded-full bg-[#ffb020] px-1.5 text-[10px] font-semibold text-black">{count.files.length}</span> : null}</button>}
        <button onClick={() => setAdding((a) => !a)} className={`${current ? '' : 'ml-auto '}flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-cyan`}><Plus className="size-3.5" />New chat</button>
        {adding && <div className="absolute right-4 top-full z-30"><NewTab onOpened={(id) => { selectTab(id); setAdding(false); refresh() }} onClose={() => setAdding(false)} /></div>}
      </div>
      <div className="flex min-h-0 flex-1">
      <div className="relative min-h-0 min-w-0 flex-1 bg-[#05080f]">
        {list.map((t) => <TermView key={t.id} id={t.id} active={current?.id === t.id} />)}
        {nudge && current && (
          <div className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-3 border-t border-[#ff5d5d]/40 bg-[#1a0d10] px-4 py-2.5 text-[13px] text-bright">
            <span className="size-2 shrink-0 rounded-full bg-[#ff5d5d]" />
            <span className="flex-1">This chat is getting long. A fresh one is cheaper and sharper: Claude saves a note and picks up where you left off.</span>
            <button onClick={() => handOff(current)} disabled={handing}
              className="flex items-center gap-1 rounded-md bg-[#ff5d5d] px-3 py-1 font-semibold text-black disabled:opacity-50">
              {handing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}Hand off
            </button>
            <button onClick={() => setDismissed((d) => [...d, current.id])} aria-label="Not now" className="text-dim hover:text-bright"><X className="size-4" /></button>
          </div>
        )}
        {list.length === 0 && (
          <div className="grid h-full place-items-center text-center text-dim">
            <div><SquareTerminal className="mx-auto size-8 text-cyan" /><p className="mt-2 text-[13px]">Start a Claude Code chat in one of your projects.</p></div>
          </div>
        )}
      </div>
      {showChanges && current && <ChangesPanel id={current.id} onClose={() => setShowChanges(false)} />}
      </div>
    </div>
  )
}
