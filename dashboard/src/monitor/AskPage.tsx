// Ask: everyday chats (school, writing, research) that remember. Every chat is saved to the brain,
// and Claude searches past chats and notes when you refer to something from before.
import { Brain, CornerDownRight, Cpu, FileText, Globe, Loader2, Lock, MessageSquarePlus, Paperclip, Send, Sparkles, Square, Wrench, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useRunStream, usePolling } from '../api'
import { fmtTokens, timeAgo } from '../format'
import { Markdown } from '../components/bits'
import { summarize } from '../summarize'
import { TopBar, type Page } from './TopBar'

interface ThreadSummary {
  thread_id: string
  title: string
  status: 'working' | 'waiting' | 'done'
  updated_at: string
  messages: number
  tokens_total: number
  model: string
}
interface ThreadDetail extends ThreadSummary {
  turns: { run_id: string; message: string; live: boolean }[]
  context: number                         // tokens Claude re-reads on every message in this chat
  context_level: 'ok' | 'long' | 'fresh'
  carry: string                           // summary carried over from an earlier chat
}

const MODELS = [
  { id: 'auto', hint: 'picks the model for each message and says why' },
  { id: 'local', hint: 'on your Mac: free, private, offline' },
  { id: 'gemini', hint: 'free; long documents; never gets private messages' },
  { id: 'haiku', hint: 'Claude: fast + light on usage' },
  { id: 'sonnet', hint: 'Claude: better answers' },
  { id: 'opus', hint: 'Claude: hardest questions' },
] as const

function loadSelected() {
  try { return localStorage.getItem('askThread') } catch { return null }
}

function toolLabel(name: string, detail: string) {
  if (name.includes('brain_search')) return { icon: Brain, text: `Searched your brain` }
  if (name.includes('brain_read')) return { icon: Brain, text: `Read a brain note` }
  if (name === 'WebSearch') return { icon: Globe, text: `Searched the web: ${detail}` }
  if (name === 'WebFetch') return { icon: Globe, text: `Read a web page` }
  if (name === 'Read') return { icon: FileText, text: `Read ${detail.split('/').pop()}` }
  return { icon: Wrench, text: name }
}

function Reply({ runId }: { runId: string }) {
  const items = useRunStream(runId)
  const view = summarize(items)
  const running = view.status === 'running'
  const texts = items.filter((i) => i.kind === 'text')
  const answer = view.result?.text ?? (texts.length ? (texts[texts.length - 1] as { text: string }).text : '')
  const tools = items.filter((i) => i.kind === 'tool') as { kind: 'tool'; name: string; detail: string; id: string }[]
  const route = view.meta?.route as { label: string; reason: string; choice: string } | undefined
  const RouteIcon = route?.label === 'Local' ? Cpu : route?.label === 'Gemini' ? Sparkles : Brain
  return (
    <div className="space-y-2">
      {route && (
        <div className="flex items-center gap-1.5 font-mono text-[10px] text-dim">
          <RouteIcon className="size-3 text-cyan" /><span className="text-cyan">{route.label}</span>
          <span>· {route.choice === 'auto' ? `auto: ${route.reason}` : route.reason}</span>
        </div>
      )}
      {tools.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tools.map((t) => {
            const { icon: Icon, text } = toolLabel(t.name, t.detail)
            return (
              <span key={t.id} className="flex max-w-full items-center gap-1 truncate rounded-md border border-line bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-dim">
                <Icon className="size-3 shrink-0 text-cyan" /><span className="truncate">{text}</span>
              </span>
            )
          })}
        </div>
      )}
      {answer ? <Markdown text={answer} /> : running && (
        <div className="flex items-center gap-2 text-sm text-dim"><Loader2 className="size-4 animate-spin" /> Thinking…</div>
      )}
      {!running && view.status !== 'done' && (
        <p className="font-mono text-[10px] text-[#fb923c]">Reply {view.status.replace('_', ' ')}.</p>
      )}
    </div>
  )
}

