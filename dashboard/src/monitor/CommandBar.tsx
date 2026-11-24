// "Tell Harness…": type what you want in plain words; the harness decides what to do.
// Harmless actions happen straight away; ones that cost real tokens or touch code ask first.
import { CornerDownLeft, Loader2, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Markdown } from '../components/bits'
import { openAgent, type Page } from './TopBar'

interface Plan { action: string; project: string; text: string; title: string; private: boolean; page: string; summary: string; needs_ok: boolean; decided_by: string }
interface Result { go?: Page; agent?: string; thread_id?: string; message?: string; text?: string }
type Shown = { kind: 'ask'; plan: Plan } | { kind: 'done'; message?: string; text?: string } | { kind: 'error'; message: string } | null

export function CommandBar({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<Shown>(null)
  const input = useRef<HTMLInputElement>(null)

  // ⌘K from anywhere focuses the bar
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select() }
      if (e.key === 'Escape') setShown(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // short confirmations fade on their own
  useEffect(() => {
    if (shown?.kind === 'done' && !shown.text) { const id = setTimeout(() => setShown(null), 6000); return () => clearTimeout(id) }
  }, [shown])

  function follow(result: Result) {
    if (result.thread_id) {
      try { localStorage.setItem('askThread', result.thread_id) } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('harness:open-thread', { detail: result.thread_id }))
    }
    if (result.agent) openAgent(result.agent, onNavigate)
    else if (result.go) onNavigate(result.go)
    setShown(result.message || result.text ? { kind: 'done', message: result.message, text: result.text } : null)
  }

  async function post(url: string, body: object) {
    setBusy(true); setShown(null)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setShown({ kind: 'error', message: data.detail ?? 'Something went wrong.' }); return }
      setText('')
      if (data.done) follow(data.result)
      else setShown({ kind: 'ask', plan: data.plan })
    } catch {
      setShown({ kind: 'error', message: "Couldn't reach the harness." })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="relative w-full max-w-md">
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim() && !busy) post('/api/command', { text }) }}
        className="flex items-center gap-2 rounded-md border border-line bg-black/40 px-2.5 py-1 focus-within:border-cyan/60">
        {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin text-cyan" /> : <Sparkles className="size-3.5 shrink-0 text-cyan" />}
        <input ref={input} value={text} onChange={(e) => setText(e.target.value)} disabled={busy}
          placeholder={busy ? 'Deciding…' : 'Tell Harness what you want…'}
          className="min-w-0 flex-1 bg-transparent font-sans text-[12px] text-bright outline-none placeholder:text-dim" />
        <kbd className="shrink-0 font-mono text-[9px] text-dim">⌘K</kbd>
      </form>

      {shown && (
        <div className="absolute left-1/2 top-full z-50 mt-1.5 w-[380px] -translate-x-1/2 rounded-lg border border-line bg-[#070b14] p-3 shadow-2xl shadow-black/60">
          <button onClick={() => setShown(null)} className="absolute right-2 top-2 text-dim hover:text-bright"><X className="size-3.5" /></button>
          {shown.kind === 'ask' && (
            <>
              <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-[#ffb020]">Check first</div>
              <p className="mt-1 pr-4 text-[12px] text-bright">{shown.plan.summary}</p>
              <div className="mt-2.5 flex items-center gap-2">
                <button onClick={() => post('/api/command/run', shown.plan)}
                  className="flex items-center gap-1 rounded border border-cyan/50 px-2.5 py-0.5 text-[11px] font-semibold text-cyan hover:bg-cyan/10">
                  <CornerDownLeft className="size-3" />Go
                </button>
                <button onClick={() => setShown(null)} className="rounded border border-line px-2.5 py-0.5 text-[11px] text-dim hover:text-bright">Cancel</button>
                <span className="ml-auto font-mono text-[9px] text-dim">decided by {shown.plan.decided_by}</span>
              </div>
            </>
          )}
          {shown.kind === 'done' && (
            <div className="pr-4 text-[12px] text-bright">
              {shown.message && <p>{shown.message}</p>}
              {shown.text && <div className="[&_.md]:text-[12px]"><Markdown text={shown.text} /></div>}
            </div>
          )}
          {shown.kind === 'error' && <p className="pr-4 text-[12px] text-[#ff6b6b]">{shown.message}</p>}
        </div>
      )}
    </div>
  )
}
