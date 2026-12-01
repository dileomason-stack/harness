// Code: your Claude Code chats as tabs (like Orca). Each tab is the real `claude` running in a
// project folder; click between them, + for a new one. Works on the Mac only (not over Tailscale).
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { ChevronDown, ChevronUp, History, Loader2, Plus, RefreshCw, Search, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePolling } from '../api'
import { timeAgo } from '../format'
import type { Project } from '../types'
import type { Page } from './TopBar'
import { liveTabs, LONG, LOCAL, selectTab, state, useSelectedTab, type Tab } from './codeTabs'

interface Recent { session_id: string; label: string; project: string; last: string; in_terminal: boolean }

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })


// Terminal text size, shared by every tab: Cmd+= / Cmd+- / Cmd+0 (only the terminal, not the whole dashboard).
const FONT_KEY = 'termFontSize', FONT_DEFAULT = 13
function loadFont() { try { return Number(localStorage.getItem(FONT_KEY)) || FONT_DEFAULT } catch { return FONT_DEFAULT } }
function setFont(size: number) {
  const s = Math.max(9, Math.min(24, size))
  try { localStorage.setItem(FONT_KEY, String(s)) } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('term-font', { detail: s }))
}

// File paths Cmd+click can open: "src/App.tsx", "./notes.md:12", "~/Developer/x/y.py". Not inside a web link.
const EXT = 'tsx?|jsx?|mjs|cjs|py|swift|md|json|css|scss|html|ya?ml|toml|sh|zsh|txt|rs|go|java|kt|c|h|cc|cpp|hpp|m|mm|sql|csv|plist|xcconfig|env|lock'
const FILE_RE = new RegExp(`(?<![\\w/.~-])((?:~/|\\.{1,2}/|/)?(?:[\\w.@-]+/)*[\\w.@-]+\\.(?:${EXT}))(?::(\\d+))?(?![\\w/-])`, 'g')

