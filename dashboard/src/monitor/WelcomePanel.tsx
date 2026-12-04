// On the Map, under usage: "Where you were" (a recap after the Mac wakes up, by the local model) and
// "From your phone" (thoughts said into the iPhone Shortcut, sorted into projects). harness/recap.py, inbox.py.
import { Loader2, Mic, RefreshCw, X } from 'lucide-react'
import { useState } from 'react'
import { usePolling } from '../api'
import { timeAgo } from '../format'

interface RecapLine { project: string; where: string; next: string; thoughts: number; when: string }
interface Recap { at: string; lines: RecapLine[]; by_ai: boolean; dismissed: boolean }
interface Thought { id: string; at: string; project: string; kind: string; text: string; said: string; seen: boolean }
interface Inbox { thoughts: Thought[]; new: number; source: string | null; file_name: string; projects: string[] }

const KIND_COLOR: Record<string, string> = { bug: '#ff6b6b', todo: '#fb923c', idea: '#4ade80', note: '#8aa4b8' }
const send = (url: string, method = 'POST') => fetch(url, { method }).then((r) => r.json())

export function WelcomePanel() {
  const [recapData, refreshRecap] = usePolling(() => fetch('/api/recap').then((r) => r.json() as Promise<{ recap: Recap | null; working: boolean }>), 5000)
  const [inbox, refreshInbox] = usePolling(() => fetch('/api/inbox').then((r) => r.json() as Promise<Inbox>), 15000)
  const [setup, setSetup] = useState(false)
  const recap = recapData?.recap
  const showRecap = recap && !recap.dismissed && recap.lines.length > 0
  const fresh = (inbox?.thoughts ?? []).filter((t) => !t.seen)

  async function move(t: Thought, project: string) {
    await fetch(`/api/inbox/${t.id}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project }) })
    refreshInbox()
  }

  return (
    <div className="pointer-events-auto mt-2 max-h-[calc(100vh-330px)] space-y-2 overflow-y-auto">
      {showRecap && (
        <div className="rounded-lg border border-line bg-black/55 p-3 backdrop-blur">
          <div className="mb-2 flex items-center gap-2 text-[10px] uppercase tracking-[0.2em] text-cyan">
            Where you were
            <button onClick={() => send('/api/recap/refresh').then(refreshRecap)} title="Write it again from the latest notes" className="ml-auto text-dim hover:text-cyan">
              {recapData?.working ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
            </button>
            <button onClick={() => send('/api/recap/dismiss').then(refreshRecap)} title="Hide until next time" className="text-dim hover:text-cyan"><X className="size-3" /></button>
          </div>
          <ul className="space-y-2">
            {recap.lines.map((l) => (
              <li key={l.project} className="text-[11px] leading-snug">
                <div className="flex items-baseline gap-1.5">
                  <span className="font-semibold text-bright">{l.project}</span>
                  {l.thoughts > 0 && <span className="text-[9px] text-[#4ade80]">+{l.thoughts} from phone</span>}
                  {l.when && <span className="ml-auto text-[9px] text-dim">{timeAgo(l.when)}</span>}
                </div>
                <div className="font-sans text-dim">{l.where}</div>
                {l.next && <div className="font-sans text-[#fb923c]">→ {l.next}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {fresh.length > 0 && (
        <div className="rounded-lg border border-[#4ade80]/40 bg-black/55 p-3 backdrop-blur">
          <div className="mb-2 flex items-center gap-2 text-[10px] uppercase tracking-[0.2em] text-[#4ade80]">
            <Mic className="size-3" /> From your phone · {fresh.length}
            <button onClick={() => send('/api/inbox/seen').then(refreshInbox)} className="ml-auto rounded border border-line px-1.5 py-0.5 text-[9px] normal-case tracking-normal text-dim hover:text-bright">Got it</button>
          </div>
          <ul className="space-y-2">
            {fresh.map((t) => (
              <li key={t.id} className="group text-[11px] leading-snug">
                <div className="flex items-center gap-1.5">
                  <span style={{ color: KIND_COLOR[t.kind] ?? '#8aa4b8' }} className="text-[9px] uppercase">{t.kind}</span>
                  <select value={t.project} onChange={(e) => move(t, e.target.value)} title="Filed under this project. Change it to move it."
                    className="max-w-[130px] truncate rounded bg-transparent text-[10px] text-cyan outline-none hover:bg-white/5">
                    {[...new Set([t.project, ...(inbox?.projects ?? [])])].map((p) => <option key={p} value={p} className="bg-panel">{p}</option>)}
                  </select>
                  <span className="ml-auto text-[9px] text-dim">{timeAgo(t.at)}</span>
                  <button onClick={() => send(`/api/inbox/${t.id}`, 'DELETE').then(refreshInbox)} title="Delete this thought"
                    className="text-dim opacity-0 hover:text-[#ff6b6b] group-hover:opacity-100"><X className="size-3" /></button>
                </div>
                <div className="font-sans text-bright" title={t.said !== t.text ? `You said: ${t.said}` : undefined}>{t.text}</div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {inbox && !inbox.source && (
        <div className="rounded-lg border border-line bg-black/55 p-3 text-[10px] text-dim backdrop-blur">
          <button onClick={() => setSetup(!setup)} className="flex w-full items-center gap-1.5 text-left hover:text-cyan">
            <Mic className="size-3" /> Send thoughts here from your iPhone
          </button>
          {setup && (
            <ol className="mt-2 list-decimal space-y-1 pl-4 font-sans text-[11px] leading-snug text-bright">
              <li>On your iPhone, open <b>Shortcuts</b>, tap <b>+</b>, and name it <b>Harness thought</b>.</li>
              <li>Add <b>Dictate Text</b>.</li>
              <li>Add <b>Text</b>, and type <b>###</b>, a space, then insert <b>Current Date</b>. Press return, then insert <b>Dictated Text</b>.</li>
              <li>Add <b>Append to Text File</b>. Set the file path to <b>{inbox.file_name}</b>, and turn on <b>Make New Line</b>.</li>
              <li>Run it once. This card goes away when the file reaches the Mac.</li>
            </ol>
          )}
        </div>
      )}
    </div>
  )
}
