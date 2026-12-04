// Code: your Claude Code chats as tabs (like Orca). Each tab is the real `claude` running in a
// project folder; click between them, + for a new one. Works on the Mac only (not over Tailscale).
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { Check, ChevronDown, ChevronUp, LayoutGrid, Loader2, Maximize2, Plus, RefreshCw, Search, Send, SquareTerminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePolling } from '../api'
import type { Project } from '../types'
import type { Page } from './TopBar'
import { liveTabs, LONG, LOCAL, MAX_PANES, selectTab, setGrid, state, useGrid, useSelectedTab, type Tab } from './codeTabs'

interface Recent { session_id: string; label: string; project: string; last: string; in_terminal: boolean }

const post = (url: string, body?: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })


// Terminal text size: Cmd+= / Cmd+- / Cmd+0 (only the terminal, not the whole dashboard). The grid has its own,
// smaller size (zoomed out, to see more of each chat); full-size chats keep theirs.
const FONT = { single: { key: 'termFontSize', def: 13 }, grid: { key: 'termFontSizeGrid', def: 11 } }
type FontMode = keyof typeof FONT
function loadFont(m: FontMode) { try { return Number(localStorage.getItem(FONT[m].key)) || FONT[m].def } catch { return FONT[m].def } }
function setFont(m: FontMode, size: number) {
  const s = Math.max(8, Math.min(24, size))
  try { localStorage.setItem(FONT[m].key, String(s)) } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('term-font', { detail: { mode: m, size: s } }))
}

// File paths Cmd+click can open: "src/App.tsx", "./notes.md:12", "~/Developer/x/y.py". Not inside a web link.
const EXT = 'tsx?|jsx?|mjs|cjs|py|swift|md|json|css|scss|html|ya?ml|toml|sh|zsh|txt|rs|go|java|kt|c|h|cc|cpp|hpp|m|mm|sql|csv|plist|xcconfig|env|lock'
const FILE_RE = new RegExp(`(?<![\\w/.~-])((?:~/|\\.{1,2}/|/)?(?:[\\w.@-]+/)*[\\w.@-]+\\.(?:${EXT}))(?::(\\d+))?(?![\\w/-])`, 'g')

// Claude Code popups (permission prompts, multiple-choice questions) read off the screen, for quick-answer buttons.
interface Popup { question: string; options: { n: number; label: string }[]; selected: number }
const POPUP_WORDS = /(?:Do\s*you\s*want|Would\s*you\s*like)\s*to\s*proceed|tell\s*Claude\s*what\s*to\s*do|Enter\s*to\s*select|Esc\s*to\s*cancel/
const OPTION = /^[\s│┃|]*([❯›>])?\s*(\d{1,2})\.\s+(.+?)[\s│┃|]*$/
function readPopup(t: Terminal): Popup | null {
  const buf = t.buffer.active
  const rows: string[] = []
  for (let y = buf.baseY; y < buf.baseY + t.rows; y++) rows.push(buf.getLine(y)?.translateToString(true) ?? '')
  if (!POPUP_WORDS.test(rows.join(' '))) return null
  // The last run of options numbered 1, 2, 3… (descriptions may sit between them), with one marked ❯.
  let run: { row: number; n: number; label: string; on: boolean }[] = []
  let best: typeof run = []
  rows.forEach((r, row) => {
    const m = OPTION.exec(r)
    if (!m) return
    const n = Number(m[2])
    if (n === 1) run = [{ row, n, label: m[3], on: !!m[1] }]
    else if (run.length && n === run[run.length - 1].n + 1) run.push({ row, n, label: m[3], on: !!m[1] })
    else return
    if (run.length >= 2) best = run
  })
  const sel = best.find((o) => o.on)
  if (!sel) return null
  let question = ''
  for (let y = best[0].row - 1; y >= Math.max(0, best[0].row - 8); y--) {
    const line = rows[y].replace(/[│┃|╭╮╰╯─]/g, '').trim()
    if (line.endsWith('?')) { question = line; break }
  }
  return { question, options: best.map((o) => ({ n: o.n, label: o.label.trim() })), selected: sel.n }
}