// One live terminal. Stays mounted while you look at other tabs, so switching back is instant.
function TermView({ id, active }: { id: string; active: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const finder = useRef<SearchAddon | null>(null)
  const findBox = useRef<HTMLInputElement>(null)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [note, setNote] = useState('')

  useEffect(() => {
    const t = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: loadFont(), cursorBlink: true, allowProposedApi: true,
      scrollback: 10_000,
      theme: { background: '#05080f', foreground: '#d6e2f0', cursor: '#22d3ee', selectionBackground: '#22d3ee44' },
    })
    const f = new FitAddon()
    t.loadAddon(f)
    // Right widths for Claude Code's symbols and emoji (⏺ ✻ ✔ …), or lines drift and leave stray characters.
    t.loadAddon(new Unicode11Addon())
    t.unicode.activeVersion = '11'
    const search = new SearchAddon()
    t.loadAddon(search)
    t.loadAddon(new WebLinksAddon((e, uri) => { if (e.metaKey) window.open(uri, '_blank') }))  // Cmd+click a link
    t.options.macOptionIsMeta = true  // Option+arrows jump words, Option+Backspace deletes a word
    t.options.macOptionClickForcesSelection = true  // Option+drag selects text even while claude uses the mouse

    // Keys go to claude through the socket. While it's reconnecting (the dashboard restarting), hold them and send after.
    let ws: WebSocket | null = null
    const held: string[] = []
    const send = (data: string) => {
      if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'input', data }))
      else if (held.length < 200) held.push(data)
    }
    const flashNote = (msg: string) => { setNote(msg); window.setTimeout(() => setNote(''), 2500) }

    // Mac keys, like Terminal.
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      if (e.key === 'Enter' && e.shiftKey) { send('\x1b\r'); return false }  // new line in the prompt
      if (!e.metaKey || e.ctrlKey || e.altKey) return true
      const stop = (fn: () => void) => { e.preventDefault(); fn(); return false }
      switch (e.key) {
        case 'Backspace': return stop(() => send('\x15'))      // delete the whole line
        case 'ArrowLeft': return stop(() => send('\x01'))      // start of line
        case 'ArrowRight': return stop(() => send('\x05'))     // end of line
        case 'k': return stop(() => t.clear())                 // clear the scrollback
        case 'f': return stop(() => { setFinding(true); window.setTimeout(() => findBox.current?.select(), 0) })
        case '=': case '+': return stop(() => setFont(loadFont() + 1))
        case '-': return stop(() => setFont(loadFont() - 1))
        case '0': return stop(() => setFont(FONT_DEFAULT))
      }
      return true
    })

    // Cmd+click a file path: open it in VS Code at that line.
    const links = t.registerLinkProvider({
      provideLinks(y, cb) {
        const line = t.buffer.active.getLine(y - 1)
        if (!line) return cb(undefined)
        // Build the line's text with each character's column (wide characters take two columns).
        let text = ''
        const col: number[] = []
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x)
          if (!cell || cell.getWidth() === 0) continue
          const ch = cell.getChars() || ' '
          for (let k = 0; k < ch.length; k++) col.push(x + 1)
          text += ch
        }
        const out = []
        for (const m of text.matchAll(FILE_RE)) {
          const i = m.index ?? 0
          if (/https?:\/\/\S*$/.test(text.slice(0, i))) continue  // part of a web link
          const end = i + m[0].length - 1
          out.push({
            range: { start: { x: col[i], y }, end: { x: col[end], y } },
            text: m[0],
            decorations: { underline: true, pointerCursor: true },
            activate: (e: MouseEvent) => {
              if (!e.metaKey) return
              post(`/api/tabs/${id}/open-file`, { path: m[1], line: Number(m[2] ?? 0) })
                .then((r) => flashNote(r.ok ? `Opening ${m[1].split('/').pop()}…` : `Couldn't find ${m[1]}`))
                .catch(() => flashNote(`Couldn't open ${m[1]}`))
            },
          })
        }
        cb(out.length ? out : undefined)
      },
    })

    t.open(box.current!)
    // Draw with the graphics card (much smoother). If the browser takes it away, fall back to normal drawing.
    try {
      const gl = new WebglAddon()
      gl.onContextLoss(() => gl.dispose())
      t.loadAddon(gl)
    } catch { /* no WebGL: normal drawing */ }
    term.current = t; fit.current = f; finder.current = search
    let closed = false
    let retry: number | undefined

    const connect = () => {
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/tabs/${id}/ws`)
      s.binaryType = 'arraybuffer'
      s.onopen = () => {
        t.reset(); try { f.fit() } catch { /* hidden */ }
        s.send(JSON.stringify({ type: 'resize', cols: t.cols, rows: t.rows }))
        for (const d of held.splice(0)) s.send(JSON.stringify({ type: 'input', data: d }))
      }
      s.onmessage = (e) => t.write(new Uint8Array(e.data as ArrayBuffer))
      s.onclose = () => { if (!closed) retry = window.setTimeout(connect, 2000) }  // the dashboard restarted: reconnect
      ws = s
    }
    connect()
    const input = t.onData(send)
    const resize = t.onResize(({ cols, rows }) => ws?.readyState === 1 && ws.send(JSON.stringify({ type: 'resize', cols, rows })))
    // Wait until resizing settles: every size change makes claude repaint the whole screen.
    let settle: number | undefined
    const refit = () => { clearTimeout(settle); settle = window.setTimeout(() => { try { f.fit() } catch { /* not visible */ } }, 120) }
    const ro = new ResizeObserver(refit)
    ro.observe(box.current!)
    const onFont = (e: Event) => { t.options.fontSize = (e as CustomEvent<number>).detail; refit() }
    window.addEventListener('term-font', onFont)

    // Drop a file / paste a screenshot: save it on the Mac, then type its path into the chat.
    const el = box.current!
    const upload = async (files: File[]) => {
      const paths: string[] = []
      for (const file of files) {
        const ext = file.type.startsWith('image/') && !file.name.includes('.') ? '.' + file.type.split('/')[1] : ''
        const r = await fetch(`/api/tabs/upload?name=${encodeURIComponent((file.name || 'screenshot') + ext)}`, { method: 'POST', body: file })
        if (r.ok) paths.push((await r.json()).path)
      }
      if (paths.length) send(paths.join(' ') + ' ')
    }
    const onDrop = (e: DragEvent) => { if (e.dataTransfer?.files.length) { e.preventDefault(); void upload([...e.dataTransfer.files]) } }
    const onOver = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }
    const onPaste = (e: ClipboardEvent) => { if (e.clipboardData?.files.length) { e.preventDefault(); e.stopPropagation(); void upload([...e.clipboardData.files]) } }
    el.addEventListener('drop', onDrop); el.addEventListener('dragover', onOver); el.addEventListener('paste', onPaste, true)
    // Voice-to-text types into xterm's hidden text box; as it grows, the browser scrolls things sideways to keep the
    // caret in view and the terminal slides off the left edge. Undo any such scroll (only the viewport may scroll, and only up/down).
    const unscroll = (e: Event) => {
      const n = e.target as HTMLElement
      if (!(n instanceof HTMLElement)) return
      if (n.scrollLeft) n.scrollLeft = 0
      if (n.scrollTop && !n.classList.contains('xterm-viewport')) n.scrollTop = 0
    }
    const wrap = el.parentElement!
    wrap.addEventListener('scroll', unscroll, true)
    return () => {
      wrap.removeEventListener('scroll', unscroll, true); el.removeEventListener('drop', onDrop); el.removeEventListener('dragover', onOver)
      el.removeEventListener('paste', onPaste, true); window.removeEventListener('term-font', onFont)
      closed = true; clearTimeout(retry); clearTimeout(settle); ro.disconnect(); links.dispose(); input.dispose(); resize.dispose(); ws?.close(); t.dispose()
    }
  }, [id])

  useEffect(() => {
    if (active) { try { fit.current?.fit() } catch { /* */ } term.current?.focus() }
  }, [active])

  const find = (back = false) => { if (query) (back ? finder.current?.findPrevious(query) : finder.current?.findNext(query)) }
  const closeFind = () => { setFinding(false); finder.current?.clearDecorations(); term.current?.clearSelection(); term.current?.focus() }

  // The padding is a separate wrapper: the fit code measures `box`, so `box` must have no padding of its own,
  // or the terminal thinks it has more columns than fit and long lines are cut off / garbled.
  return (
    <div className={`absolute inset-0 overflow-clip ${active ? '' : 'invisible'}`}>
      <div ref={box} className="absolute inset-2" />
      {finding && (
        <div className="absolute right-4 top-2 z-20 flex items-center gap-1 rounded-md border border-cyan/40 bg-[#0a121a] px-2 py-1 text-[12px] shadow-lg">
          <Search className="size-3.5 text-dim" />
          <input ref={findBox} value={query} placeholder="Find in this chat" autoFocus
            onChange={(e) => { setQuery(e.target.value); if (e.target.value) finder.current?.findNext(e.target.value, { incremental: true }) }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey) } else if (e.key === 'Escape') closeFind() }}
            className="w-44 bg-transparent text-bright outline-none placeholder:text-dim/70" />
          <button onClick={() => find(true)} title="Previous (Shift+Enter)" className="text-dim hover:text-cyan"><ChevronUp className="size-3.5" /></button>
          <button onClick={() => find()} title="Next (Enter)" className="text-dim hover:text-cyan"><ChevronDown className="size-3.5" /></button>
          <button onClick={closeFind} title="Close (Esc)" className="text-dim hover:text-cyan"><X className="size-3.5" /></button>
        </div>
      )}
      {note && <div className="absolute bottom-3 right-4 z-20 rounded-md border border-line bg-[#0a121a] px-2 py-1 text-[11px] text-dim">{note}</div>}
    </div>
  )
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

export function CodePage(_: { onNavigate: (p: Page) => void }) {
  const [tabs, refresh] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Tab[]>) : Promise.resolve([] as Tab[])), 2000)
  const active = useSelectedTab()
  const [adding, setAdding] = useState(false)
  const [handing, setHanding] = useState(false)
  const [dismissed, setDismissed] = useState<string[]>([])
  const { list, names } = liveTabs(tabs)
  const current = list.find((t) => t.id === active) ?? list[list.length - 1] ?? null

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
        <button onClick={() => setAdding((a) => !a)} className={`ml-auto flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-cyan`}><Plus className="size-3.5" />New chat</button>
        {adding && <div className="absolute right-4 top-full z-30"><NewTab onOpened={(id) => { selectTab(id); setAdding(false); refresh() }} onClose={() => setAdding(false)} /></div>}
      </div>
      <div className="flex min-h-0 flex-1">
      <div className="relative min-h-0 min-w-0 flex-1 overflow-clip bg-[#05080f]">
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
      </div>
    </div>
  )
}