export function AskPage({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [threads, refreshThreads] = usePolling(
    () => fetch('/api/threads?project=Ask').then((r) => r.json() as Promise<ThreadSummary[]>), 3000)
  const [selected, setSelected] = useState<string | null>(loadSelected)
  const [detail, setDetail] = useState<ThreadDetail | null>(null)
  const [text, setText] = useState('')
  const [model, setModel] = useState<string>('auto')
  const [privateMode, setPrivateMode] = useState(false)
  const [available, setAvailable] = useState<{ ollama: { available: boolean }; gemini: { available: boolean } } | null>(null)
  useEffect(() => { fetch('/api/models').then((r) => r.json()).then(setAvailable).catch(() => {}) }, [])
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [files, setFiles] = useState<{ path: string; name: string }[]>([])
  const [uploading, setUploading] = useState(false)
  const picker = useRef<HTMLInputElement>(null)

  // Attach files: each is sent to the server, which saves it where only Ask chats can read it.
  async function attach(list: FileList | File[]) {
    setUploading(true)
    setError(null)
    for (const file of Array.from(list)) {
      if (file.size > 30 * 1024 * 1024) { setError(`${file.name} is over 30 MB.`); continue }
      const data_b64 = await new Promise<string>((resolve) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
        r.readAsDataURL(file)
      })
      const res = await fetch('/api/uploads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: file.name, data_b64 }) })
      const body = await res.json()
      if (res.ok) setFiles((f) => [...f, body])
      else setError(body.detail ?? `Couldn't attach ${file.name}`)
    }
    setUploading(false)
  }
  const bottom = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => { try { if (selected) localStorage.setItem('askThread', selected); else localStorage.removeItem('askThread') } catch { /* ignore */ } }, [selected])

  // The command bar started a chat: open it (also when this page is already showing).
  useEffect(() => {
    const open = (e: Event) => setSelected((e as CustomEvent<string>).detail)
    window.addEventListener('harness:open-thread', open)
    return () => window.removeEventListener('harness:open-thread', open)
  }, [])

  // Load the open chat, and keep refreshing it while Claude is replying.
  useEffect(() => {
    if (!selected) { setDetail(null); return }
    let alive = true
    const load = () => fetch(`/api/threads/${selected}`).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!alive) return
      if (!d) { setSelected(null); return }
      setDetail(d)
      if (['auto', 'local', 'gemini', 'haiku', 'sonnet', 'opus'].includes(d.model)) setModel(d.model)
    })
    load()
    const id = setInterval(load, 2000)
    return () => { alive = false; clearInterval(id) }
  }, [selected])

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }) }, [detail?.turns.length])

  async function send() {
    const message = text.trim()
    if (!message || sending) return
    setSending(true)
    setError(null)
    try {
      const res = selected
        ? await fetch(`/api/threads/${selected}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, model, private: privateMode, files: files.map((f) => f.path) }) })
        : await fetch('/api/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: 'Ask', message, model, private: privateMode, files: files.map((f) => f.path) }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.detail ?? 'Could not send')
      setText('')
      setFiles([])
      if (!selected) setSelected(body.thread_id)
      else setDetail((d) => d && { ...d, status: 'working', turns: [...d.turns, { run_id: body.run_id, message, live: true }] })
      refreshThreads()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSending(false)
    }
  }

  const [freshening, setFreshening] = useState(false)
  async function startFresh() {
    if (!selected) return
    setFreshening(true); setError(null)
    try {
      const res = await fetch(`/api/threads/${selected}/fresh`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { setError(body.detail ?? 'Could not start a fresh chat.'); return }
      setSelected(body.thread_id)
      box.current?.focus()
    } finally {
      setFreshening(false)
    }
  }

  async function stop() {
    if (selected) await fetch(`/api/threads/${selected}/stop`, { method: 'POST' })
  }

  const working = detail?.status === 'working'
  return (
    <div className="monitor flex h-full flex-col font-sans">
      <TopBar active="ask" subtitle="ASK" onNavigate={onNavigate} />
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        {/* Chat list */}
        <aside className="flex w-[280px] shrink-0 flex-col rounded-xl border border-line bg-panel/80">
          <button onClick={() => { setSelected(null); setText(''); box.current?.focus() }}
            className="m-3 flex items-center justify-center gap-2 rounded-lg border border-cyan/40 py-2 text-xs font-semibold text-cyan hover:bg-cyan/10">
            <MessageSquarePlus className="size-4" /> New chat
          </button>
          <div className="px-3 pb-1 font-mono text-[10px] uppercase tracking-[0.18em] text-dim">Chats</div>
          <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
            {(threads ?? []).length === 0 && <li className="px-2 py-1 text-xs text-dim">No chats yet.</li>}
            {(threads ?? []).map((t) => (
              <li key={t.thread_id}>
                <button onClick={() => setSelected(t.thread_id)}
                  className={`w-full rounded-lg px-2.5 py-2 text-left transition ${selected === t.thread_id ? 'bg-cyan/10' : 'hover:bg-white/[0.04]'}`}>
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-medium text-bright">{t.title}</span>
                    {t.status === 'working' && <Loader2 className="size-3 shrink-0 animate-spin text-[#4ade80]" />}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-dim">{timeAgo(t.updated_at)} · {t.messages} msg · {fmtTokens(t.tokens_total)}</div>
                </button>
              </li>
            ))}
          </ul>
          <p className="border-t border-line p-3 text-[10px] leading-relaxed text-dim">
            Every chat is saved to your brain. Ask "what did I say about…" in any chat and it searches past ones.
          </p>
        </aside>

        {/* Conversation */}
        <main className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-panel/60">
          <div className="flex-1 overflow-y-auto px-6 py-5">
            <div className="mx-auto max-w-3xl space-y-6">
              {!detail && (
                <div className="pt-24 text-center">
                  <div className="font-mono text-[11px] tracking-[0.25em] text-cyan">ASK ANYTHING</div>
                  <p className="mt-2 text-sm text-dim">School, writing, research, planning. It remembers your past chats and knows your brain notes.</p>
                </div>
              )}
              {detail?.carry && (
                <div className="rounded-xl border border-cyan/25 bg-cyan/[0.04] p-3">
                  <div className="mb-1 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.18em] text-cyan">
                    <CornerDownRight className="size-3" />Carried over from your last chat
                  </div>
                  <div className="text-dim [&_.md]:text-[12px]"><Markdown text={detail.carry} /></div>
                  <p className="mt-1.5 text-[10px] text-dim/70">This goes along with your first message. The full old chat is still in your brain if you need a detail.</p>
                </div>
              )}
              {detail?.turns.map((turn) => (
                <div key={turn.run_id} className="space-y-3">
                  <div className="flex justify-end">
                    <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md border border-cyan/20 bg-cyan/10 px-4 py-2.5 text-sm text-bright">{turn.message}</div>
                  </div>
                  <div className="text-bright"><Reply runId={turn.run_id} /></div>
                </div>
              ))}
              <div ref={bottom} />
            </div>
          </div>

          {/* Composer */}
          <div className="border-t border-line p-3">
            <div className="mx-auto max-w-3xl">
              {detail && detail.context_level !== 'ok' && !working && (
                <div className={`mb-2 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[11px] ${detail.context_level === 'fresh' ? 'border-[#fb923c]/40 bg-[#fb923c]/[0.06] text-[#fb923c]' : 'border-[#f5e663]/30 text-[#f5e663]'}`}>
                  <span>
                    {detail.context_level === 'fresh' ? 'Time for a fresh chat: ' : 'This chat is getting long: '}
                    Claude re-reads {fmtTokens(detail.context)} tokens on every message.
                  </span>
                  <button onClick={startFresh} disabled={freshening}
                    title="Summarizes this chat (on your Mac), starts a new chat from the summary, and archives this one"
                    className="ml-auto flex shrink-0 items-center gap-1 rounded border border-current px-2 py-0.5 font-semibold hover:bg-white/5 disabled:opacity-50">
                    {freshening ? <Loader2 className="size-3 animate-spin" /> : <CornerDownRight className="size-3" />}
                    {freshening ? 'Summarizing…' : 'Start fresh, keep a summary'}
                  </button>
                </div>
              )}
              <div className="rounded-xl border border-line bg-black/30 p-2 focus-within:border-cyan/50"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) attach(e.dataTransfer.files) }}>
                {(files.length > 0 || uploading) && (
                  <div className="flex flex-wrap gap-1.5 px-1 pb-1.5">
                    {files.map((f) => (
                      <span key={f.path} className="flex items-center gap-1 rounded-md border border-cyan/30 bg-cyan/10 px-2 py-0.5 text-[11px] text-cyan">
                        <FileText className="size-3" />{f.name}
                        <button onClick={() => setFiles(files.filter((x) => x.path !== f.path))}><X className="size-3" /></button>
                      </span>
                    ))}
                    {uploading && <span className="flex items-center gap-1 text-[11px] text-dim"><Loader2 className="size-3 animate-spin" />Attaching…</span>}
                  </div>
                )}
                <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} rows={2}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
                  placeholder={detail ? 'Reply…' : 'Ask something…'}
                  className="w-full resize-none bg-transparent px-2 py-1 text-sm text-bright placeholder:text-dim/70 focus:outline-none" />
                <div className="flex items-center gap-2 px-1">
                  <input ref={picker} type="file" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.md,.csv,.json"
                    onChange={(e) => { if (e.target.files?.length) attach(e.target.files); e.target.value = '' }} />
                  <button onClick={() => picker.current?.click()} title="Attach PDFs, images or text files (or drag them here)"
                    className="rounded-md p-1 text-dim hover:bg-white/5 hover:text-cyan"><Paperclip className="size-4" /></button>
                  <div className="flex rounded-md bg-white/5 p-0.5">
                    {MODELS.map((m) => {
                      const off = (m.id === 'local' && available && !available.ollama.available) || (m.id === 'gemini' && available && !available.gemini.available)
                      return (
                        <button key={m.id} onClick={() => setModel(m.id)} disabled={!!off}
                          title={off ? (m.id === 'gemini' ? 'Add your Gemini API key to ~/Developer/harness/.env' : 'Open the Ollama app') : m.hint}
                          className={`rounded px-2 py-0.5 font-mono text-[10px] capitalize disabled:opacity-30 ${model === m.id ? 'bg-white/10 text-cyan' : 'text-dim hover:text-bright'}`}>
                          {m.id}
                        </button>
                      )
                    })}
                  </div>
                  <button onClick={() => setPrivateMode(!privateMode)} title="Private: only Local or Claude answer; never sent to Gemini"
                    className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] ${privateMode ? 'border-[#4ade80]/50 text-[#4ade80]' : 'border-line text-dim hover:text-bright'}`}>
                    <Lock className="size-3" />{privateMode ? 'private' : 'private off'}
                  </button>
                  <span className="text-[10px] text-dim/70">Enter to send · Shift+Enter new line · drop files to attach</span>
                  {working ? (
                    <button onClick={stop} className="ml-auto flex items-center gap-1 rounded-lg border border-[#ff6b6b]/40 px-3 py-1 text-xs text-[#ff6b6b] hover:bg-[#ff6b6b]/10">
                      <Square className="size-3 fill-current" /> Stop
                    </button>
                  ) : (
                    <button onClick={send} disabled={!text.trim() || sending}
                      className="ml-auto flex items-center gap-1 rounded-lg bg-cyan px-3 py-1 text-xs font-semibold text-black hover:bg-cyan/90 disabled:opacity-30">
                      {sending ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />} Send
                    </button>
                  )}
                </div>
              </div>
              {error && <p className="mt-1.5 text-xs text-[#ff6b6b]">{error}</p>}
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