// One live terminal. Stays mounted while you look at other tabs, so switching back is instant.
function TermView({ id, active, shown, tiled, others, onAsk }: { id: string; active: boolean; shown: boolean; tiled: boolean; others: { id: string; name: string }[]; onAsk: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const mode = useRef<FontMode>(tiled ? 'grid' : 'single')
  mode.current = tiled ? 'grid' : 'single'
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const finder = useRef<SearchAddon | null>(null)
  const findBox = useRef<HTMLInputElement>(null)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [note, setNote] = useState('')
  const [popup, setPopup] = useState<Popup | null>(null)
  const [picked, setPicked] = useState<{ text: string; x: number; y: number } | null>(null)
  const [sendMenu, setSendMenu] = useState(false)
  const sendRef = useRef<(data: string) => void>(() => {})

  useEffect(() => {
    const t = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: loadFont(mode.current), cursorBlink: true, allowProposedApi: true,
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
        case '=': case '+': return stop(() => setFont(mode.current, loadFont(mode.current) + 1))
        case '-': return stop(() => setFont(mode.current, loadFont(mode.current) - 1))
        case '0': return stop(() => setFont(mode.current, FONT[mode.current].def))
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
    sendRef.current = send

    // Watch the screen for a popup (after output settles), to show its answers as buttons.
    let scan: number | undefined
    const parsed = t.onWriteParsed(() => {
      clearTimeout(scan)
      scan = window.setTimeout(() => {
        const p = readPopup(t)
        setPopup((old) => (JSON.stringify(old) === JSON.stringify(p) ? old : p))
      }, 150)
    })
    // Select text: offer to send it to another chat or to Ask.
    let lastUp = { x: 0, y: 0 }
    const onUp = (e: MouseEvent) => {
      const r = el.getBoundingClientRect()
      lastUp = { x: e.clientX - r.left, y: e.clientY - r.top }
      window.setTimeout(() => {
        const text = t.getSelection().trim()
        setPicked(text ? { text, ...lastUp } : null)
        setSendMenu(false)
      }, 0)
    }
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
    const onFont = (e: Event) => {
      const d = (e as CustomEvent<{ mode: FontMode; size: number }>).detail
      if (d.mode === mode.current) { t.options.fontSize = d.size; refit() }
    }
    window.addEventListener('term-font', onFont)

    const el = box.current!
    // Dictation preview. Mac dictation (F5) holds the words as unfinished text in xterm's hidden text box until you
    // press F5 again, and xterm's own preview of that text never shows. So while the terminal has focus, check that box
    // a few times a second and show any text it holds that hasn't been sent in our own strip at the terminal's bottom.
    const ta = el.querySelector('textarea')!
    const dict = document.createElement('div')
    dict.className = 'dict-preview'
    el.appendChild(dict)
    let compStart = -1
    const onCompStart = () => { compStart = ta.value.length }
    const onCompEnd = () => { compStart = -1; dict.style.display = 'none' }
    ta.addEventListener('compositionstart', onCompStart, true)
    ta.addEventListener('compositionend', onCompEnd, true)
    const dictTick = setInterval(() => {
      const helper = (t as unknown as { _core?: { _compositionHelper?: { isComposing?: boolean; _compositionPosition?: { start: number } } } })
        ._core?._compositionHelper
      const composing = helper?.isComposing || compStart >= 0
      const start = helper?._compositionPosition?.start ?? Math.max(compStart, 0)
      const text = composing && document.activeElement === ta ? ta.value.slice(start).trim() : ''
      if (text) {
        if (dict.textContent !== text) { dict.textContent = text; dict.scrollTop = dict.scrollHeight }
        dict.style.display = 'block'
      } else if (dict.style.display !== 'none') dict.style.display = 'none'
    }, 120)

    // Drop a file / paste a screenshot: save it on the Mac, then type its path into the chat.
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
    el.addEventListener('mouseup', onUp)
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
      wrap.removeEventListener('scroll', unscroll, true); clearInterval(dictTick); dict.remove(); ta.removeEventListener('compositionstart', onCompStart, true); ta.removeEventListener('compositionend', onCompEnd, true)
      el.removeEventListener('drop', onDrop); el.removeEventListener('dragover', onOver)
      el.removeEventListener('paste', onPaste, true); window.removeEventListener('term-font', onFont)
      el.removeEventListener('mouseup', onUp); parsed.dispose(); clearTimeout(scan)
      closed = true; clearTimeout(retry); clearTimeout(settle); ro.disconnect(); links.dispose(); input.dispose(); resize.dispose(); ws?.close(); t.dispose()
    }
  }, [id])

  // Into or out of the grid: switch to that layout's text size.
  useEffect(() => {
    const t = term.current
    if (t && t.options.fontSize !== loadFont(mode.current)) { t.options.fontSize = loadFont(mode.current); try { fit.current?.fit() } catch { /* */ } }
  }, [tiled])
  useEffect(() => {
    if (shown) { try { fit.current?.fit() } catch { /* */ } }
    if (active) term.current?.focus()
  }, [active, shown])

  // Answer a popup: move the ❯ to the chosen option with the arrow keys, then Enter.
  const answer = (n: number) => {
    if (!popup) return
    const d = n - popup.selected
    sendRef.current((d > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(d)) + '\r')
    setPopup(null)
    term.current?.focus()
  }
  const sendTo = async (target: string) => {
    if (!picked) return
    const r = await post(`/api/tabs/${target}/type`, { text: picked.text }).catch(() => null)
    setPicked(null); setSendMenu(false); term.current?.clearSelection()
    if (r?.ok) selectTab(target)
    else setNote("Couldn't send it: that chat isn't open.")
  }

  const find = (back = false) => { if (query) (back ? finder.current?.findPrevious(query) : finder.current?.findNext(query)) }
  const closeFind = () => { setFinding(false); finder.current?.clearDecorations(); term.current?.clearSelection(); term.current?.focus() }

  // The padding is a separate wrapper: the fit code measures `box`, so `box` must have no padding of its own,
  // or the terminal thinks it has more columns than fit and long lines are cut off / garbled.
  return (
    <div className={`absolute inset-0 flex flex-col overflow-clip ${shown ? '' : 'invisible'}`}>
      <div className="relative min-h-0 flex-1">
      <div ref={box} className="absolute inset-2" />
      {popup && (
        <div className="absolute inset-x-4 top-2 z-20 rounded-lg border border-[#fb8a3c]/60 bg-[#140d08]/95 px-3 py-2 shadow-lg backdrop-blur">
          <div className="mb-1.5 text-[12px] font-medium text-[#fb8a3c]">{popup.question || 'Claude is waiting for your answer'}</div>
          <div className="flex flex-wrap gap-1.5">
            {popup.options.map((o) => (
              <button key={o.n} onClick={() => answer(o.n)} title={o.label}
                className={`max-w-[340px] truncate rounded-md px-2.5 py-1 text-[12px] ${o.n === 1 ? 'bg-[#fb8a3c] font-semibold text-black' : 'border border-line text-bright hover:border-[#fb8a3c]/60'}`}>
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {picked && (
        <div className="absolute z-30" style={{ left: Math.max(8, picked.x - 40), top: picked.y + 12 }}>
          <button onMouseDown={(e) => e.preventDefault()} onClick={() => setSendMenu((m) => !m)}
            className="flex items-center gap-1 rounded-md border border-cyan/50 bg-[#0a121a] px-2 py-1 text-[11.5px] text-cyan shadow-lg hover:bg-cyan/10">
            <Send className="size-3" />Send to…
          </button>
          {sendMenu && (
            <div className="mt-1 w-56 overflow-hidden rounded-md border border-line bg-[#0a121a] text-[12px] shadow-xl">
              {others.map((o) => (
                <button key={o.id} onClick={() => void sendTo(o.id)} className="block w-full truncate px-2.5 py-1.5 text-left text-bright hover:bg-white/[0.06]">{o.name}</button>
              ))}
              {!others.length && <div className="px-2.5 py-1.5 text-dim">No other chats open</div>}
              <button onClick={() => { onAsk(picked.text); setPicked(null) }} className="block w-full border-t border-line px-2.5 py-1.5 text-left text-cyan hover:bg-white/[0.06]">Ask (new chat)</button>
            </div>
          )}
        </div>
      )}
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
    </div>
  )
}

/** Columns for n panes: 2 side by side, 3–4 as 2×2, 5–6 as 3×2. */
const gridCols = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : 3)

/** Pick which chats go in the grid (up to 6). */
function GridPicker({ list, names, picked, current, onClose }: { list: Tab[]; names: Record<string, string>; picked: string[]; current: Tab | null; onClose: () => void }) {
  const [ids, setIds] = useState(() => (picked.length ? picked : current ? [current.id] : []))
  const toggle = (id: string) => setIds((x) => (x.includes(id) ? x.filter((i) => i !== id) : x.length < MAX_PANES ? [...x, id] : x))
  const show = () => {
    setGrid({ on: true, ids })
    if (!current || !ids.includes(current.id)) selectTab(ids[0])
    onClose()
  }
  return (
    <div className="z-30 mt-1 w-[280px] rounded-xl border border-line bg-[#0a0f18] p-3 shadow-2xl" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="mb-2 flex items-center text-[12px] font-semibold text-bright">Chats in the grid
        <span className="ml-2 font-normal text-dim">{ids.length}/{MAX_PANES}</span>
        <button onClick={onClose} className="ml-auto text-dim"><X className="size-4" /></button></div>
      <div className="max-h-[300px] space-y-0.5 overflow-y-auto">
        {list.map((t) => {
          const on = ids.includes(t.id)
          const full = !on && ids.length >= MAX_PANES
          return (
            <button key={t.id} onClick={() => toggle(t.id)} disabled={full}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-bright hover:bg-white/5 disabled:opacity-40">
              <span className={`grid size-4 shrink-0 place-items-center rounded border ${on ? 'border-cyan bg-cyan text-black' : 'border-line'}`}>{on && <Check className="size-3" />}</span>
              <span className="truncate">{names[t.id]}</span>
              {names[t.id] !== t.project && <span className="truncate text-[11px] text-dim">{t.project}</span>}
            </button>
          )
        })}
      </div>
      <button onClick={show} disabled={ids.length < 2}
        className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg bg-cyan px-3 py-1.5 text-[13px] font-semibold text-black disabled:opacity-40">
        <LayoutGrid className="size-4" />{ids.length < 2 ? 'Pick at least 2' : `Show grid (${ids.length})`}
      </button>
    </div>
  )
}

function NewTab({ onOpened, onClose }: { onOpened: (id: string) => void; onClose: () => void }) {
  const [projects, refreshProjects] = usePolling(() => fetch('/api/projects').then((r) => r.json() as Promise<Project[]>), 60000)
  const [recent] = usePolling(() => fetch('/api/tabs/recent').then((r) => r.json() as Promise<Recent[]>), 60000)
  const [project, setProject] = useState('')
  const [making, setMaking] = useState(false)  // typing a new project's name
  const [newName, setNewName] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Start on the project you worked on most recently.
  useEffect(() => {
    if (project || !projects?.length || !recent) return
    const names = projects.map((p) => p.name)
    setProject(recent.map((r) => r.project).find((n) => names.includes(n)) ?? names[0])
  }, [projects, recent, project])

  async function start() {
    setBusy(true); setError('')
    let name = project
    if (making) {  // make the project first: a folder in Developer with git set up
      const r = await post('/api/projects', { name: newName })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setBusy(false); setError(d.detail ?? "Couldn't make that project."); return }
      name = d.name; refreshProjects()
    }
    const res = await post('/api/tabs', { project: name, title: title.trim() })
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setError(d.detail ?? "Couldn't open it."); return }
    onOpened(d.id)
  }

  const field = 'w-full rounded-lg border border-line bg-black/40 px-2.5 py-1.5 text-[13px] text-bright outline-none placeholder:text-dim/60 focus:border-cyan/50'
  return (
    <div className="z-20 mt-1 w-[340px] rounded-xl border border-line bg-[#0a0f18] p-3 shadow-2xl">
      <div className="mb-2 flex items-center text-[12px] font-semibold text-bright">New chat<button onClick={onClose} className="ml-auto text-dim"><X className="size-4" /></button></div>
      <div className="space-y-2" onKeyDown={(e) => { if (e.key === 'Enter' && !busy) start(); else if (e.key === 'Escape') onClose() }}>
        {making ? (
          <div className="flex gap-1.5">
            <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New project name" className={field} />
            <button onClick={() => { setMaking(false); setError('') }} className="shrink-0 rounded-lg border border-line px-2 text-[12px] text-dim hover:text-bright">Cancel</button>
          </div>
        ) : (
          <select value={project} onChange={(e) => { if (e.target.value === '__new') { setMaking(true); setNewName('') } else setProject(e.target.value) }} className={field}>
            {(projects ?? []).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            <option value="__new">+ New project…</option>
          </select>
        )}
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Chat name (optional, else picked for you)" className={field} />
        <button onClick={start} disabled={busy || (making ? !newName.trim() : !project)}
          className="flex w-full items-center justify-center gap-1 rounded-lg bg-cyan px-3 py-1.5 text-[13px] font-semibold text-black disabled:opacity-50">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}{making ? 'Make project and start' : 'Start'}
        </button>
      </div>
      {error && <p className="mt-2 text-[12px] text-[#ff6b6b]">{error}</p>}
    </div>
  )
}

export function CodePage({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [tabs, refresh] = usePolling(() => (LOCAL ? fetch('/api/tabs').then((r) => r.json() as Promise<Tab[]>) : Promise.resolve([] as Tab[])), 2000)
  const active = useSelectedTab()
  const [adding, setAdding] = useState(false)
  const [handing, setHanding] = useState(false)
  const [dismissed, setDismissed] = useState<string[]>([])
  const [renaming, setRenaming] = useState<string | null>(null)  // the name being typed (double-click a chat's name)
  const [picking, setPicking] = useState(false)
  const grid = useGrid()
  const { list, names } = liveTabs(tabs)
  const current = list.find((t) => t.id === active) ?? list[list.length - 1] ?? null
  // The grid shows the chats you picked, while you're looking at one of them. Open another chat and it shows full size.
  // Sidebar order (the order they sit in the page), so the grid fills left to right, top to bottom.
  const panes = list.filter((t) => grid.ids.includes(t.id)).slice(0, MAX_PANES)
  const tiled = grid.on && panes.length > 1 && !!current && panes.includes(current)
  const cols = gridCols(panes.length)
  const removeFromGrid = (id: string) => setGrid({ ids: grid.ids.filter((i) => i !== id) })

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
            {renaming !== null ? (
              <input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onBlur={() => setRenaming(null)}
                onKeyDown={async (e) => {
                  if (e.key === 'Escape') setRenaming(null)
                  if (e.key === 'Enter') { await post(`/api/tabs/${current.id}/rename`, { title: renaming }); setRenaming(null); refresh() }
                }}
                className="w-[220px] rounded border border-cyan/50 bg-black/40 px-1.5 py-0.5 text-[12px] text-bright outline-none" />
            ) : (
              <span onDoubleClick={() => setRenaming(names[current.id] === current.project ? '' : names[current.id])} title="Double-click to rename"
                className="cursor-text font-medium text-bright">{names[current.id]}</span>
            )}
            {names[current.id] !== current.project && <span className="text-dim">{current.project}</span>}
            <span style={{ color: cur.color }}>{cur.text}</span>
            {current.status !== 'working' && current.context > 0 && (
              <button onClick={() => handOff(current)} disabled={handing} title="Write a handoff note and continue in a fresh chat, in this same tab"
                className="flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-bright disabled:opacity-50">
                {handing ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}Hand off
              </button>
            )}
          </>
        ) : <span>Pick a chat on the left, or start one.</span>}
        {list.length > 1 && (
          <button onClick={() => { setPicking((p) => !p); setAdding(false) }} title="Pick which chats to show side by side"
            className={`ml-auto flex items-center gap-1 rounded-md border px-2 py-1 hover:text-cyan ${tiled ? 'border-cyan/50 text-cyan' : 'border-line'}`}>
            <LayoutGrid className="size-3.5" />Grid<ChevronDown className="size-3" />
          </button>
        )}
        {tiled && (
          <button onClick={() => setGrid({ on: false })} title="Show only the chat you're in"
            className="flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-cyan"><Maximize2 className="size-3.5" />Single</button>
        )}
        {picking && <div className="absolute right-32 top-full z-30"><GridPicker list={list} names={names} picked={grid.ids.filter((id) => list.some((t) => t.id === id))} current={current} onClose={() => setPicking(false)} /></div>}
        <button onClick={() => { setAdding((a) => !a); setPicking(false) }} className={`${list.length > 1 ? '' : 'ml-auto '}flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:text-cyan`}><Plus className="size-3.5" />New chat</button>
        {adding && <div className="absolute right-4 top-full z-30"><NewTab onOpened={(id) => { selectTab(id); setAdding(false); refresh() }} onClose={() => setAdding(false)} /></div>}
      </div>
      <div className="flex min-h-0 flex-1">
      <div className={`relative min-h-0 min-w-0 flex-1 overflow-clip bg-[#05080f] ${tiled ? 'grid gap-1 p-1' : ''}`}
        style={tiled ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: 'minmax(0, 1fr)' } : undefined}>
        {list.map((t) => {
          // Same wrapper in both layouts (only its classes change), so switching never restarts a terminal.
          const i = panes.indexOf(t)
          const inGrid = tiled && i >= 0
          const focused = current?.id === t.id
          // An odd last pane stretches to fill the row (3 chats: two on top, one wide below).
          const span = inGrid && i === panes.length - 1 && panes.length % cols ? cols - (panes.length % cols) + 1 : 1
          return (
            <div key={t.id} onMouseDown={() => { if (!focused) selectTab(t.id) }}
              className={tiled ? (inGrid ? `relative flex min-h-0 min-w-0 flex-col overflow-clip rounded-md border ${focused ? 'border-cyan/60' : 'border-line'}` : 'hidden')
                : 'absolute inset-0 flex flex-col'}
              style={span > 1 ? { gridColumn: `span ${span}` } : undefined}>
              {inGrid && (
                <div className={`flex h-6 shrink-0 items-center gap-2 border-b border-line px-2 text-[11px] ${focused ? 'bg-cyan/[0.06]' : ''}`}>
                  <span className="size-1.5 shrink-0 rounded-full" style={{ background: state(t).color }} />
                  <span className={`truncate ${focused ? 'text-bright' : 'text-dim'}`}>{names[t.id]}</span>
                  {names[t.id] !== t.project && <span className="truncate text-dim/60">{t.project}</span>}
                  <button onClick={() => { selectTab(t.id); setGrid({ on: false }) }} title="Make this chat full size"
                    className="ml-auto text-dim hover:text-cyan"><Maximize2 className="size-3" /></button>
                  <button onClick={(e) => { e.stopPropagation(); removeFromGrid(t.id) }} onMouseDown={(e) => e.stopPropagation()} title="Take out of the grid (the chat stays open)"
                    className="text-dim hover:text-[#ff6b6b]"><X className="size-3.5" /></button>
                </div>
              )}
              <div className="relative min-h-0 flex-1">
                <TermView id={t.id} active={focused} shown={tiled ? inGrid : focused} tiled={inGrid}
                  others={list.filter((o) => o.id !== t.id && o.alive).map((o) => ({ id: o.id, name: names[o.id] }))}
                  onAsk={(text) => { try { localStorage.setItem('askDraft', text); localStorage.removeItem('askThread') } catch { /* ignore */ } onNavigate('ask') }} />
              </div>
            </div>
          )
        })}
        {nudge && current && !tiled && (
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
